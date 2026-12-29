"""New attempts, and rules started from a secret address."""

import json
from datetime import timedelta
from typing import Any
from typing import cast

import httpx
import pytest
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func
from sqlalchemy import select

from paperwrench.auth.service import AuthSession
from paperwrench.db.base import utcnow
from paperwrench.db.models import Job
from paperwrench.db.models import RuleSchedule
from paperwrench.db.models import ScheduleRun
from paperwrench.db.session import session_scope
from paperwrench.errors import PaperWrenchError
from paperwrench.schedules import triggers
from tests.backend.unit.test_previews import BASE
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_previews import mock_docs
from tests.backend.unit.test_schedules import approve
from tests.backend.unit.test_schedules import due
from tests.backend.unit.test_schedules import setup_rule
from tests.backend.unit.test_schedules import tick

PROFILE = "http://paperless.test/api/profile/"


def writable(*documents: dict[str, Any]) -> list[int]:
    """Serve documents that accept writes; returns the ids written, in order."""
    written: list[int] = []
    mock_docs(*documents)
    for document in documents:
        def patch(request: httpx.Request, document: dict[str, Any] = document) -> httpx.Response:
            document.update(json.loads(request.content))
            written.append(document["id"])
            return httpx.Response(200, json=document)

        def read(_: httpx.Request, document: dict[str, Any] = document) -> httpx.Response:
            return httpx.Response(200, json=document)

        respx.get(f"{BASE}{document['id']}/").mock(side_effect=read)
        respx.patch(f"{BASE}{document['id']}/").mock(side_effect=patch)
    return written


def runs(client: TestClient, schedule_id: int) -> list[dict[str, Any]]:
    return list(client.get(f"/api/v1/schedules/{schedule_id}/runs").json())


def address(client: TestClient, schedule_id: int) -> str:
    response = client.post(f"/api/v1/schedules/{schedule_id}/trigger")
    assert response.status_code == 201, response.text
    return str(response.json()["path"])


def hasten(schedule_id: int) -> None:
    with session_scope() as db:
        run = db.scalar(select(ScheduleRun).where(ScheduleRun.schedule_id == schedule_id)
                        .order_by(ScheduleRun.id.desc()))
        assert run is not None
        run.retry_at = utcnow() - timedelta(seconds=1)


@respx.mock
def test_reading_is_tried_again_then_given_up(
    client: TestClient, auth_record: AuthSession,
) -> None:
    written = writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    respx.get(PROFILE).respond(503)
    due(schedule_id)
    tick(client)
    before = utcnow()
    for attempt, minutes in ((1, 5), (2, 15), (3, 45)):
        [run] = runs(client, schedule_id)
        assert (run["status"], run["attempts"]) == ("retrying", attempt)
        assert run["error_code"] == "PAPERLESS_ERROR"
        with session_scope() as db:
            row = db.get(ScheduleRun, run["id"])
            assert row is not None and row.retry_at is not None
            assert abs(row.retry_at - before - timedelta(minutes=minutes)) < timedelta(minutes=1)
        tick(client)
        assert runs(client, schedule_id)[0]["attempts"] == attempt, "not before its time"
        hasten(schedule_id)
        tick(client)
    [run] = runs(client, schedule_id)
    assert (run["status"], run["attempts"], run["retry_at"]) == ("failed", 4, None)
    schedule = client.get("/api/v1/schedules").json()[0]
    assert schedule["enabled"] and schedule["notification"] == "PAPERLESS_ERROR"
    assert written == []


@respx.mock
def test_a_later_attempt_succeeds_once(client: TestClient, auth_record: AuthSession) -> None:
    written = writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    respx.get(PROFILE).respond(503)
    due(schedule_id)
    tick(client)
    respx.get(PROFILE).respond(200, json={"id": 1, "username": "test"})
    hasten(schedule_id)
    tick(client)
    tick(client)
    [run] = runs(client, schedule_id)
    assert (run["status"], run["attempts"], run["error_code"]) == ("completed", 2, None)
    assert written == [1]
    assert client.get("/api/v1/schedules").json()[0]["notification"] is None


