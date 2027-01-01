"""AI suggestions against a fake provider: what is sent, distrusted, and written."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from pydantic import SecretStr
from pydantic import ValidationError
from sqlalchemy.orm import Session

from paperwrench.config import Settings
from paperwrench.db.models import JobStatus
from paperwrench.errors import PaperWrenchError
from paperwrench.jobs import store
from paperwrench.jobs.model import CreateJob
from paperwrench.jobs.model import CreateRollback
from paperwrench.jobs.rollback import create_rollback
from paperwrench.paperless.models import CustomField
from paperwrench.suggestions import answer
from paperwrench.suggestions.model import AcceptedSuggestions
from paperwrench.suggestions.model import ApplySuggestions
from paperwrench.suggestions.model import CandidateRequest
from paperwrench.suggestions.model import Rejection
from paperwrench.suggestions.model import Suggestion
from paperwrench.suggestions.model import SuggestRequest
from paperwrench.suggestions.service import SuggestionService
from paperwrench.suggestions.service import create_suggestion_job
from paperwrench.suggestions.text import excerpt
from paperwrench.suggestions.text import mask
from tests.backend.unit.test_jobs import Harness
from tests.backend.unit.test_jobs import harness  # noqa: F401 - shared fixture
from tests.backend.unit.test_previews import FIELDS
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_previews import spec

OWNER = 7
URL = "https://ai.example.test/v1"
KEY = "sk-secret-abcdef123456"
CHAT = f"{URL}/chat/completions"
CONTENT = (
    "Facture de mars 2024\nÉmise le 5 mars 2024\nTotal TTC : 1 234,50 €\nStatut : été\n"
    "Contact : jean@example.org"
)
DEFINITIONS = {item["id"]: CustomField.model_validate(item) for item in FIELDS}


def ai_settings(settings: Settings, **changes: Any) -> Settings:
    return settings.model_copy(update={
        "ai_url": URL, "ai_model": "tiny", "ai_api_key": SecretStr(KEY), **changes
    })


def reply(**fields: Any) -> dict[str, Any]:
    return {"choices": [{"message": {"content": json.dumps(fields, ensure_ascii=False)}}]}


def item(value: Any, evidence: Any) -> dict[str, Any]:
    return {"value": value, "evidence": evidence}


def read_one(field_id: int, value: Any, evidence: Any, text: str = CONTENT) -> Suggestion:
    content = json.dumps({f"field_{field_id}": item(value, evidence)})
    result = answer.read(content, [DEFINITIONS[field_id]], text)
    assert result is not None
    return result[0]


# ------------------------------------------------------------- what is sent


@pytest.mark.parametrize("text", [
    "jean.dupont+x@mail.example.org", "FR76 3000 6000 0112 3456 7890 189",
    "FR7630006000011234567890189", "BE68 5390 0754 7034", "4111 1111 1111 1111",
    "2 69 05 49 588 157 80", "06 12 34 56 78", "+33 6 12 34 56 78",
])
def test_common_identifiers_are_masked(text: str) -> None:
    assert mask(f"Contact {text} BIC") == ("Contact [masked] BIC", 1)


@pytest.mark.parametrize("text", [
    "Facture FA-2024-0012", "Total 1 234,50 €", "5 mars 2024", "2024-03-05",
    "Commande AB12 CDEF 1234 5678", "Réf 1234567890123", "SIRET 552 100 554 00025",
])
def test_references_amounts_and_dates_stay_readable(text: str) -> None:
    assert mask(text) == (text, 0)


def test_long_text_keeps_its_start_and_its_end() -> None:
    sent = excerpt("A" * 5000 + " jean@example.org " + "Z" * 5000, 1000, masking=True)
    assert (len(sent.text), sent.shortened, sent.masked) == (1000, True, 1)
    assert sent.text.startswith("A") and sent.text.endswith("Z") and "@" not in sent.text
    assert excerpt("jean@example.org", 1000, masking=False).text == "jean@example.org"


# --------------------------------------------------------- what is distrusted


@pytest.mark.parametrize("field_id,value,evidence,expected,literal", [
    (1, "mars 2024", "Facture de  MARS 2024", "mars 2024", True),
    (1, "T1 2024", "Facture de mars 2024", "T1 2024", False),
    (2, "EUR1234.50", "Total TTC : 1 234,50 €", "EUR1234.50", True),
    (3, "true", "Statut : été", True, False),
    (4, "2024-03-05", "Émise le 5 mars 2024", "2024-03-05", True),
    (5, "été", "Statut : été", "opaque", True),
    (6, "2024", "mars 2024", 2024, True),
])
def test_a_value_is_typed_and_tied_to_the_document(
    field_id: int, value: str, evidence: str, expected: Any, literal: bool
) -> None:
    result = read_one(field_id, value, evidence)
    assert result.rejection is None
    assert result.value == expected and type(result.value) is type(expected)
    assert result.literal is literal


@pytest.mark.parametrize("written,expected", [
    ("1 234,50 €", "EUR1234.50"), ("€1,234.50", "EUR1234.50"), ("84.20 CHF", "CHF84.20"),
    ("-5,00 €", "EUR-5.00"), ("EUR12.00", "EUR12.00"),
])
def test_an_amount_copied_as_written_is_understood(written: str, expected: str) -> None:
    result = read_one(2, written, f"Total {written}", text=f"Total {written}")
    assert result.value == expected


@pytest.mark.parametrize("written", ["84,20", "84 €", "1.234 €", "€84,20 EUR", "84,205 €"])
def test_an_unclear_amount_is_not_guessed(written: str) -> None:
    result = read_one(2, written, f"Total {written}", text=f"Total {written}")
    assert result.rejection == Rejection.INVALID_VALUE


@pytest.mark.parametrize("field_id,value,evidence,reason", [
    (1, None, None, Rejection.NOT_FOUND),
    (1, "x", None, Rejection.NO_EVIDENCE),
    (1, "x", "phrase absente", Rejection.NO_EVIDENCE),
    (1, "x", "de", Rejection.NO_EVIDENCE),
    (1, "x" * 129, "mars 2024", Rejection.INVALID_VALUE),
    (1, " ", "mars 2024", Rejection.INVALID_VALUE),
    (1, 12, "mars 2024", Rejection.INVALID_VALUE),
    (2, "1234.50", "1 234,50", Rejection.INVALID_VALUE),
    (2, "1 234 €", "1 234,50", Rejection.INVALID_VALUE),
    (3, "oui", "Statut : été", Rejection.INVALID_VALUE),
    (4, "5 mars 2024", "5 mars 2024", Rejection.INVALID_VALUE),
    (4, "2024-02-31", "5 mars 2024", Rejection.INVALID_VALUE),
    (5, "opaque", "Statut : été", Rejection.INVALID_VALUE),
    (2, "EUR99.00", "Total TTC : 1 234,50 €", Rejection.MISMATCH),
    (4, "2024-03-01", "Facture de mars 2024", Rejection.MISMATCH),
    (4, "2023-03-05", "Émise le 5 mars 2024", Rejection.MISMATCH),
    (6, "7", "mars 2024", Rejection.MISMATCH),
    (6, "99999999999", "mars 2024", Rejection.INVALID_VALUE),
    (6, "3000000000", "mars 2024", Rejection.INVALID_VALUE),
])
def test_an_unusable_answer_is_refused_never_repaired(
    field_id: int, value: Any, evidence: Any, reason: Rejection
) -> None:
    result = read_one(field_id, value, evidence)
    assert (result.rejection, result.value, result.evidence) == (reason, None, None)


def test_only_requested_fields_are_read_even_inside_a_code_fence() -> None:
    body = json.dumps({"field_1": item("mars 2024", "mars 2024"), "field_2": item("EUR1.00", "x")})
    result = answer.read(f"Voici :\n```json\n{body}\n```", [DEFINITIONS[1]], CONTENT)
    assert result is not None and [entry.field_id for entry in result] == [1]
    for broken in ("", "désolé", "{", "[1]", "{" * 100_000 + "}"):
        assert answer.read(broken, [DEFINITIONS[1]], CONTENT) is None


# --------------------------------------------------------------- the service


async def ask(
    harness: Harness, service: SuggestionService, document_id: int = 1,  # noqa: F811
    fields: list[int] | None = None, **changes: str,
) -> Any:
    request = SuggestRequest(
        **{"field_ids": fields or [1, 2], "host": "ai.example.test", "model": "tiny", **changes}
    )
    return await service.suggest(document_id, request, harness.client, harness.registry)


@respx.mock
async def test_the_provider_receives_one_masked_document_and_the_empty_fields_only(
    harness: Harness, settings: Settings, capsys: pytest.CaptureFixture[str]  # noqa: F811
) -> None:
    route = respx.post(CHAT).respond(200, json=reply(
        field_2=item("EUR1234.50", "Total TTC : 1 234,50 €")
    ))
    harness.documents[1] = doc(
        1, title="Titre privé", content=CONTENT, custom_fields=[{"field": 1, "value": "gardé"}]
    )
    result = await ask(harness, SuggestionService(ai_settings(settings)))
    assert [(entry.field_id, entry.value) for entry in result.items] == [(2, "EUR1234.50")]
    sent = route.calls.last.request
    assert sent.headers["authorization"] == f"Bearer {KEY}"
    body = json.loads(sent.content)
    assert list(body["response_format"]["json_schema"]["schema"]["properties"]) == ["field_2"]
    question = json.loads(body["messages"][1]["content"])
    assert question["document"] == CONTENT.replace("jean@example.org", "[masked]")
    for private in ("Titre privé", "gardé", "jean@example.org", "Période", "paperless"):
        assert private not in body["messages"][1]["content"]
    assert all(request.method == "GET" for request in harness.requests)
    logs = capsys.readouterr().out
    assert "1 234,50" not in logs and KEY not in logs


@respx.mock
@pytest.mark.parametrize("response,code", [
    (httpx.Response(401, text=f"bad key {KEY} {CONTENT}"), "AI_REFUSED"),
    (httpx.Response(429), "AI_RATE_LIMITED"),
    (httpx.Response(500, text=CONTENT), "AI_ERROR"),
    (httpx.Response(302, headers={"location": "https://other.example.test/"}), "AI_ERROR"),
    (httpx.ConnectError("refused"), "AI_UNREACHABLE"),
    (httpx.ReadTimeout("slow"), "AI_UNREACHABLE"),
    (httpx.Response(200, text="<html>"), "AI_INVALID_ANSWER"),
    (httpx.Response(200, json={"choices": []}), "AI_INVALID_ANSWER"),
    (httpx.Response(200, json={"choices": [{"message": {"content": None, "refusal": "no"}}]}),
     "AI_INVALID_ANSWER"),
    (httpx.Response(200, json={"choices": [{"message": {"content": "sorry"}}]}),
     "AI_INVALID_ANSWER"),
    (httpx.Response(200, content=b" " * (1024 * 1024 + 1)), "AI_INVALID_ANSWER"),
])
async def test_a_provider_failure_is_one_clear_error_without_its_body(
    harness: Harness, settings: Settings, response: Any, code: str  # noqa: F811
) -> None:
    route = respx.post(CHAT).mock(
        **{"side_effect" if isinstance(response, Exception) else "return_value": response}
    )
    harness.documents[1] = doc(1, content=CONTENT)
    service = SuggestionService(ai_settings(settings))
    with pytest.raises(PaperWrenchError) as caught:
        await ask(harness, service)
    assert caught.value.code == code
    assert KEY not in str(caught.value) and "1 234" not in str(caught.value)
    assert route.call_count == 1 and service.status().remaining_today == 99
    # The next request is possible: a failure never leaves the service busy.
    with pytest.raises(PaperWrenchError) as caught:
        await ask(harness, service)
    assert caught.value.code == code


@respx.mock
async def test_limits_are_shared_and_checked_before_anything_is_sent(
    harness: Harness, settings: Settings  # noqa: F811
) -> None:
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(_request: httpx.Request) -> httpx.Response:
        started.set()
        await release.wait()
        return httpx.Response(200, json=reply(field_1=item("mars 2024", "mars 2024")))

    route = respx.post(CHAT).mock(side_effect=slow)
    harness.documents[1] = doc(1, content=CONTENT)
    harness.documents[2] = doc(2, content=CONTENT, user_can_change=False)
    service = SuggestionService(ai_settings(settings, ai_daily_documents=1))

    async def refused(code: str, *args: Any, **changes: Any) -> None:
        with pytest.raises(PaperWrenchError) as caught:
            await ask(harness, service, *args, **changes)
        assert caught.value.code == code

    await refused("AI_PROVIDER_CHANGED", host="other.example.test")
    await refused("AI_PROVIDER_CHANGED", model="big")
    await refused("AI_SUGGESTION_OUTDATED", 2)
    await refused("VALIDATION_ERROR", 1, [99])
    running = asyncio.create_task(ask(harness, service))
    await started.wait()
    await refused("AI_BUSY")
    release.set()
    await running
    await refused("AI_DAILY_LIMIT")
    assert route.call_count == 1


@respx.mock
async def test_candidates_send_nothing_and_skip_what_cannot_be_used(
    harness: Harness, settings: Settings  # noqa: F811
) -> None:
    harness.documents.clear()
    harness.documents.update({
        1: doc(1, content=CONTENT),
        2: doc(2, content=CONTENT, custom_fields=[{"field": 1, "value": "déjà"}]),
        3: doc(3, content="  "),
        4: doc(4, content=CONTENT, user_can_change=False),
        5: doc(5, content=CONTENT, custom_fields=[{"field": 1, "value": ""}]),
        **{number: doc(number, content=CONTENT) for number in range(10, 25)},
    })
    service = SuggestionService(ai_settings(settings))
    for targets in (
        {"source": "dataset", "query": {}},
        {"source": "ids", "document_ids": sorted(harness.documents)},
    ):
        found = await service.candidates(
            CandidateRequest.model_validate({"targets": targets, "field_ids": [1]}),
            harness.client, harness.registry,
        )
        assert [entry.document_id for entry in found.items] == [1, 5, *range(10, 18)]
        assert found.total == 20 and found.items[0].masked == 1
    assert service.status().remaining_today == 100


@respx.mock
async def test_accepted_values_go_through_preview_job_and_rollback(
    harness: Harness, settings: Settings  # noqa: F811
) -> None:
    respx.post(CHAT).respond(200, json=reply(
        field_1=item("mars 2024", "mars 2024"), field_2=item("EUR1234.50", "1 234,50")
    ))
    harness.documents[1] = doc(1, content=CONTENT, custom_fields=[{"field": 3, "value": False}])
    service = SuggestionService(ai_settings(settings))
    result = await ask(harness, service)

    def accepted(value: Any = "mars 2024", revision: str = result.revision) -> AcceptedSuggestions:
        return AcceptedSuggestions.model_validate({"documents": [{
            "document_id": 1, "revision": revision, "values": [{"field_id": 1, "value": value}],
        }]})

    async def staged(values: AcceptedSuggestions) -> Any:
        return await service.preview(
            values, harness.client, harness.registry, harness.previews, OWNER
        )

    for wrong in (accepted(value=12), accepted(revision="other")):
        with pytest.raises(PaperWrenchError) as caught:
            await staged(wrong)
        assert caught.value.code == "AI_SUGGESTION_OUTDATED"
        assert caught.value.params == {"document_id": 1}
    preview = await staged(accepted())
    assert (preview.changed, preview.ai_model, preview.csv_export_id) == (1, "tiny", None)
    confirmation = {
        "preview_id": preview.id, "preview_token": preview.preview_token,
        "target_fingerprint": preview.target_fingerprint,
        "result_fingerprint": preview.result_fingerprint, "version": 1, "acknowledge": True,
    }
    # Neither the ordinary route nor the CSV one accepts this preview.
    from paperwrench.corrections.model import ApplyImport
    from paperwrench.corrections.service import create_import_job

    with pytest.raises(PaperWrenchError):
        store.create_job(
            CreateJob(**confirmation, transformation=spec()), OWNER
        )
    with pytest.raises(PaperWrenchError):
        create_import_job(ApplyImport(**confirmation, acknowledge_external_race=True), OWNER)
    with pytest.raises(PaperWrenchError):
        create_suggestion_job(ApplySuggestions(**confirmation), OWNER)
    assert all(request.method == "GET" for request in harness.requests)

    confirmation["acknowledge_external_race"] = True
    job_id = create_suggestion_job(ApplySuggestions(**confirmation), OWNER)
    harness.worker.bind(job_id, OWNER, harness.client, harness.registry)
    await harness.run()
    view = store.job_view(job_id)
    assert (view.status, view.source_kind) == (JobStatus.COMPLETED, "ai")
    values = {entry["field"]: entry["value"] for entry in harness.documents[1]["custom_fields"]}
    assert values == {1: "mars 2024", 3: False}

    undo = await harness.previews.create(
        None, harness.client, harness.registry, rollback_of_job_id=job_id, owner_id=OWNER
    )
    rollback_id = create_rollback(job_id, CreateRollback(
        preview_id=undo.id, preview_token=undo.preview_token,
        target_fingerprint=undo.target_fingerprint, result_fingerprint=undo.result_fingerprint,
        version=1, acknowledge=True, acknowledge_external_race=True,
    ), OWNER)
    harness.worker.bind(rollback_id, OWNER, harness.client, harness.registry)
    await harness.run()
    assert harness.documents[1]["custom_fields"] == [{"field": 3, "value": False}]


# ------------------------------------------------------------- configuration


def test_nothing_is_offered_without_a_provider(client: TestClient) -> None:
    assert client.get("/api/v1/suggestions/status").json()["enabled"] is False
    targets = {"source": "ids", "document_ids": [1]}
    for path, body in (
        ("candidates", {"targets": targets, "field_ids": [1]}),
        ("documents/1", {"field_ids": [1], "host": "x", "model": "y"}),
        ("previews", {"documents": [{"document_id": 1, "revision": "r",
                                     "values": [{"field_id": 1, "value": "x"}]}]}),
    ):
        response = client.post(f"/api/v1/suggestions/{path}", json=body)
        assert response.status_code == 409, response.text
        assert response.json()["error"]["code"] == "AI_DISABLED"


def test_status_names_the_destination_and_never_the_key(
    settings: Settings, session: Session
) -> None:
    status = SuggestionService(ai_settings(settings)).status()
    assert (status.enabled, status.host, status.model) == (True, "ai.example.test", "tiny")
    assert KEY not in status.model_dump_json()


def test_configuration_is_complete_or_refused(tmp_path: Path) -> None:
    secret = tmp_path / "key"
    secret.write_text(f"{KEY}\n")
    ready = Settings(
        PAPERWRENCH_AI_URL="http://ollama:11434/v1/", PAPERWRENCH_AI_MODEL="qwen3",
        PAPERWRENCH_AI_API_KEY_FILE=secret,
    )
    assert (ready.ai_url, ready.ai_host) == ("http://ollama:11434/v1", "ollama:11434")
    assert ready.ai_api_key.get_secret_value() == KEY and KEY not in repr(ready)
    assert not Settings(PAPERWRENCH_AI_URL="", PAPERWRENCH_AI_MODEL="").ai_enabled
    for wrong in (
        {"PAPERWRENCH_AI_URL": "http://ollama:11434/v1"},
        {"PAPERWRENCH_AI_MODEL": "qwen3"},
        {"PAPERWRENCH_AI_URL": "file:///etc/passwd", "PAPERWRENCH_AI_MODEL": "m"},
        {"PAPERWRENCH_AI_URL": "https://user:pw@host/v1", "PAPERWRENCH_AI_MODEL": "m"},
        {"PAPERWRENCH_AI_API_KEY": "a\nb"},
        {"PAPERWRENCH_AI_API_KEY_FILE": tmp_path / "missing"},
    ):
        with pytest.raises(ValidationError):
            Settings(**wrong)
