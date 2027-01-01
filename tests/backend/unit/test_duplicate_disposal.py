"""Removing the copies of a confirmed duplicate: one is always kept, and all can come back."""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import select

from paperwrench.auth import AuthSession
from paperwrench.db.models import Job
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobTarget
from paperwrench.db.models import JobType
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.jobs.engine import recover
from tests.backend.unit.scan_fixtures import Library
from tests.backend.unit.scan_fixtures import document
from tests.backend.unit.scan_fixtures import got
from tests.backend.unit.test_api_documents import _mock_reference_endpoints
from tests.backend.unit.test_duplicates import search

TITLE_ONLY = {"combinations": [["title"]]}


def bail(document_id: int, values: dict[int, Any] | None = None, **extra: Any) -> dict[str, Any]:
    return document(document_id, values, title="Bail", **extra)


def confirmed(client: TestClient) -> str:
    """The only group, once its owner said that these are duplicates."""
    path = search(client, TITLE_ONLY)
    group = f"{path}/{got(client, path)['items'][0]['key']}"
    assert client.get(f"/api/v1{group}/trash").status_code == 409
    client.put(f"/api/v1{group}/review", json={"decision": "duplicates"})
    return f"{group}/trash"


def request_for(plan: dict[str, Any], *ids: int, copy: bool = False) -> dict[str, Any]:
    reviewed = {
        item["document_id"]: {"document_id": item["document_id"], "revision": item["revision"]}
        for item in plan["members"]
    }
    return {
        "keep": reviewed[plan["keep"]], "copy_missing": copy,
        "trash": [
            reviewed[key] for key in (ids or reviewed) if key != plan["keep"]
        ],
    }


def extras(plan: dict[str, Any], document_id: int) -> list[tuple[str, Any, bool]]:
    [member] = [item for item in plan["members"] if item["document_id"] == document_id]
    return [(e["field_key"], e["value"]["raw"], e["copyable"]) for e in member["extras"]]


@respx.mock
def test_the_copy_to_keep_is_suggested_with_its_reason(client: TestClient) -> None:
    # A tag that only says "new" is not information.
    library = Library(bail(1, {1: "FA-1"}), bail(2, tags=[9]), bail(3, {1: ""}))
    _mock_reference_endpoints(
        tags=[{"id": 9, "name": "Inbox", "is_inbox_tag": True}],
        custom_fields=[{"id": 1, "name": "Référence", "data_type": "string"}],
    )
    path = confirmed(client)
    plan = got(client, path)
    assert (plan["keep"], plan["reason"], plan["can_delete"]) == (1, "most_complete", True)
    assert [item["information"] for item in plan["members"]] == [1, 0, 0]

    library.documents[1]["custom_fields"] = []
    plan = got(client, path)
    assert (plan["keep"], plan["reason"]) == (3, "most_recent")

    plan = got(client, path, keep=2)
    assert (plan["keep"], plan["reason"]) == (2, "chosen")
    assert library.writes == []


@respx.mock
def test_rights_and_owner_are_told_before_confirming(client: TestClient) -> None:
    library = Library(bail(1, owner=1), bail(2, owner=5), bail(3))
    path = confirmed(client)
    assert [item["shared"] for item in got(client, path)["members"]] == [False, True, False]
    library.user = {"user": {"id": 1, "is_superuser": False}, "permissions": ["view_document"]}
    assert got(client, path)["can_delete"] is False
    library.user = {"user": {"id": 1, "is_superuser": True}, "permissions": []}
    plan = got(client, path)
    assert plan["can_delete"] is True
    assert not any(item["shared"] for item in plan["members"])