@respx.mock
def test_an_uncertain_write_is_never_tried_again(
    client: TestClient, auth_record: AuthSession,
) -> None:
    writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    write = respx.patch(f"{BASE}1/").mock(side_effect=httpx.ReadTimeout("lost"))
    due(schedule_id)
    for _ in range(3):
        tick(client)
    [run] = runs(client, schedule_id)
    assert run["job_id"] is not None and run["retry_at"] is None and run["attempts"] == 1
    assert write.call_count == 1
    assert not client.get("/api/v1/schedules").json()[0]["enabled"]


@respx.mock
def test_no_new_attempt_after_the_next_occurrence_or_a_pause(
    client: TestClient, auth_record: AuthSession,
) -> None:
    writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    respx.get(PROFILE).respond(503)
    due(schedule_id)
    tick(client)
    # The next occurrence replaces the late one.
    due(schedule_id)
    tick(client)
    newest, oldest = runs(client, schedule_id)
    assert (oldest["status"], newest["status"]) == ("failed", "retrying")
    client.post(f"/api/v1/schedules/{schedule_id}/disable")
    tick(client)
    assert runs(client, schedule_id)[0]["status"] == "cancelled"


@respx.mock
def test_an_address_only_treats_the_received_document(
    client: TestClient, auth_record: AuthSession,
) -> None:
    written = writable(doc(1), doc(2), doc(3))
    collection = client.post("/api/v1/collections", json={"name": "Two", "document_ids": [1, 2]})
    rule_id, body = setup_rule(client, auth_record)
    rule = client.get(f"/api/v1/rules/{rule_id}").json()
    definition = {**rule["definition"], "target": {
        "kind": "collection", "collection_id": collection.json()["id"],
    }}
    client.put(f"/api/v1/rules/{rule_id}", json={
        "name": "Received", "definition": definition, "expected_revision": 1,
    })
    preview = client.post(f"/api/v1/rules/{rule_id}/preview").json()
    from tests.backend.unit.test_previews import confirmation

    body["preview"] = {"preview_id": preview["id"],
                       **confirmation(preview, preview["transformation"])}
    body["recurrence"]["frequency"] = "trigger"
    schedule_id = approve(client, body)
    assert client.get("/api/v1/schedules").json()[0]["next_run_at"] is None
    path = address(client, schedule_id)

    # As Paperless sends it: fields of a form, JSON, or JSON written as text.
    assert client.post(path, data={"document_id": "2"}).status_code == 202
    link = {"doc_url": "https://paperless.example/base/documents/3/"}
    assert client.post(path, json=link).json() == {"received": True}
    assert client.post(path, json=json.dumps({"document_id": 2})).status_code == 202
    tick(client)
    tick(client)
    other, treated = runs(client, schedule_id)
    assert (treated["document_id"], treated["status"]) == (2, "completed")
    # Outside the rule, even though the caller asked for it.
    assert (other["document_id"], other["status"], other["job_id"]) == (3, "not_targeted", None)
    assert written == [2]
    job = client.get(f"/api/v1/jobs/{treated['job_id']}").json()
    assert job["rule_id"] == rule_id and job["total"] == 1


@respx.mock
def test_secret_is_shown_once_replaced_and_revoked(
    client: TestClient, auth_record: AuthSession,
) -> None:
    writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    first = address(client, schedule_id)
    secret = first.rsplit("/", 1)[1]
    shown = client.get("/api/v1/schedules")
    assert shown.json()[0]["trigger_created_at"] and secret not in shown.text
    with session_scope() as db:
        row = db.get(RuleSchedule, schedule_id)
        assert row is not None and row.trigger_hash == triggers.digest(secret)
        assert secret not in (row.trigger_hash or "")

    second = address(client, schedule_id)
    call = {"document_id": 1}
    assert client.post(first, json=call).status_code == 404
    assert client.post(second, json=call).status_code == 202
    revoked = client.delete(f"/api/v1/schedules/{schedule_id}/trigger")
    assert revoked.json()["trigger_created_at"] is None
    assert client.post(second, json=call).status_code == 404
    tick(client)
    assert [run["status"] for run in runs(client, schedule_id)] == ["cancelled"]

    # Someone else's schedule, then a schedule that is not approved any more.
    auth_record.paperless_user_id = 2
    assert client.post(f"/api/v1/schedules/{schedule_id}/trigger").status_code == 404
    assert client.delete(f"/api/v1/schedules/{schedule_id}/trigger").status_code == 404
    auth_record.paperless_user_id = 1
    third = address(client, schedule_id)
    client.post(f"/api/v1/schedules/{schedule_id}/disable")
    assert client.post(third, json=call).status_code == 404
    assert client.post(f"/api/v1/schedules/{schedule_id}/trigger").status_code == 409
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(Job)) == 0


