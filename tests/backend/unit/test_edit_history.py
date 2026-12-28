"""Inspector edits leave durable, restorable evidence, even when they go wrong."""

from __future__ import annotations

from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import func
from sqlalchemy import select

from paperwrench.db.models import Job
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobType
from paperwrench.db.session import session_scope
from paperwrench.errors import PaperlessUnreachableError
from paperwrench.errors import PaperWrenchError
from paperwrench.inspector import EditRequest
from paperwrench.inspector import catalog_revision
from paperwrench.jobs import store
from paperwrench.jobs.edits import document_history
from paperwrench.jobs.edits import edit_document
from paperwrench.jobs.engine import recover
from paperwrench.jobs.model import CreateRollback
from paperwrench.jobs.rollback import create_rollback
from paperwrench.jobs.store import create_job
from paperwrench.jobs.store import job_page
from paperwrench.jobs.store import job_view
from paperwrench.paperless.mutations import revision
from tests.backend.unit.test_inspector import BASE
from tests.backend.unit.test_inspector import PATH
from tests.backend.unit.test_inspector import request_for
from tests.backend.unit.test_inspector import setup_document
from tests.backend.unit.test_jobs import Harness
from tests.backend.unit.test_jobs import ProcessCrash
from tests.backend.unit.test_jobs import harness  # noqa: F401 - shared fixture

OWNER = 7


async def edit(harness: Harness, **changes: Any) -> int:  # noqa: F811
    current = await harness.client.get_document(1)
    request = EditRequest.model_validate({
        "expected_revision": revision(current),
        "catalog_revision": catalog_revision(await harness.registry.all_custom_fields()),
        "acknowledge_external_race": True,
        **changes,
    })
    result = await edit_document(
        1, request, harness.client, harness.registry, harness.worker, OWNER
    )
    return result.job_id


async def restore(harness: Harness, job_id: int) -> int:  # noqa: F811
    preview = await harness.previews.create(
        None, harness.client, harness.registry, rollback_of_job_id=job_id, owner_id=OWNER
    )
    rollback_id = create_rollback(job_id, CreateRollback(
        preview_id=preview.id, preview_token=preview.preview_token,
        target_fingerprint=preview.target_fingerprint,
        result_fingerprint=preview.result_fingerprint, version=1, acknowledge=True,
        acknowledge_external_race=True,
    ), OWNER)
    harness.worker.bind(rollback_id, OWNER, harness.client, harness.registry)
    await harness.run()
    return rollback_id


async def test_edit_is_recorded_and_restored_once(harness: Harness) -> None:  # noqa: F811
    harness.documents[1]["custom_fields"] = [
        {"field": 1, "value": "Juillet"}, {"field": 99, "value": "neighbour"},
    ]
    job_id = await edit(
        harness, core={"title": "Edited"},
        custom_changes=[{"field_id": 1, "kind": "absent"}],
    )
    view = job_view(job_id, OWNER)
    assert (view.type, view.status, view.total) == (JobType.EDIT, JobStatus.COMPLETED, 1)
    assert not (view.pausable or view.stoppable or view.resumable)
    history = document_history(1, 1, 25, OWNER)
    assert [entry.field_key for entry in history.items] == ["custom_field:1", "core:title"]
    title = history.items[1]
    assert (title.before["raw"], title.written["raw"]) == ("Ancien", "Edited")
    assert title.restoration == "available" and title.status == "succeeded"
    assert harness.documents[1]["custom_fields"] == [{"field": 99, "value": "neighbour"}]

    # A process that restarts reads the same story.
    recover()
    assert document_history(1, 1, 25, OWNER) == history
    assert document_history(1, 1, 25, OWNER + 1).total == 0

    await restore(harness, job_id)
    assert harness.documents[1]["title"] == "Ancien"
    assert {f["field"]: f["value"] for f in harness.documents[1]["custom_fields"]} == {
        1: "Juillet", 99: "neighbour",
    }
    states = [(e.job_type, e.restoration) for e in document_history(1, 1, 25, OWNER).items]
    assert states == [(JobType.ROLLBACK, "none")] * 2 + [(JobType.EDIT, "restored")] * 2
    with pytest.raises(PaperWrenchError):
        await restore(harness, job_id)


async def test_external_change_refuses_the_restoration(harness: Harness) -> None:  # noqa: F811
    job_id = await edit(harness, core={"title": "Edited"})
    harness.documents[1]["title"] = "Changed elsewhere"
    with pytest.raises(PaperWrenchError):
        await restore(harness, job_id)
    assert harness.documents[1]["title"] == "Changed elsewhere"