@respx.mock
def test_copies_go_to_the_trash_and_come_back(
    client: TestClient, auth_record: AuthSession
) -> None:
    library = Library(bail(1), bail(2), bail(3))
    library.writable = True
    path = confirmed(client)
    response = client.post(f"/api/v1{path}", json=request_for(got(client, path)))
    assert response.status_code == 201, response.text
    job = response.json()
    assert (job["type"], job["status"], job["restorable"]) == ("trash", "completed", 2)
    assert not (job["pausable"] or job["stoppable"] or job["resumable"] or job["retryable"])
    assert library.writes == ["DELETE documents/1", "DELETE documents/2"]
    assert list(library.documents) == [3]
    targets = got(client, f"/jobs/{job['id']}/targets")["items"]
    assert [(t["document_id"], t["title"], t["status"]) for t in targets] == [
        (1, "Bail", "succeeded"), (2, "Bail", "succeeded"),
    ]
    # The ordinary rollback writes fields: it has nothing to say here.
    assert client.post(f"/api/v1/jobs/{job['id']}/rollback-preview").status_code == 409
    # The last copy cannot be named alone, nor the group emptied in two steps.
    plan = got(client, path)
    assert [item["document_id"] for item in plan["members"]] == [3]

    one = client.post(f"/api/v1/jobs/{job['id']}/restore", json={"document_ids": [2]})
    assert one.status_code == 201, one.text
    assert (one.json()["type"], one.json()["status"]) == ("restore", "completed")
    assert one.json()["rollback_of_job_id"] == job["id"]
    assert got(client, f"/jobs/{job['id']}")["restorable"] == 1
    assert sorted(library.documents) == [2, 3]

    auth_record.paperless_user_id = 2
    assert client.post(f"/api/v1/jobs/{job['id']}/restore").status_code == 404
    auth_record.paperless_user_id = 1
    assert client.post(f"/api/v1/jobs/{job['id']}/restore").json()["counts"]["succeeded"] == 1
    assert sorted(library.documents) == [1, 2, 3]
    assert client.post(f"/api/v1/jobs/{job['id']}/restore").status_code == 409
    history = got(client, "/documents/1/history")["items"]
    assert [(e["job_type"], e["restoration"]) for e in history] == [
        ("restore", "none"), ("trash", "none"),
    ]


@respx.mock
def test_what_only_the_copies_have_is_shown_then_copied_first(client: TestClient) -> None:
    library = Library(
        bail(1, {1: "FA-1", 2: "EUR12.00", 4: 0}, tags=[1, 2], correspondent=5,
             archive_serial_number=40, notes=[{"id": 1, "note": "Payé", "format": "markdown"}]),
        bail(2, {1: "FA-2", 3: "2026-02-01"}, tags=[3]),
        bail(3, {1: "", 2: "EUR10.00"}, tags=[1], notes=[]),
    )
    _mock_reference_endpoints(
        tags=[{"id": i, "name": f"T{i}"} for i in (1, 2, 3)],
        correspondents=[{"id": 5, "name": "Agence"}],
        custom_fields=[
            {"id": 1, "name": "Référence", "data_type": "string"},
            {"id": 2, "name": "Montant", "data_type": "monetary"},
            {"id": 3, "name": "Échéance", "data_type": "date"},
            {"id": 4, "name": "Quantité", "data_type": "integer"},
        ],
    )
    library.writable = True
    path = confirmed(client)
    plan = got(client, path, keep=3)
    assert extras(plan, 1) == [
        ("core:correspondent", 5, True), ("core:tags", [2], True),
        ("core:archive_serial_number", 40, False), ("custom_field:1", "FA-1", True),
        ("custom_field:2", "EUR12.00", False), ("custom_field:4", 0, True),
        ("core:notes", "Payé", True),
    ]
    # The first copy already gave its reference: the other value is only reported.
    assert extras(plan, 2) == [
        ("core:tags", [3], True), ("custom_field:1", "FA-2", False),
        ("custom_field:3", "2026-02-01", True),
    ]
    response = client.post(f"/api/v1{path}", json=request_for(plan, copy=True))
    assert response.status_code == 201, response.text
    assert library.writes == [
        "PATCH documents/3", "POST documents/3/notes", "DELETE documents/1", "DELETE documents/2",
    ]
    kept = library.documents[3]
    assert (kept["correspondent"], kept["tags"]) == (5, [1, 2, 3])
    assert {item["field"]: item["value"] for item in kept["custom_fields"]} == {
        1: "FA-1", 2: "EUR10.00", 3: "2026-02-01", 4: 0,
    }
    assert kept["notes"] == [{"note": "Payé", "format": "markdown"}]
    edits = got(client, "/jobs", scope="edits")["items"]
    assert [(item["type"], item["source_kind"]) for item in edits] == [
        ("edit", "notes"), ("edit", "duplicates"),
    ]