@respx.mock
def test_address_needs_no_session_but_changes_nothing_else(
    client: TestClient, auth_record: AuthSession,
) -> None:
    from paperwrench.api.deps import get_auth_session

    writable(doc(1))
    _, body = setup_rule(client, auth_record)
    path = address(client, approve(client, body))
    app = cast(FastAPI, client.app)
    override = app.dependency_overrides.pop(get_auth_session)
    try:
        assert client.get("/api/v1/schedules").status_code == 401
        assert client.post(path, json={"document_id": 1}).status_code == 202
        assert client.get(path).status_code in {404, 405}
        assert client.post("/api/v1/hooks/unknown", json={"document_id": 1}).status_code == 404
    finally:
        app.dependency_overrides[get_auth_session] = override


@respx.mock
def test_calls_are_bounded(
    client: TestClient, auth_record: AuthSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    path = address(client, schedule_id)
    state = cast(FastAPI, client.app).state
    assert client.post(path, content=b"x" * 20_000).status_code == 413
    monkeypatch.setattr(triggers, "MAX_WAITING", 2)
    for number in (1, 2):
        assert client.post(path, json={"document_id": number}).status_code == 202
    assert client.post(path, json={"document_id": 3}).status_code == 429
    # Already waiting: accepted, without another run.
    assert client.post(path, json={"document_id": 2}).status_code == 202
    assert len(runs(client, schedule_id)) == 2
    state.triggers.calls.limit = 5
    refused = client.post(path, json={"document_id": 2})
    assert refused.status_code == 429 and refused.json()["error"]["code"] == "RATE_LIMITED"
    state.credential_vault.settings.webhooks = False
    assert client.post(path, json={"document_id": 1}).status_code == 404


@pytest.mark.parametrize(("body", "kind"), [
    (b"", "application/json"),
    (b"[1]", "application/json"),
    (b"\xff", "application/json"),
    (b'{"document_id": true}', "application/json"),
    (b'{"document_id": 0}', "application/json"),
    (b'{"document_id": 1.5}', "application/json"),
    (b'{"document_id": "99999999999"}', "application/json"),
    (b'{"doc_url": "https://paperless.example/dashboard"}', "application/json"),
    (b'{"doc_url": "https://[broken/documents/1/"}', "application/json"),
    (b"document_id=", "application/x-www-form-urlencoded"),
    (b"[" * 16_000, "application/json"),
])
def test_unusable_calls_are_refused(body: bytes, kind: str) -> None:
    with pytest.raises(PaperWrenchError) as caught:
        triggers.document_id(body, kind)
    assert caught.value.status_code == 422


@respx.mock
def test_a_failed_document_stops_the_next_ones(
    client: TestClient, auth_record: AuthSession,
) -> None:
    written = writable(doc(1), doc(2))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    path = address(client, schedule_id)
    respx.patch(f"{BASE}1/").mock(side_effect=httpx.ReadTimeout("lost"))
    for number in (1, 2):
        client.post(path, json={"document_id": number})
    tick(client)
    tick(client)
    second, first = runs(client, schedule_id)
    assert first["job_id"] is not None and first["status"] == "partial"
    assert (second["status"], second["error_code"]) == ("cancelled", "APPROVAL_CHANGED")
    assert written == []


@respx.mock
def test_received_documents_survive_a_restart_and_wait_for_no_calendar(
    client: TestClient, auth_record: AuthSession,
) -> None:
    written = writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    path = address(client, schedule_id)
    client.post(path, json={"document_id": 1})
    engine = cast(FastAPI, client.app).state.schedules
    # A received document in progress delays the calendar instead of using it up.
    run_id = engine.claim_waiting()
    due(schedule_id)
    assert engine.claim(schedule_id) is None
    assert len(runs(client, schedule_id)) == 1
    assert client.portal is not None
    client.portal.call(engine.execute, run_id)
    tick(client)
    tick(client)
    assert written == [1]
    assert [run["document_id"] for run in runs(client, schedule_id)] == [None, 1]
