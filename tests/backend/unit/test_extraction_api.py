"""Templates, sample tests and the preview/Job/rollback path of extraction."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import select

from paperwrench.auth import AuthSession
from paperwrench.db.models import PreviewDocument
from paperwrench.db.session import session_scope
from paperwrench.paperless.models import Document
from paperwrench.paperless.mutations import revision
from tests.backend.unit.test_previews import BASE
from tests.backend.unit.test_previews import confirmation
from tests.backend.unit.test_previews import create
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_previews import mock_docs
from tests.backend.unit.test_previews import rows
from tests.backend.unit.test_previews import spec
from tests.backend.unit.test_saved_rules import wait_for_job
from tests.backend.unit.test_transformations import core
from tests.backend.unit.test_transformations import custom

TEMPLATES = "/api/v1/extraction/templates"
SECRET = "Texte confidentiel"
INVOICE = f"{SECRET}\nTotal TTC : 1 234,50 EUR\nMerci"


def amount(**extra: Any) -> dict[str, Any]:
    return {
        "operation": "extract",
        "field": custom(2),
        "source": "content",
        "pattern": {
            "pattern": r"Total TTC : ([\d ]+,\d{2})",
            "conversion": {
                "kind": "monetary", "currency": "EUR", "decimal": "comma", "thousands": "space",
            },
        },
        **extra,
    }


def reference(**extra: Any) -> dict[str, Any]:
    return {
        "operation": "extract", "field": custom(1), "source": "title",
        "pattern": {"pattern": r"(FA-\d+)", "conversion": {"kind": "text"}}, **extra,
    }


def stored(field: int, value: Any) -> list[dict[str, Any]]:
    return [{"field": field, "value": value}]


@respx.mock
def test_apply_writes_only_usable_values_then_rolls_back(client: TestClient) -> None:
    states = {
        1: doc(1, content=INVOICE, custom_fields=stored(3, True)),
        2: doc(2, content="Total TTC : 1,00\nTotal TTC : 2,00"),
        3: doc(3, content="Aucun montant"),
        4: doc(4, content=None),
        5: doc(5, content=INVOICE, custom_fields=stored(2, "EUR0.00")),
        6: doc(6, content="Total TTC : 12 34,00"),
    }
    mock_docs(*states.values())
    for key, state in states.items():
        respx.get(f"{BASE}{key}/").mock(
            side_effect=lambda _, state=state: httpx.Response(200, json=state)
        )

    def patch(request: httpx.Request) -> httpx.Response:
        states[1].update(json.loads(request.content))
        return httpx.Response(200, json=states[1])

    writes = respx.patch(f"{BASE}1/").mock(side_effect=patch)
    body = spec(amount(), ids=list(states))
    preview = create(client, body)
    assert (preview["changed"], preview["unchanged"], preview["errors"]) == (1, 5, 0)
    items = rows(client, preview)
    assert items[0]["changes"][0]["intended"]["raw"] == "EUR1234.50"
    assert [item["changes"][0]["issue"]["code"] for item in items[1:]] == [
        "EXTRACTION_AMBIGUOUS", "EXTRACTION_NO_MATCH", "EXTRACTION_NO_TEXT",
        "EXTRACTION_ALREADY_FILLED", "EXTRACTION_CONVERSION_FAILED",
    ]
    with session_scope() as session:
        staged = session.scalars(select(PreviewDocument.result_json)).all()
    assert staged and not any(SECRET in item for item in staged)

    applied = client.post("/api/v1/jobs", json={
        "preview_id": preview["id"], **confirmation(preview, body),
        "acknowledge_external_race": True,
    })
    assert applied.status_code == 201, applied.text
    job = wait_for_job(client, applied.json()["id"])
    assert job["status"] == "completed"
    assert writes.call_count == 1
    assert sorted(states[1]["custom_fields"], key=lambda item: item["field"]) == [
        {"field": 2, "value": "EUR1234.50"}, {"field": 3, "value": True},
    ]

    rollback = client.post(f"/api/v1/jobs/{job['id']}/rollback-preview").json()
    reverted = client.post(f"/api/v1/jobs/{job['id']}/rollback", json={
        "preview_id": rollback["id"], "preview_token": rollback["preview_token"],
        "target_fingerprint": rollback["target_fingerprint"],
        "result_fingerprint": rollback["result_fingerprint"],
        "version": 1, "acknowledge": True, "acknowledge_external_race": True,
    })
    assert reverted.status_code == 201, reverted.text
    assert wait_for_job(client, reverted.json()["id"])["status"] == "completed"
    assert states[1]["custom_fields"] == stored(3, True)


@respx.mock
def test_text_changed_after_preview_is_not_written(client: TestClient) -> None:
    state = doc(1, content=INVOICE)
    mock_docs(state)
    respx.get(f"{BASE}1/").mock(side_effect=lambda _: httpx.Response(200, json=state))
    writes = respx.patch(f"{BASE}1/").respond(200, json=state)
    body = spec(amount())
    preview = create(client, body)
    state["content"] = INVOICE.replace("1 234,50", "9 999,99")
    applied = client.post("/api/v1/jobs", json={
        "preview_id": preview["id"], **confirmation(preview, body),
        "acknowledge_external_race": True,
    })
    assert applied.status_code == 201, applied.text
    counts = wait_for_job(client, applied.json()["id"])["counts"]
    assert isinstance(counts, dict) and counts["conflict"] == 1
    assert not writes.called


@pytest.mark.parametrize(
    ("overwrite", "status", "issue"),
    [(False, "unchanged", "EXTRACTION_ALREADY_FILLED"), (True, "change", None)],
)
@respx.mock
def test_existing_value_needs_explicit_overwrite(
    client: TestClient, overwrite: bool, status: str, issue: str | None
) -> None:
    mock_docs(doc(1, title="FA-12", custom_fields=stored(1, "Ancienne")))
    preview = create(client, spec(reference(overwrite=overwrite)))
    change = rows(client, preview)[0]["changes"][0]
    assert change["status"] == status
    assert (change["issue"] or {}).get("code") == issue


@respx.mock
def test_value_paperless_would_refuse_is_skipped(client: TestClient) -> None:
    mock_docs(doc(1, title="FA-" + "9" * 130))
    preview = create(client, spec(reference()))
    assert preview["errors"] == 0
    assert rows(client, preview)[0]["changes"][0]["issue"]["code"] == "EXTRACTION_INVALID_VALUE"


def test_text_stays_out_of_dumps_and_revisions() -> None:
    first, second = (Document.model_validate(doc(1, content=text)) for text in (SECRET, "Autre"))
    assert first.content == SECRET
    assert SECRET not in repr(first) + first.model_dump_json()
    assert revision(first) == revision(second)


@respx.mock
def test_template_crud_versions_and_owner_isolation(
    client: TestClient, auth_record: AuthSession
) -> None:
    mock_docs()
    body = {"name": " Montant TTC ", "description": "Factures", "operation": amount()}
    created = client.post(TEMPLATES, json=body)
    assert created.status_code == 201, created.text
    assert (created.json()["name"], created.json()["revision"]) == ("Montant TTC", 1)
    assert client.post(TEMPLATES, json=body).status_code == 409
    path = f"{TEMPLATES}/{created.json()['id']}"
    updated = client.put(path, json={**body, "name": "Total", "expected_revision": 1})
    assert (updated.status_code, updated.json()["revision"]) == (200, 2)
    assert client.put(path, json={**body, "expected_revision": 1}).status_code == 409

    owner = auth_record.paperless_user_id
    auth_record.paperless_user_id = owner + 1
    assert client.get(TEMPLATES).json() == []
    assert client.put(path, json={**body, "expected_revision": 2}).status_code == 404
    assert client.delete(path).status_code == 404
    auth_record.paperless_user_id = owner
    assert client.delete(path).status_code == 204
    assert client.get(TEMPLATES).json() == []


@pytest.mark.parametrize(
    ("operation", "code"),
    [
        (amount(field=custom(1)), "INVALID_OPERATION"),
        (amount(field=custom(99)), "UNKNOWN_FIELD"),
        (reference(pattern={"pattern": "(", "conversion": {"kind": "text"}}), "INVALID_PATTERN"),
        (reference(field=core("tags")), "INVALID_OPERATION"),
    ],
)
@respx.mock
def test_invalid_template_is_refused_with_its_reason(
    client: TestClient, operation: dict[str, Any], code: str
) -> None:
    mock_docs()
    response = client.post(TEMPLATES, json={"name": "Bad", "operation": operation})
    assert response.status_code == 422
    assert response.json()["error"]["params"]["issues"][0]["code"] == code


@respx.mock
def test_editing_a_template_invalidates_its_preview(
    client: TestClient, auth_record: AuthSession
) -> None:
    mock_docs(doc(1, title="FA-12"))
    template = {"name": "Référence", "operation": reference()}
    saved = client.post(TEMPLATES, json=template).json()
    origin = {"template_id": saved["id"], "revision": 1, "name": "Référence"}
    body = spec(reference(origin=origin))
    preview = create(client, body)
    request = {
        "preview_id": preview["id"], **confirmation(preview, body),
        "acknowledge_external_race": True,
    }
    # An origin cannot vouch for a pattern it does not contain.
    forged = spec(reference(origin=origin, overwrite=True))
    assert client.post("/api/v1/previews", json=forged).status_code == 409
    owner = auth_record.paperless_user_id
    auth_record.paperless_user_id = owner + 1
    assert client.post("/api/v1/previews", json=body).status_code == 409
    auth_record.paperless_user_id = owner

    changed = {**template, "description": "v2", "expected_revision": 1}
    assert client.put(f"{TEMPLATES}/{saved['id']}", json=changed).status_code == 200
    refused = client.post("/api/v1/jobs", json=request)
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "PREVIEW_STALE"


@respx.mock
def test_job_records_the_template_version(client: TestClient) -> None:
    state = doc(1, title="FA-12")
    mock_docs(state)
    respx.patch(f"{BASE}1/").respond(200, json=state)
    saved = client.post(TEMPLATES, json={"name": "Réf", "operation": reference()}).json()
    origin = {"template_id": saved["id"], "revision": 1, "name": "Réf"}
    body = spec(reference(origin=origin))
    preview = create(client, body)
    applied = client.post("/api/v1/jobs", json={
        "preview_id": preview["id"], **confirmation(preview, body),
        "acknowledge_external_race": True,
    })
    assert applied.status_code == 201, applied.text
    assert applied.json()["operations"][0]["origin"] == origin
    wait_for_job(client, applied.json()["id"])


@respx.mock
def test_sample_shows_context_without_writing(client: TestClient) -> None:
    mock_docs(doc(1, content=INVOICE), doc(2, content="  "))
    respx.get(f"{BASE}3/").respond(404, json={"detail": "Not found."})
    response = client.post("/api/v1/extraction/test", json={
        "targets": {"source": "ids", "document_ids": [1, 2, 3]}, "operation": amount(),
    })
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    result = response.json()
    assert result["total"] == 3
    assert [item["status"] for item in result["items"]] == ["unique", "no_text", "unavailable"]
    match = result["items"][0]["matches"][0]
    assert (match["text"], match["value"]) == ("1 234,50", "EUR1234.50")
    assert match["before"].endswith("Total TTC : ") and match["after"].startswith(" EUR")
    assert result["items"][0]["change"]["status"] == "change"
    assert not any(call.request.method == "PATCH" for call in respx.calls)


@respx.mock
def test_sample_reads_the_start_of_a_search(client: TestClient) -> None:
    mock_docs()
    route = respx.get(BASE).respond(200, json={
        "count": 42, "next": None, "previous": None, "results": [doc(7, title="FA-1 FA-2")],
    })
    response = client.post("/api/v1/extraction/test", json={
        "targets": {"source": "dataset", "query": {"search": {"mode": "title", "text": "FA"}}},
        "operation": reference(),
    })
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 42
    item = response.json()["items"][0]
    assert (item["status"], len(item["matches"])) == ("multiple", 2)
    assert item["change"]["issue"]["code"] == "EXTRACTION_AMBIGUOUS"
    assert route.calls.last.request.url.params["page_size"] == "10"


@respx.mock
def test_rules_refuse_extraction_so_it_cannot_be_scheduled(client: TestClient) -> None:
    mock_docs()
    response = client.post("/api/v1/rules", json={"name": "Auto", "definition": {
        "target": {"kind": "filter", "query": {"search": {"mode": "title", "text": "FA"}}},
        "operations": [reference()],
    }})
    assert response.status_code == 422
