"""The HTTP Apply boundary and durable History wire contract."""

import json
import time
from typing import Any

import httpx
import respx
from fastapi.testclient import TestClient

from tests.backend.unit.test_previews import BASE
from tests.backend.unit.test_previews import confirmation
from tests.backend.unit.test_previews import create
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_previews import mock_docs
from tests.backend.unit.test_previews import spec


@respx.mock
def test_apply_requires_matching_confirmation_and_history_is_paginated(client: TestClient) -> None:
    state = doc(1)
    mock_docs(state)
    respx.get(f"{BASE}1/").mock(side_effect=lambda _: httpx.Response(200, json=state))

    def patch(request: httpx.Request) -> httpx.Response:
        state.update(json.loads(request.content))
        return httpx.Response(200, json=state)

    writes = respx.patch(f"{BASE}1/").mock(side_effect=patch)
    body = spec()
    preview = create(client, body)
    request = {"preview_id": preview["id"], **confirmation(preview, body)}
    assert client.post("/api/v1/jobs", json={}).status_code == 422
    assert client.post("/api/v1/jobs", json={**request, "acknowledge": False}).status_code == 422
    assert (
        client.post("/api/v1/jobs", json={**request, "preview_token": "wrong"}).status_code == 409
    )
    assert not writes.called
    response = client.post("/api/v1/jobs", json=request)
    assert response.status_code == 201, response.text
    assert response.headers["cache-control"] == "no-store"
    job_id = response.json()["id"]
    assert client.post("/api/v1/jobs", json=request).status_code == 409
    final: dict[str, Any] = {}
    for _ in range(100):
        final = client.get(f"/api/v1/jobs/{job_id}").json()
        if final["status"] == "completed":
            break
        time.sleep(0.01)
    assert final["status"] == "completed"
    assert writes.call_count == 1
    history = client.get("/api/v1/jobs?page=1&page_size=25").json()
    assert history["total"] == 1 and len(history["items"]) == 1
    operations = client.get(f"/api/v1/jobs/{job_id}/operations?document_id=1").json()
    assert operations["items"][0]["written"]["raw"] == "New"
    for path in ("", "/targets", "/operations"):
        route = "/api/v1/jobs" if path == "" else f"/api/v1/jobs/{job_id}{path}"
        assert client.get(f"{route}?page_size=100000").status_code == 422
    assert client.post(f"/api/v1/jobs/{job_id}/resume").status_code == 409
    assert client.post(f"/api/v1/jobs/{job_id}/rollback").status_code == 422
    assert client.get("/api/v1/jobs/99999").status_code == 404
    assert preview["preview_token"] not in json.dumps(history)

    rollback_preview = client.post(f"/api/v1/jobs/{job_id}/rollback-preview")
    assert rollback_preview.status_code == 201, rollback_preview.text
    assert rollback_preview.headers["cache-control"] == "no-store"
    staged = rollback_preview.json()
    rollback_request = {
        "preview_id": staged["id"],
        "preview_token": staged["preview_token"],
        "target_fingerprint": staged["target_fingerprint"],
        "result_fingerprint": staged["result_fingerprint"],
        "version": 1,
        "acknowledge": True,
    }
    assert (
        client.post(
            f"/api/v1/jobs/{job_id}/rollback",
            json={
                **rollback_request,
                "preview_token": "wrong",
            },
        ).status_code
        == 409
    )
    assert (
        client.post(
            f"/api/v1/jobs/{job_id}/rollback",
            json={
                **rollback_request,
                "acknowledge": False,
            },
        ).status_code
        == 422
    )
    assert writes.call_count == 1
    restored = client.post(f"/api/v1/jobs/{job_id}/rollback", json=rollback_request)
    assert restored.status_code == 201, restored.text
    rollback_id = restored.json()["id"]
    assert restored.json()["rollback_of_job_id"] == job_id
    for _ in range(100):
        final = client.get(f"/api/v1/jobs/{rollback_id}").json()
        if final["status"] == "completed":
            break
        time.sleep(0.01)
    assert final["status"] == "completed" and state["title"] == "Ancien"
    assert client.post(f"/api/v1/jobs/{job_id}/rollback", json=rollback_request).status_code == 409
    assert client.get(f"/api/v1/jobs/{job_id}").json()["rollback_job_id"] == rollback_id
    assert writes.call_count == 2


@respx.mock
def test_legacy_review_confirmation_cannot_execute(client: TestClient) -> None:
    mock_docs(doc(1))
    body = spec()
    preview = create(client, body)
    request = confirmation(preview, body)
    assert client.post(f"/api/v1/previews/{preview['id']}/confirm", json=request).status_code == 200
    assert (
        client.post("/api/v1/jobs", json={"preview_id": preview["id"], **request}).status_code
        == 409
    )
    assert all(call.request.method == "GET" for call in respx.calls)


@respx.mock
def test_outage_resume_and_retry_over_http(client: TestClient) -> None:
    states = {1: doc(1), 2: doc(2)}
    mock_docs(*states.values())
    down = False

    def read(request: httpx.Request) -> httpx.Response:
        if down:
            raise httpx.ConnectError("refused")
        return httpx.Response(200, json=states[int(request.url.path.split("/")[-2])])

    def write(request: httpx.Request) -> httpx.Response:
        document_id = int(request.url.path.split("/")[-2])
        if document_id == 2 and rejected:
            return httpx.Response(400, json={"title": ["refused"]})
        states[document_id].update(json.loads(request.content))
        return httpx.Response(200, json=states[document_id])

    def wait(job_id: int, status: str) -> dict[str, Any]:
        for _ in range(300):
            view: dict[str, Any] = client.get(f"/api/v1/jobs/{job_id}").json()
            if view["status"] == status:
                return view
            time.sleep(0.01)
        raise AssertionError(view)

    for document_id in states:
        respx.get(f"{BASE}{document_id}/").mock(side_effect=read)
        respx.patch(f"{BASE}{document_id}/").mock(side_effect=write)
    rejected = True
    body = spec(ids=[1, 2])
    preview = create(client, body)
    down = True
    job_id = client.post(
        "/api/v1/jobs", json={"preview_id": preview["id"], **confirmation(preview, body)},
    ).json()["id"]
    paused = wait(job_id, "interrupted")
    assert paused["interrupted_by"] == "PAPERLESS_UNREACHABLE" and paused["resumable"]
    assert client.post(f"/api/v1/jobs/{job_id}/retry-preview").status_code == 409
    down = False
    assert client.post(f"/api/v1/jobs/{job_id}/resume").status_code == 200
    assert wait(job_id, "partial")["retryable"] == 1

    rejected = False
    staged = client.post(f"/api/v1/jobs/{job_id}/retry-preview")
    assert staged.status_code == 201, staged.text
    fields = ("target_fingerprint", "result_fingerprint", "version", "preview_token")
    request = {
        "preview_id": staged.json()["id"], "acknowledge": True,
        **{key: staged.json()[key] for key in fields},
    }
    # A retry is confirmed for its own Job, and by no other route.
    assert client.post("/api/v1/jobs/999/retry", json=request).status_code == 404
    retry = client.post(f"/api/v1/jobs/{job_id}/retry", json=request)
    assert retry.status_code == 201, retry.text
    done = wait(retry.json()["id"], "completed")
    assert done["retry_of_job_id"] == job_id and done["total"] == 1
    assert states[2]["title"] == "New"
    assert client.post(f"/api/v1/jobs/{job_id}/retry-preview").status_code == 409