@respx.mock
def test_a_failed_copy_removes_nothing(client: TestClient) -> None:
    library = Library(bail(1, {1: "FA-1"}, notes=[{"note": "A"}, {"note": "B"}]), bail(2))
    library.writable = True
    path = confirmed(client)
    for refused, status, code in [
        ("PATCH documents/2", 500, "EDIT_UNCERTAIN"),
        ("POST documents/2/notes", 403, "PAPERLESS_FORBIDDEN"),
    ]:
        library.refusals = {refused: httpx.Response(status, json={})}
        plan = got(client, path, keep=2)
        response = client.post(f"/api/v1{path}", json=request_for(plan, copy=True))
        assert response.json()["error"]["code"] == code, response.text
        assert not any(item.startswith("DELETE") for item in library.writes)
    # Paperless reports a note it could not save with a 200.
    library.refusals = {"POST documents/2/notes": httpx.Response(200, json={"error": "no"})}
    plan = got(client, path, keep=2)
    response = client.post(f"/api/v1{path}", json=request_for(plan, copy=True))
    assert response.json()["error"]["code"] == "EDIT_UNCERTAIN"
    assert sorted(library.documents) == [1, 2]
    with session_scope() as session:
        assert session.scalar(select(Job.id).where(Job.type == JobType.TRASH)) is None


@respx.mock
def test_any_change_or_bad_request_removes_nothing(client: TestClient) -> None:
    library = Library(bail(1), bail(2), bail(3), document(4, title="Autre"))
    library.writable = True
    path = confirmed(client)
    plan = got(client, path)
    body = request_for(plan)
    stranger = {"document_id": 4, "revision": "0" * 64}
    for bad in [
        {**body, "trash": []}, {**body, "trash": [body["keep"]]},
        {**body, "trash": [body["trash"][0]] * 2}, {**body, "trash": [stranger]},
        {**body, "keep": stranger},
    ]:
        assert client.post(f"/api/v1{path}", json=bad).status_code == 422
    for changed in (1, 3):
        library.documents[changed]["correspondent"] = 8
        response = client.post(f"/api/v1{path}", json=body)
        assert response.json()["error"]["code"] == "DUPLICATE_CHANGED"
        library.documents[changed].pop("correspondent")
    library.hidden = {3}
    response = client.post(f"/api/v1{path}", json=body)
    assert response.json()["error"]["code"] == "DUPLICATE_KEEP_GONE"
    assert library.writes == []


@respx.mock
def test_the_first_problem_leaves_the_other_copies_alone(client: TestClient) -> None:
    library = Library(bail(1), bail(2), bail(3), bail(4))
    library.writable = True
    path = confirmed(client)
    body = request_for(got(client, path))

    library.refusals = {"DELETE documents/2": httpx.Response(403, json={})}
    job = client.post(f"/api/v1{path}", json=body).json()
    assert (job["status"], job["restorable"]) == ("cancelled", 1)
    assert {k: v for k, v in job["counts"].items() if v} == {
        "succeeded": 1, "permission": 1, "cancelled": 1,
    }
    assert sorted(library.documents) == [2, 3, 4]

    # The answer was lost: it may be gone, so putting it back stays possible.
    library.refusals = {"DELETE documents/2": httpx.ReadTimeout("lost")}
    job = client.post(f"/api/v1{path}", json=request_for(got(client, path))).json()
    assert {k: v for k, v in job["counts"].items() if v} == {"ambiguous": 1, "cancelled": 1}
    assert (library.writes.count("DELETE documents/2"), job["restorable"]) == (2, 1)
    client.post(f"/api/v1/jobs/{job['id']}/restore")
    assert sorted(library.documents) == [2, 3, 4]


