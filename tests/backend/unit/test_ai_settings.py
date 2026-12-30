"""The AI provider chosen on screen: who may, what is kept, and what never leaves."""

from __future__ import annotations

from typing import Any
from typing import cast

import httpx
import pytest
import respx
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr

from paperwrench.api.v1 import ai_settings as api
from paperwrench.auth.credentials import CredentialVault
from paperwrench.config import Settings
from paperwrench.db.models import AiSettings
from paperwrench.db.session import session_scope
from paperwrench.schedules.throttle import Throttle
from paperwrench.suggestions.configuration import AiConfiguration
from paperwrench.suggestions.configuration import check_url
from tests.backend.unit.test_ai_suggestions import reply

PAGE = "/api/v1/ai-settings"
KEY = "sk-very-secret-key"
SERVER = "http://ai.lan:11434"


def _body(**values: Any) -> dict[str, Any]:
    return {"url": SERVER, "key": KEY, "model": "tiny", "daily_documents": 5,
            "timeout": 60, **values}


@pytest.fixture
def account(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> Any:
    state = cast(FastAPI, client.app).state
    state.ai_configuration = AiConfiguration(state.ai_configuration._server.model_copy(update={
        "credential_key": SecretStr(Fernet.generate_key().decode()),
    }), CredentialVault(state.sessions.settings.model_copy(update={
        "credential_key": SecretStr(Fernet.generate_key().decode()),
    })))
    monkeypatch.setattr(api, "_requests", Throttle(limit=20))
    with respx.mock(assert_all_called=False) as router:
        router.route(host="testserver").pass_through()
        router.get("http://paperless.test/api/ui_settings/").mock(
            return_value=httpx.Response(200, json={"user": {"is_superuser": True}})
        )
        yield router


def _demote(router: Any) -> None:
    router.get("http://paperless.test/api/ui_settings/").mock(
        return_value=httpx.Response(200, json={"user": {"is_superuser": False}})
    )


def test_a_saved_provider_is_used_at_once_and_its_key_is_never_shown(
    client: TestClient, account: Any
) -> None:
    assert client.get(PAGE).json()["source"] == "none"
    answer = client.put(PAGE, json=_body())
    assert answer.json() == {
        "editable": True, "source": "saved", "url": f"{SERVER}/v1", "model": "tiny",
        "has_key": True, "daily_documents": 5, "timeout": 60,
    }
    assert KEY not in client.get(PAGE).text
    status = client.get("/api/v1/suggestions/status").json()
    assert (status["host"], status["model"]) == ("ai.lan:11434", "tiny")
    assert status["remaining_today"] == 5
    with session_scope() as db:
        row = db.get(AiSettings, 1)
        assert row is not None and row.encrypted_key and KEY not in row.encrypted_key

    assert client.delete(PAGE).json()["source"] == "none"
    assert client.get("/api/v1/suggestions/status").json()["enabled"] is False


def test_the_saved_key_stays_with_its_server(client: TestClient, account: Any) -> None:
    client.put(PAGE, json=_body())
    same = account.get(f"{SERVER}/v1/models").mock(
        return_value=httpx.Response(200, json={"data": [{"id": "tiny"}, {"id": 3}, "x"]})
    )
    other = account.get("http://other.lan/v1/models").mock(
        return_value=httpx.Response(200, json={"data": []})
    )
    assert client.post(f"{PAGE}/models", json={"url": SERVER}).json() == {"names": ["tiny"]}
    assert client.post(f"{PAGE}/models", json={"url": "http://other.lan"}).json() == {"names": []}
    assert same.calls.last.request.headers["authorization"] == f"Bearer {KEY}"
    assert "authorization" not in other.calls.last.request.headers

    assert client.put(PAGE, json=_body(key=None, model="other")).json()["has_key"]
    assert not client.put(PAGE, json=_body(key=None, url="http://other.lan")).json()["has_key"]
    client.put(PAGE, json=_body())
    assert not client.put(PAGE, json=_body(key="")).json()["has_key"]


def test_only_an_administrator_changes_it(client: TestClient, account: Any) -> None:
    client.put(PAGE, json=_body())
    _demote(account)
    view = client.get(PAGE).json()
    assert (view["editable"], view["url"], view["model"]) == (False, None, "tiny")
    for method, path, body in (
        ("PUT", "", _body()), ("DELETE", "", None),
        ("POST", "/models", {"url": SERVER}), ("POST", "/test", None),
    ):
        answer = client.request(method, PAGE + path, json=body)
        assert (answer.status_code, answer.json()["error"]["code"]) == (403, "AI_NOT_ADMIN")
    assert client.get("/api/v1/suggestions/status").json()["enabled"] is True


def test_the_test_sends_an_invented_text(client: TestClient, account: Any) -> None:
    client.put(PAGE, json=_body())
    chat = account.post(f"{SERVER}/v1/chat/completions").mock(return_value=httpx.Response(
        200, json=reply(kind="Invoice", subject="Energy", details=[])
    ))
    assert client.post(f"{PAGE}/test").json()["seconds"] >= 0
    assert "Electricity invoice" in chat.calls.last.request.content.decode()
    chat.mock(return_value=httpx.Response(
        200, json={"choices": [{"message": {"content": "Hello!"}}]}
    ))
    assert client.post(f"{PAGE}/test").json()["error"]["code"] == "AI_INVALID_ANSWER"


@pytest.mark.parametrize("url", [
    "ftp://ai.lan", "http://", "http://user:pass@ai.lan", "http://ai.lan/v1?key=1",
    "http://169.254.169.254/latest", "http://ai.lan:port", "ai.lan",
])
def test_an_unsuitable_address_is_refused(client: TestClient, account: Any, url: str) -> None:
    answer = client.put(PAGE, json=_body(url=url))
    assert (answer.status_code, answer.json()["error"]["code"]) == (422, "AI_ADDRESS_INVALID")


def test_a_given_path_is_kept() -> None:
    assert check_url(" https://ai.test/openai/v1/ ") == "https://ai.test/openai/v1"
    assert check_url("http://ai.lan:11434/") == "http://ai.lan:11434/v1"


def test_the_choice_replaces_the_environment(settings: Settings, client: TestClient) -> None:
    """The saved row wins at the next start; without it, the environment is back."""
    server = settings.model_copy(update={"ai_url": "http://env.lan/v1", "ai_model": "env"})
    vault = client.app.state.credential_vault  # type: ignore[attr-defined]
    configuration = AiConfiguration(server, vault)
    assert configuration.view(editable=True).source == "server"
    with session_scope() as db:
        db.add(AiSettings(id=1, url=f"{SERVER}/v1", model="tiny", encrypted_key="unreadable",
                          daily_documents=3, timeout=30))
    current = configuration.effective()
    assert (current.ai_host, current.ai_model, current.ai_api_key.get_secret_value()) == (
        "ai.lan:11434", "tiny", "")
    assert configuration.remove().ai_model == "env"