async def test_unchanged_edit_sends_nothing(harness: Harness) -> None:  # noqa: F811
    job_id = await edit(harness, core={"title": "Ancien"})
    assert job_view(job_id).counts["unchanged"] == 1
    assert not any(request.method == "PATCH" for request in harness.requests)
    assert document_history(1, 1, 25, OWNER).total == 0


async def test_refused_edit_leaves_no_job(harness: Harness) -> None:  # noqa: F811
    with pytest.raises(PaperWrenchError):
        await edit(harness, expected_revision="0" * 64, core={"title": "Edited"})
    with session_scope() as session:
        assert session.scalar(select(func.count()).select_from(Job)) == 0


async def test_timeout_is_reported_as_uncertain_and_not_restorable(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    original = harness.client._request

    async def timeout(method: str, path: str, **kwargs: Any) -> httpx.Response:
        response = await original(method, path, **kwargs)
        if method == "PATCH":
            raise PaperlessUnreachableError("timeout")
        return response

    monkeypatch.setattr(harness.client, "_request", timeout)
    with pytest.raises(PaperWrenchError) as uncertain:
        await edit(harness, core={"title": "Edited"})
    assert uncertain.value.code == "EDIT_UNCERTAIN" and uncertain.value.status_code == 502
    assert uncertain.value.params is not None
    entry = document_history(1, 1, 25, OWNER).items[0]
    assert entry.job_id == uncertain.value.params["job_id"]
    assert (entry.status, entry.written, entry.restoration) == ("ambiguous", None, "none")
    assert sum(request.method == "PATCH" for request in harness.requests) == 1


@pytest.mark.parametrize("phase,expected", [
    ("before_send", (JobStatus.CANCELLED, "cancelled")),
    ("after_send", (JobStatus.PARTIAL, "ambiguous")),
    ("before_commit", (JobStatus.PARTIAL, "ambiguous")),
])
async def test_crash_boundaries(
    harness: Harness, monkeypatch: pytest.MonkeyPatch, phase: str,  # noqa: F811
    expected: tuple[JobStatus, str],
) -> None:
    def crash(*args: Any, **kwargs: Any) -> Any:
        raise ProcessCrash

    original = harness.client._request

    async def request(method: str, path: str, **kwargs: Any) -> httpx.Response:
        response = await original(method, path, **kwargs)
        if method == "PATCH":
            raise ProcessCrash
        return response

    if phase == "before_send":
        monkeypatch.setattr(harness.worker, "_before", crash)
    elif phase == "after_send":
        monkeypatch.setattr(harness.client, "_request", request)
    else:
        monkeypatch.setattr(harness.worker, "_finish", crash)
    with pytest.raises(ProcessCrash):
        await edit(harness, core={"title": "Edited"})
    recover()
    job = job_page(1, 25, OWNER).items[0]
    assert job.status == expected[0] and job.counts[expected[1]] == 1
    assert not job.resumable
    assert harness.worker._claim() is None


async def test_edits_do_not_flood_the_job_list(harness: Harness) -> None:  # noqa: F811
    edited = await edit(harness, core={"title": "Edited"})
    restored = await restore(harness, edited)
    bulk = create_job(await harness.confirmation(), None)
    with session_scope() as session:
        job = session.get(Job, bulk)
        assert job is not None
        job.owner_id = OWNER

    def listed(scope: store.JobScope) -> list[int]:
        return [job.id for job in job_page(1, 25, OWNER, scope).items]

    assert listed("bulk") == [bulk]
    assert listed("edits") == [restored, edited]
    assert listed("all") == [bulk, restored, edited]


@respx.mock
def test_history_requires_current_access_to_the_document(client: TestClient) -> None:
    setup_document()
    detail = client.get(PATH).json()
    response = client.patch(PATH, json=request_for(detail))
    assert response.status_code == 200, response.text
    job_id = response.json()["job_id"]
    history = client.get(f"{PATH}/history")
    assert history.headers["cache-control"] == "no-store"
    assert history.json()["items"][0]["job_id"] == job_id
    assert history.json()["items"][0]["written"]["raw"] == "normalized"
    assert client.get("/api/v1/jobs?scope=bulk").json()["total"] == 0
    assert client.post(f"/api/v1/jobs/{job_id}/pause").status_code == 409
    assert client.post(f"/api/v1/jobs/{job_id}/stop").json()["error"]["code"] == (
        "JOB_NOT_CONTROLLABLE"
    )
    respx.get(BASE).mock(return_value=httpx.Response(404))
    assert client.get(f"{PATH}/history").status_code == 404