@respx.mock
def test_the_document_kept_is_read_again_before_each_removal(client: TestClient) -> None:
    library = Library(bail(1), bail(2), bail(3))
    library.writable = True
    path = confirmed(client)
    body = request_for(got(client, path))
    written = library._written

    def and_someone_removes_the_kept_one(request: httpx.Request, path: str) -> httpx.Response:
        library.hidden = {3}
        return written(request, path)

    library._written = and_someone_removes_the_kept_one  # type: ignore[method-assign]
    job = client.post(f"/api/v1{path}", json=body).json()
    assert library.writes == ["DELETE documents/1"]
    targets = got(client, f"/jobs/{job['id']}/targets")["items"]
    assert [(t["status"], t["error"]) for t in targets] == [
        ("succeeded", None), ("failed", "DUPLICATE_KEEP_GONE"),
    ]


@respx.mock
async def test_two_opposite_requests_keep_one_copy(client: TestClient) -> None:
    library = Library(bail(1), bail(2))
    library.writable = True
    path = confirmed(client)
    bodies = [request_for(got(client, path, keep=keep)) for keep in (1, 2)]
    answers = await asyncio.gather(*(
        asyncio.to_thread(client.post, f"/api/v1{path}", json=body) for body in bodies
    ))
    assert sorted(answer.status_code for answer in answers) == [201, 409]
    assert len(library.documents) == 1


@respx.mock
def test_restoration_when_paperless_has_moved_on(client: TestClient) -> None:
    library = Library(bail(1), bail(2), bail(3))
    library.writable = True
    path = confirmed(client)
    job = client.post(f"/api/v1{path}", json=request_for(got(client, path))).json()
    # One was put back in Paperless, the trash of the other was emptied.
    library.documents[1] = library.trash.pop(1)
    library.trash.clear()
    back = client.post(f"/api/v1/jobs/{job['id']}/restore").json()
    targets = got(client, f"/jobs/{back['id']}/targets")["items"]
    assert [(t["status"], t["error"]) for t in targets] == [
        ("unchanged", None), ("failed", "TRASH_EMPTIED"),
    ]
    assert got(client, f"/jobs/{job['id']}")["restorable"] == 1


@respx.mock
@pytest.mark.parametrize(("state", "outcome"), [
    (TargetStatus.READING, TargetStatus.CANCELLED),
    (TargetStatus.WRITING, TargetStatus.AMBIGUOUS),
])
def test_a_restart_never_sends_a_removal_later(
    client: TestClient, state: TargetStatus, outcome: TargetStatus
) -> None:
    library = Library(bail(1), bail(2), bail(3))
    library.writable = True
    path = confirmed(client)
    job_id = client.post(f"/api/v1{path}", json=request_for(got(client, path))).json()["id"]
    sent = list(library.writes)
    with session_scope() as session:
        job = session.get(Job, job_id)
        assert job is not None
        job.status, job.finished_at = JobStatus.RUNNING, None
        session.get_one(JobTarget, (job_id, 1)).status = state
        session.get_one(JobTarget, (job_id, 2)).status = TargetStatus.PENDING
    recover()
    with session_scope() as session:
        assert session.get_one(JobTarget, (job_id, 1)).status == outcome
        assert session.get_one(JobTarget, (job_id, 2)).status == TargetStatus.CANCELLED
    assert client.post(f"/api/v1/jobs/{job_id}/resume").status_code == 409
    assert library.writes == sent
