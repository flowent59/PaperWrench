"""Notifications: what is told, to whom, and what never leaves the server."""

import json
from collections.abc import Iterator
from datetime import timedelta
from typing import Any
from typing import cast

import httpx
import httpx2
import pytest
import respx
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select

from paperwrench.api.v1 import notifications as api
from paperwrench.auth.credentials import CredentialVault
from paperwrench.auth.service import AuthSession
from paperwrench.db.base import utcnow
from paperwrench.db.models import NotificationEvent
from paperwrench.db.models import NotificationSettings
from paperwrench.db.session import session_scope
from paperwrench.notifications.service import NotificationService
from paperwrench.notifications.service import payload
from paperwrench.schedules.throttle import Throttle
from tests.backend.unit.test_previews import BASE
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_schedules import approve
from tests.backend.unit.test_schedules import due
from tests.backend.unit.test_schedules import setup_rule
from tests.backend.unit.test_schedules import tick
from tests.backend.unit.test_triggers import writable

URL = "https://home.example/api/webhook/secret-identifier"
API = "/api/v1/notifications"


@pytest.fixture
def service(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> Iterator[NotificationService]:
    state = cast(FastAPI, client.app).state
    vault = CredentialVault(state.sessions.settings.model_copy(update={
        "credential_key": SecretStr(Fernet.generate_key().decode()),
    }))
    state.credential_vault = state.notifications.vault = vault
    monkeypatch.setattr(api, "_tests", Throttle(limit=10))
    yield cast(NotificationService, state.notifications)


def save(client: TestClient, **changes: Any) -> httpx2.Response:
    answer: httpx2.Response = client.put(API, json={
        "kind": "json", "url": URL, "on_finished": True, "on_failed": True, "on_approval": True,
        **changes,
    })
    return answer


def deliver(client: TestClient, service: NotificationService) -> None:
    assert client.portal is not None
    client.portal.call(service.deliver)


def sent(route: respx.Route) -> list[dict[str, Any]]:
    return [json.loads(call.request.content) for call in route.calls]


@respx.mock
def test_address_is_never_returned_or_stored_in_clear(
    client: TestClient, auth_record: AuthSession, service: NotificationService,
) -> None:
    assert client.get(API).json() == {"available": True, "settings": None}
    answer = save(client)
    assert answer.status_code == 200 and "secret-identifier" not in answer.text
    assert answer.json()["settings"]["host"] == "home.example"
    with session_scope() as db:
        row = db.get(NotificationSettings, 1)
        assert row is not None and "secret-identifier" not in row.encrypted_url
    # The other choices change without typing it again.
    kept = save(client, url=None, on_finished=False)
    assert kept.json()["settings"]["on_finished"] is False
    route = respx.post(URL).respond(200)
    assert client.post(f"{API}/test").json() == {"error_code": None}
    assert sent(route)[0]["event"] == "test"
    auth_record.paperless_user_id = 2
    assert client.get(API).json()["settings"] is None
    assert client.post(f"{API}/test").status_code == 422
    auth_record.paperless_user_id = 1
    assert client.delete(API).status_code == 204
    assert client.get(API).json()["settings"] is None


@pytest.mark.parametrize("url", [
    "ftp://home.example/x", "home.example/x", "http://", "http://169.254.169.254/latest",
    "http://[fe80::1]/x", "http://[::ffff:169.254.169.254]/x", "http://0.0.0.0/x",
    "http://home.example:99999/x", "http://[broken/x", "",
])
def test_unusable_addresses(
    client: TestClient, service: NotificationService, url: str,
) -> None:
    refused = save(client, url=url)
    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "NOTIFICATION_ADDRESS_INVALID"


def test_unavailable_without_key_or_permission(client: TestClient) -> None:
    assert client.get(API).json()["available"] is False
    assert save(client).status_code == 503
    assert client.post(f"{API}/test").status_code == 503


@respx.mock
def test_ntfy_gets_its_own_format(client: TestClient, service: NotificationService) -> None:
    assert save(client, kind="ntfy", url="https://ntfy.example/a/b").status_code == 422
    save(client, kind="ntfy", url="https://ntfy.example/my-topic?auth=abc")
    route = respx.post("https://ntfy.example/", params={"auth": "abc"}).respond(200)
    client.post(f"{API}/test")
    assert sent(route) == [{
        "topic": "my-topic", "title": "PaperWrench - Test", "priority": 3,
        "message": "PaperWrench can send you notifications.",
    }]


@respx.mock
def test_test_button_reports_without_details(
    client: TestClient, service: NotificationService,
) -> None:
    save(client)
    route = respx.post(URL).respond(302, headers={"location": "http://127.0.0.1/"})
    answer = client.post(f"{API}/test")
    assert answer.json() == {"error_code": "NOTIFICATION_REFUSED"} and route.call_count == 1
    respx.post(URL).mock(side_effect=httpx.ConnectError("secret detail"))
    assert client.post(f"{API}/test").json() == {"error_code": "NOTIFICATION_UNREACHABLE"}
    assert client.get(API).json()["settings"]["last_error"] == "NOTIFICATION_UNREACHABLE"
    for _ in range(8):
        client.post(f"{API}/test")
    assert client.post(f"{API}/test").status_code == 429


@respx.mock
def test_finished_job_without_any_title(
    client: TestClient, auth_record: AuthSession, service: NotificationService,
) -> None:
    writable(doc(1, title="Ordonnance"))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    save(client)
    route = respx.post(URL).respond(200)
    due(schedule_id)
    tick(client)
    for _ in range(100):
        deliver(client, service)
        if route.called:
            break
    deliver(client, service)
    [message] = sent(route)
    assert message["event"] == "job_finished" and message["succeeded"] == 1
    assert message["path"] == f"/jobs/{message['job_id']}"
    assert message["message"] == (
        f"Job #{message['job_id']} “Daily”: 1 of 1 documents modified, 0 left aside, 0 failed."
    )
    assert "Ordonnance" not in json.dumps(message) and "New" not in json.dumps(message)


@respx.mock
def test_uncertain_write_and_pause_are_told_once(
    client: TestClient, auth_record: AuthSession, service: NotificationService,
) -> None:
    writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    save(client, on_finished=False)
    respx.patch(f"{BASE}1/").mock(side_effect=httpx.ReadTimeout("lost"))
    route = respx.post(URL).respond(200)
    due(schedule_id)
    for _ in range(3):
        tick(client)
    deliver(client, service)
    deliver(client, service)
    assert [message["event"] for message in sent(route)] == ["job_failed", "approval_required"]


@respx.mock
def test_choices_and_retries(
    client: TestClient, auth_record: AuthSession, service: NotificationService,
) -> None:
    writable(doc(1))
    _, body = setup_rule(client, auth_record)
    schedule_id = approve(client, body)
    save(client, on_approval=False)
    respx.get("http://paperless.test/api/profile/").respond(401)
    due(schedule_id)
    tick(client)
    with session_scope() as db:
        assert db.scalars(select(NotificationEvent)).all() == [], "not asked for"
        db.add(NotificationEvent(owner_id=1, event="job_finished", data_json=json.dumps({
            "job_id": 1, "status": "completed", "total": 1, "succeeded": 1,
            "skipped": 0, "failed": 0,
        })))
    route = respx.post(URL).respond(500)
    for attempt in (1, 2, 3):
        deliver(client, service)
        deliver(client, service)
        assert route.call_count == attempt, "waits before the next attempt"
        with session_scope() as db:
            row = db.scalar(select(NotificationEvent))
            assert (row is None) == (attempt == 3), "given up after three"
            if row is not None:
                row.next_attempt_at = utcnow() - timedelta(seconds=1)
    assert client.get(API).json()["settings"]["last_error"] == "NOTIFICATION_REFUSED"


@pytest.mark.parametrize("locale", ["en", "fr"])
@pytest.mark.parametrize("event", [
    "job_finished", "job_failed", "run_failed", "approval_required", "test",
])
def test_every_message_is_complete(event: str, locale: str) -> None:
    data = {"job_id": 4, "rule_id": 2, "rule_name": None, "status": "interrupted",
            "total": 3, "succeeded": 1, "skipped": 1, "failed": 1}
    for status in ("failed", "interrupted"):
        body = payload(event, {**data, "status": status} if "job" in event else {
            "rule_id": 2, "rule_name": None,
        } if event != "test" else {}, locale, utcnow())
        assert "{" not in body["title"] + body["message"]
