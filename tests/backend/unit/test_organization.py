"""The organization assistant: what it sends, what it believes, and what it creates."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from paperwrench.config import Settings
from paperwrench.organization import plan
from paperwrench.organization import reading
from paperwrench.organization.model import ItemKind
from paperwrench.organization.model import PlanItem
from paperwrench.organization.model import Reading
from paperwrench.organization.service import spread
from paperwrench.organization.service import varied
from paperwrench.paperless.models import CustomFieldDataType
from paperwrench.paperless.models import Document
from paperwrench.suggestions.service import SuggestionService
from tests.backend.unit.test_ai_suggestions import CHAT
from tests.backend.unit.test_ai_suggestions import ai_settings
from tests.backend.unit.test_ai_suggestions import reply

API = "http://paperless.test/api"
AGREED = {"host": "ai.example.test", "model": "tiny", "language": "fr"}
CONTENT = "Facture EDF n° 114\nTotal : 84,20 €\nÉchéance le 5 mars 2026\nContact : a@example.org"


def _doc(number: int, **values: Any) -> dict[str, Any]:
    return {"id": number, "title": f"scan {number}", "content": CONTENT, "document_type": None,
            "correspondent": None, "tags": [], "custom_fields": [], **values}


def _page(*items: Any, count: int | None = None) -> httpx.Response:
    return httpx.Response(200, json={
        "count": len(items) if count is None else count, "next": None, "results": list(items)
    })


def _detail(name: str, value: str) -> dict[str, str]:
    return {"name": name, "value": value}


def _reading(number: int, kind: str | None = None, subject: str | None = None,
             *details: tuple[str, str]) -> Reading:
    return Reading.model_validate({
        "document_id": number, "kind": kind, "subject": subject,
        "details": [{"name": name, "format": format_} for name, format_ in details],
    })


def _references(**found: list[dict[str, Any]]) -> None:
    for path in ("document_types", "tags", "correspondents", "custom_fields"):
        respx.get(f"{API}/{path}/").mock(return_value=_page(*found.get(path, [])))


@pytest.fixture
def ai_client(client: TestClient, settings: Settings) -> TestClient:
    client.app.state.suggestions = SuggestionService(ai_settings(settings))  # type: ignore[attr-defined]
    return client


# ----------------------------------------------------------------- the sample


def test_positions_are_spread_over_the_whole() -> None:
    assert spread(3, 10) == [0, 1, 2]
    assert spread(101, 3) == [0, 50, 100]
    assert (spread(5, 1), spread(5, 0), spread(0, 3)) == ([0], [], [])


def test_a_rare_kind_of_document_is_not_hidden_by_a_common_one() -> None:
    documents = [
        Document.model_validate(_doc(number, document_type=1 if number < 100 else 2))
        for number in range(1, 102)
    ]
    chosen = varied(documents, 6)
    assert len(set(chosen)) == 6 and {100, 101} <= set(chosen)


@respx.mock
def test_the_sample_shows_the_masked_text_and_sends_nothing(ai_client: TestClient) -> None:
    provider = respx.post(CHAT)
    listing = respx.get(f"{API}/documents/").mock(return_value=_page(
        _doc(1), _doc(2, content=" "), _doc(3, content=CONTENT * 100), count=250
    ))
    body = ai_client.post("/api/v1/organization/sample").json()
    assert body["total"] == 250
    assert [item["document_id"] for item in body["items"]] == [1, 3]
    assert "[masked]" in body["items"][0]["text"] and "@" not in body["items"][0]["text"]
    assert len(body["items"][1]["text"]) == 2000 and body["items"][1]["shortened"]
    pages = [call.request.url.params.get("page") for call in listing.calls]
    assert pages[:3] == ["1", "2", "3"]
    assert not provider.called


# ----------------------------------------------------------------- one reading


def test_a_detail_must_be_written_in_the_document() -> None:
    result = reading.read(json.dumps({
        "kind": "facture 2026-114", "subject": "Énergie", "details": [
            _detail("Montant total", "84,20 €"),
            _detail("montant TOTAL", "84,20 €"),
            _detail("Numéro client", "999"),
            _detail("Échéance", "le"),
            _detail("2026", "Facture"),
            "nonsense",
        ],
    }), 7, CONTENT)
    assert result is not None
    assert (result.kind, result.subject) == ("Facture", "Énergie")
    assert [(item.name, item.format.value) for item in result.details] == [
        ("Montant total", "amount")
    ]


@pytest.mark.parametrize(("value", "expected"), [
    ("84,20 €", "amount"), ("eur 1 912", "amount"), ("1 912,33", "amount"), ("€12", "amount"),
    ("05/03/2026", "date"), ("2026-03-05", "date"), ("1er mars 2026", "date"),
    ("march 5, 2026", "date"), ("au-55120", "text"), ("778812", "text"), ("14,2", "text"),
    ("janvier 2026", "text"), ("euros", "text"),
])
def test_the_format_comes_from_the_value(value: str, expected: str) -> None:
    assert reading.format_of(value).value == expected


@pytest.mark.parametrize("answer", ["", "sorry", "{", "[]"])
def test_no_reading_without_an_object(answer: str) -> None:
    assert reading.read(answer, 1, CONTENT) is None


def test_labels_that_are_not_names_are_dropped() -> None:
    result = reading.read(json.dumps({"kind": 12, "subject": "x" * 90, "details": None}), 1, "x")
    assert result == Reading(document_id=1)


@respx.mock
def test_one_document_is_sent_after_the_agreement(ai_client: TestClient) -> None:
    route = respx.post(CHAT).respond(200, json=reply(kind="Facture", subject=None, details=[]))
    respx.get(f"{API}/documents/7/").mock(return_value=httpx.Response(200, json=_doc(7)))
    path = "/api/v1/organization/documents/7"
    refused = ai_client.post(path, json={**AGREED, "model": "other"})
    assert refused.json()["error"]["code"] == "AI_PROVIDER_CHANGED" and not route.called
    assert ai_client.post(path, json=AGREED).json()["kind"] == "Facture"
    sent = json.loads(route.calls.last.request.content)
    assert "French" in sent["messages"][0]["content"]
    question = json.loads(sent["messages"][1]["content"])
    assert list(question) == ["document"] and "scan 7" not in question["document"]
    assert "a@example.org" not in route.calls.last.request.content.decode()


# ------------------------------------------------------------------- the plan


def test_the_model_groups_but_counts_nothing() -> None:
    groups = plan.collect([
        _reading(1, "Facture"), _reading(2, "Factures"), _reading(3, "Note de débit"),
        _reading(4, "Bulletin de paie"),
    ])[ItemKind.TYPE]
    assert [(group.name, len(group.documents)) for group in groups] == [
        ("Facture", 2), ("Note de débit", 1), ("Bulletin de paie", 1)
    ]
    merged = plan.merge(groups, [
        {"name": "Facture", "labels": ["Facture", "Note de débit", "Invented"]},
        {"name": "Autre", "labels": ["Note de débit"]},
        {"name": "", "labels": ["Bulletin de paie"]},
        "nonsense",
    ], [])
    assert {group.name: group.documents for group in merged} == {
        "Facture": {1, 2, 3}, "Bulletin de paie": {4}
    }


def test_a_model_that_puts_everything_together_is_not_believed() -> None:
    names = ["Facture", "Contrat", "Ordonnance", "Relevé"]

    def merged(answer: list[Any], known: list[plan.Known]) -> set[str]:
        groups = plan.collect([_reading(n, name) for n, name in enumerate(names, 1)])
        return {group.name for group in plan.merge(groups[ItemKind.TYPE], answer, known)}

    assert merged([{"name": "Type de document", "labels": names}], []) == set(names)
    # A name of its own gives way to one that was read.
    assert merged([{"name": "Papier", "labels": names[:2]}], []) == set(names) - {"Contrat"}
    both = [plan.Known(1, "Facture"), plan.Known(2, "Contrat")]
    assert merged([{"name": "Facture", "labels": names[:2]}], both) == set(names)
    assert merged([{"name": "Avis", "labels": ["Invented"]}], [plan.Known(3, "Avis")]) == set(names)


def test_a_name_that_says_nothing_is_left_out() -> None:
    items = plan.build(plan.collect([_reading(1, "Document", None, ("Date", "date"))]),
                       {kind: [] for kind in ItemKind}, 1)
    assert items == []


def test_the_examples_follow_the_language() -> None:
    assert "Facture" in reading.reading_question("x", "fr")[0]["content"]
    assert "Invoice" in reading.reading_question("x", "en")[0]["content"]


def test_existing_names_win_and_lonely_ones_are_left_out() -> None:
    readings = [_reading(number, "Facture", "Maison", ("Montant", "amount"))
                for number in range(1, 10)]
    readings += [_reading(10, "Carte", "Facture"), _reading(11, "Contrat")]
    items = plan.build(plan.collect(readings), {
        ItemKind.TYPE: [plan.Known(5, "factures"), plan.Known(6, "contrat")],
        ItemKind.TAG: [],
        ItemKind.FIELD: [plan.Known(8, "montant", CustomFieldDataType.FLOAT)],
    }, len(readings))
    assert [(item.kind.value, item.name, item.existing_id, item.documents) for item in items] == [
        ("document_type", "Facture", None, 9), ("document_type", "contrat", 6, 1),
        ("tag", "Maison", None, 9), ("custom_field", "montant", 8, 9),
    ]
    assert items[-1].data_type is CustomFieldDataType.FLOAT


@respx.mock
def test_a_proposal_survives_an_unusable_grouping(ai_client: TestClient) -> None:
    _references(tags=[{"id": 3, "name": "Maison", "matching_algorithm": 1}])
    route = respx.post(CHAT).respond(
        200, json={"choices": [{"message": {"content": "sorry"}}]}
    )
    body = {**AGREED, "readings": [
        _reading(1, "Facture", "Maison").model_dump(mode="json"),
        _reading(2, "Avis", "Maison").model_dump(mode="json"),
    ]}
    items = ai_client.post("/api/v1/organization/proposal", json=body).json()["items"]
    assert [(item["name"], item["existing_id"]) for item in items] == [
        ("Facture", None), ("Avis", None), ("Maison", 3)
    ]
    question = json.loads(json.loads(route.calls.last.request.content)["messages"][1]["content"])
    assert question["existing"]["subjects"] == ["Maison"]


# ---------------------------------------------------------------- the creation


@respx.mock
def test_only_missing_names_are_created(client: TestClient) -> None:
    _references(tags=[{"id": 3, "name": "maison", "matching_algorithm": 1}])
    respx.get(f"{API}/storage_paths/").mock(return_value=_page())
    types = respx.post(f"{API}/document_types/").mock(
        return_value=httpx.Response(201, json={"id": 9}))
    tags = respx.post(f"{API}/tags/")
    fields = respx.post(f"{API}/custom_fields/").mock(return_value=httpx.Response(403))
    result = client.post("/api/v1/organization/create", json={"items": [
        {"kind": "document_type", "name": " Facture "},
        {"kind": "document_type", "name": "facture"},
        {"kind": "tag", "name": "Maison"},
        {"kind": "custom_field", "name": "Montant", "data_type": "monetary"},
    ]}).json()["items"]
    assert [item["status"] for item in result] == ["created", "exists", "exists", "forbidden"]
    assert json.loads(types.calls.last.request.content) == {
        "name": "Facture", "matching_algorithm": 0}
    assert json.loads(fields.calls.last.request.content) == {
        "name": "Montant", "data_type": "monetary"}
    assert types.call_count == 1 and not tags.called


@respx.mock
def test_creation_stops_when_paperless_no_longer_answers(client: TestClient) -> None:
    _references()
    respx.get(f"{API}/storage_paths/").mock(return_value=_page())
    route = respx.post(f"{API}/tags/").mock(side_effect=[
        httpx.Response(400, json={"name": ["bad"]}), httpx.ReadTimeout("slow")])
    result = client.post("/api/v1/organization/create", json={"items": [
        {"kind": "tag", "name": name} for name in ("A", "B", "C")
    ]}).json()["items"]
    assert [item["status"] for item in result] == ["refused", "unknown", "unknown"]
    assert route.call_count == 2


# ------------------------------------------------------- overview and the draft


@respx.mock
def test_the_overview_needs_no_ai(client: TestClient) -> None:
    def tag(number: int, name: str, count: int, **values: Any) -> dict[str, Any]:
        return {"id": number, "name": name, "document_count": count, "matching_algorithm": 1,
                **values}

    _references(tags=[tag(1, "Assurance", 1), tag(2, "Assurances", 4),
                      tag(3, "Inbox", 1, is_inbox_tag=True)])
    respx.get(f"{API}/documents/", params={"document_type__isnull": "true"}).mock(
        return_value=_page(count=12))
    respx.get(f"{API}/documents/").mock(return_value=_page(count=40))
    assert client.get("/api/v1/organization/overview").json() == {
        "documents": 40, "without_type": 12, "tags_used_once": 1, "close_names": 1}
    assert client.post("/api/v1/organization/sample").json()["error"]["code"] == "AI_DISABLED"


def test_a_draft_is_kept_replaced_and_deleted(client: TestClient) -> None:
    path = "/api/v1/organization/draft"
    item = PlanItem(kind=ItemKind.TAG, name="Maison", documents=3).model_dump(mode="json")
    assert client.get(path).json() is None
    for kept in (True, False):
        body = {"source": "ai", "total": 40, "read": 20, "items": [{**item, "kept": kept}]}
        assert client.put(path, json=body).status_code == 204
        assert client.get(path).json() == body
    assert client.put(path, json={"source": "ai", "items": []}).status_code == 422
    assert client.delete(path).status_code == 204
    assert client.get(path).json() is None
    assert client.delete(path).status_code == 204
