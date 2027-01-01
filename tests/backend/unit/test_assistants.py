"""Assistants through MCP: who may call, what they read, and that they apply nothing."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpx
import httpx2
import pytest
import respx
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select

from paperwrench.assistants import keys
from paperwrench.assistants.keys import KeyInput
from paperwrench.config import Settings
from paperwrench.db.models import AssistantKey
from paperwrench.db.models import FilingDocument
from paperwrench.db.session import session_scope
from paperwrench.filing.model import FilingRequest
from paperwrench.filing.service import store_round
from paperwrench.main import create_app

API = "http://paperless.test/api"
PROFILE = {"id": 42, "username": "alice", "first_name": "Alice"}
TEXT = "Facture de mars 2024\nTotal TTC : 84,20 €\nContact : jean@example.org\n"
DOCUMENTS = {
    1: {"id": 1, "title": "scan 1", "content": TEXT, "document_type": None, "correspondent": None,
        "tags": [], "created": "2024-03-05", "user_can_change": True,
        "custom_fields": [{"field": 2, "value": "opaque"}]},
    2: {"id": 2, "title": "scan 2", "content": TEXT, "document_type": 1, "correspondent": None,
        "tags": [7], "created": "2024-04-05", "user_can_change": False, "custom_fields": []},
}
REFERENCES: dict[str, list[dict[str, Any]]] = {
    "document_types": [{"id": 1, "name": "Facture", "document_count": 1}],
    "tags": [{"id": 7, "name": "Énergie"}, {"id": 8, "name": "Banque"},
             {"id": 9, "name": "banque"}],
    "correspondents": [],
    "custom_fields": [
        {"id": 1, "name": "Montant", "data_type": "monetary"},
        {"id": 2, "name": "État", "data_type": "select",
         "extra_data": {"select_options": [{"id": "opaque", "label": "Payé"}]}},
    ],
}


def _page(items: list[Any]) -> httpx.Response:
    return httpx.Response(200, json={"count": len(items), "next": None, "results": items})


def paperless() -> respx.Route:
    """Paperless with two documents. A write would match no route and fail the test."""
    respx.get(f"{API}/profile/").respond(200, json=PROFILE)
    for name, items in REFERENCES.items():
        respx.get(f"{API}/{name}/").mock(return_value=_page(items))
    for number, document in DOCUMENTS.items():
        respx.get(f"{API}/documents/{number}/").respond(200, json=document)
    respx.get(url__regex=rf"{API}/documents/\d+/").respond(404)
    return respx.get(f"{API}/documents/").mock(return_value=_page(list(DOCUMENTS.values())))


@pytest.fixture
def app_client(settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(settings.model_copy(update={
        "credential_key": SecretStr(Fernet.generate_key().decode()),
        "paperless_public_url": "https://paperless.example.org",
    }))) as client:
        yield client


def signed_in(client: TestClient) -> dict[str, str]:
    answer = client.post("/api/v1/auth/register", json={
        "token": "alice-paperless-private-token", "password": "alice-long-password",
        "locale": "fr",
    })
    assert answer.status_code == 200, answer.text
    return {"X-CSRF-Token": answer.json()["csrf_token"]}


def new_key(client: TestClient, *, reads_text: bool = True) -> str:
    created = client.post("/api/v1/assistants/keys", headers=signed_in(client),
                          json={"name": "Claude", "reads_text": reads_text})
    assert created.status_code == 201, created.text
    client.cookies.clear()
    secret: str = created.json()["secret"]
    return secret


def rpc(client: TestClient, secret: str, method: str, params: Any = None) -> httpx2.Response:
    answer: httpx2.Response = client.post("/mcp", json={
        "jsonrpc": "2.0", "id": 1, "method": method, "params": params or {},
    }, headers={"Authorization": f"Bearer {secret}", "MCP-Protocol-Version": "2025-11-25",
                "Accept": "application/json, text/event-stream"})
    return answer


def call(client: TestClient, secret: str, tool: str, **arguments: Any) -> Any:
    answer = rpc(client, secret, "tools/call", {"name": tool, "arguments": arguments})
    assert answer.status_code == 200, answer.text
    result = answer.json()["result"]
    if result.get("isError"):
        return result["content"][0]["text"]
    return result["structuredContent"]


# --------------------------------------------------------------------- who may call


@respx.mock
def test_only_a_living_key_opens_the_door(app_client: TestClient) -> None:
    paperless()
    for secret in ("", "pwk_unknown"):
        refused = rpc(app_client, secret, "tools/list")
        assert refused.status_code == 401
        assert refused.headers["www-authenticate"] == "Bearer"
    csrf = signed_in(app_client)
    # The cookie of a browser is not a key.
    assert rpc(app_client, "", "tools/list").status_code == 401
    created = app_client.post("/api/v1/assistants/keys", headers=csrf,
                              json={"name": "Claude"}).json()
    assert created["reads_text"] is False
    with session_scope() as db:
        row = db.scalars(select(AssistantKey)).one()
        assert created["secret"] not in (row.key_hash, row.name)
    assert rpc(app_client, created["secret"], "tools/list").status_code == 200
    listed = app_client.get("/api/v1/assistants")
    assert created["secret"] not in listed.text
    assert listed.json()["keys"][0]["last_used_at"] is not None

    keys.create(99, KeyInput(name="other"))
    other = keys.owned(99)[0].id
    assert app_client.delete(f"/api/v1/assistants/keys/{other}", headers=csrf).status_code == 404
    gone = app_client.delete(f"/api/v1/assistants/keys/{created['id']}", headers=csrf)
    assert gone.status_code == 204
    assert rpc(app_client, created["secret"], "tools/list").status_code == 401


@respx.mock
def test_deleting_the_account_deletes_its_keys(app_client: TestClient) -> None:
    paperless()
    csrf = signed_in(app_client)
    secret = app_client.post("/api/v1/assistants/keys", headers=csrf,
                             json={"name": "Claude"}).json()["secret"]
    assert app_client.delete("/api/v1/auth/credentials", headers=csrf).status_code == 204
    assert rpc(app_client, secret, "tools/list").status_code == 401


@respx.mock
def test_a_revoked_paperless_token_closes_the_door(app_client: TestClient) -> None:
    paperless()
    secret = new_key(app_client)
    respx.get(f"{API}/profile/").respond(401)
    refused = rpc(app_client, secret, "tools/list")
    assert refused.status_code == 502 and "tools" not in refused.text


def test_the_administrator_can_turn_it_off(settings: Settings) -> None:
    with TestClient(create_app(settings.model_copy(update={"allow_assistants": False}))) as client:
        assert rpc(client, "pwk_x", "tools/list").status_code == 404


def test_repeated_wrong_keys_are_slowed_down(app_client: TestClient) -> None:
    codes = {rpc(app_client, "pwk_guess", "tools/list").status_code for _ in range(40)}
    assert codes == {401, 429}


# ------------------------------------------------------------------- what they read


@respx.mock
def test_no_tool_applies_deletes_or_confirms(app_client: TestClient) -> None:
    paperless()
    found = rpc(app_client, new_key(app_client), "tools/list").json()["result"]["tools"]
    writing = {item["name"] for item in found if not item["annotations"]["readOnlyHint"]}
    assert writing == {"propose_organization", "propose_filing"}
    assert {item["name"] for item in found} - writing == {
        "search_documents", "read_document", "list_names", "statistics", "missing_information",
        "duplicates", "missing_documents",
    }


@respx.mock
def test_documents_are_found_by_names(app_client: TestClient) -> None:
    listing = paperless()
    secret = new_key(app_client)
    found = call(app_client, secret, "search_documents", document_type="facture", text="mars",
                 tags=["Énergie"], created_from="2024-01-01", without="Montant")
    assert (found["total"], found["page_count"]) == (2, 1)
    assert found["documents"][0] == {
        "document_id": 1, "title": "scan 1", "document_type": None, "correspondent": None,
        "tags": [], "created": "2024-03-05", "fields": {"État": "Payé"},
        "link": "https://paperless.example.org/documents/1/details",
    }
    sent = listing.calls.last.request.url.params
    assert sent["page_size"] == "25" and sent["text"] == "mars"
    for name in ("Inconnu", "BANQUE"):
        assert "Use list_names" in call(app_client, secret, "search_documents", tags=[name])
    names = call(app_client, secret, "list_names", kind="custom_field")["names"]
    assert names[1] == {"name": "État", "documents": None, "data_type": "select",
                        "choices": ["Payé"]}


@respx.mock
def test_the_text_is_read_only_when_allowed_and_masked(app_client: TestClient) -> None:
    paperless()
    secret = new_key(app_client)
    shown = call(app_client, secret, "read_document", document_id=1)
    assert shown["text"].startswith("Facture de mars") and "jean@" not in shown["text"]
    assert shown["next_start"] is None
    assert "Total" in call(app_client, secret, "read_document", document_id=1, start=10)["text"]
    closed = keys.create(42, KeyInput(name="Prudent")).secret
    hidden = call(app_client, closed, "read_document", document_id=1)
    assert hidden["text"] is None and hidden["title"] == "scan 1"
    assert "Facture" not in str(hidden)


@respx.mock
def test_checks_that_never_ran_say_so(app_client: TestClient) -> None:
    paperless()
    secret = new_key(app_client)
    assert call(app_client, secret, "duplicates")["last_search"] is None
    assert call(app_client, secret, "missing_information") == {"result": []}
    assert call(app_client, secret, "missing_documents") == {"result": []}


@respx.mock
def test_the_log_names_the_tool_and_never_the_content(app_client: TestClient) -> None:
    paperless()
    secret = new_key(app_client)
    call(app_client, secret, "search_documents", text="mot-confidentiel")
    call(app_client, secret, "read_document", document_id=404)
    calls = keys.calls(42)
    assert [(item.tool, item.documents, item.succeeded, item.key_name) for item in calls] == [
        ("read_document", 0, False, "Claude"), ("search_documents", 2, True, "Claude"),
    ]
    assert keys.calls(99) == []
    assert "confidentiel" not in str([item.model_dump() for item in calls])


# ----------------------------------------------------------------- what they propose


@respx.mock
def test_a_filing_waits_for_the_person(app_client: TestClient) -> None:
    paperless()
    secret = new_key(app_client)
    answer = call(app_client, secret, "propose_filing", documents=[
        {"document_id": 1, "document_type": "facture", "tags": ["énergie"],
         "fields": {"Montant": "84,20 €", "État": "payé"}, "passage": "Facture de mars 2024"},
        {"document_id": 2, "document_type": "Facture"},
        {"document_id": 3, "document_type": "Facture"},
    ])
    assert answer["accepted"] == 1 and "review" in answer["next_step"]
    assert [item["document_id"] for item in answer["refused"]] == [2, 3]
    with session_scope() as db:
        row = db.scalars(select(FilingDocument)).one()
        assert (row.owner_id, row.document_id, row.status) == (42, 1, "proposed")
        assert row.choice_json is not None and '"EUR84.20"' in row.choice_json
        assert row.proposal_json is not None and "Facture de mars 2024" in row.proposal_json

    for wrong, reason in (
        ({"document_type": "Contrat"}, "document type"), ({"tags": ["Banque"]}, "tag"),
        ({"fields": {"Montant": "beaucoup"}}, "monetary"), ({"fields": {"X": "1"}}, "field"),
        ({}, "Nothing"),
    ):
        refused = call(app_client, secret, "propose_filing",
                       documents=[{"document_id": 1, **wrong}])
        assert refused["accepted"] == 0 and reason in refused["refused"][0]["reason"]
    # A value that the document does not hold is shown, but never ticked in advance.
    call(app_client, secret, "propose_filing",
         documents=[{"document_id": 1, "fields": {"Montant": "99,99 €"}}])
    with session_scope() as db:
        row = db.scalars(select(FilingDocument)).one()
        assert row.status == "unsure" and '"doubtful":true' in (row.proposal_json or "")
        assert "99.99" not in (row.choice_json or "")
    # A second batch joins the same review, and replaces what it says again.
    call(app_client, secret, "propose_filing", documents=[{"document_id": 1, "tags": ["Énergie"]}])
    with session_scope() as db:
        choice = db.scalars(select(FilingDocument.choice_json)).one()
        assert choice is not None and "EUR84.20" not in choice
    assert all(item.request.method == "GET" for item in respx.calls)


@respx.mock
def test_the_work_of_the_person_is_never_replaced(app_client: TestClient) -> None:
    paperless()
    secret = new_key(app_client)
    store_round(42, FilingRequest.model_validate({
        "targets": {"source": "ids", "document_ids": [1]}
    }), [1])
    assert "already filing" in call(app_client, secret, "propose_filing", documents=[
        {"document_id": 1, "document_type": "Facture"},
    ])
    names = [{"kind": "document_type", "name": "FACTURE"}, {"kind": "tag", "name": "Maison"},
             {"kind": "tag", "name": "maison"},
             {"kind": "custom_field", "name": "Total", "data_type": "monetary"}]
    known = call(app_client, secret, "propose_organization", names=names[:1])
    assert (known["waiting"], known["already_exist"]) == (0, ["Facture"])
    left = call(app_client, secret, "propose_organization", names=names)
    assert (left["waiting"], left["already_exist"]) == (2, ["Facture"])
    assert "already waiting" in call(app_client, secret, "propose_organization", names=names)
    from paperwrench.organization.service import load_draft

    draft = load_draft(42)
    assert draft is not None and draft.source == "assistant"
    assert [(item.name, item.existing_id) for item in draft.items] == [
        ("Facture", 1), ("Maison", None), ("Total", None),
    ]
    assert all(item.request.method == "GET" for item in respx.calls)
