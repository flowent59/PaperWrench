"""Documents are read by batches, without their text unless something reads it."""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

from paperwrench.config import Settings
from paperwrench.db.models import Preview
from paperwrench.db.session import session_scope
from paperwrench.errors import PaperlessForbiddenError
from paperwrench.errors import PaperWrenchError
from paperwrench.jobs import engine as engine_module
from paperwrench.jobs.store import create_job
from paperwrench.jobs.store import job_view
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessNotFoundError
from paperwrench.paperless.models import Document
from paperwrench.previews import service
from paperwrench.transformations import Transformation
from tests.backend.unit.test_jobs import Harness
from tests.backend.unit.test_jobs import harness  # noqa: F401
from tests.backend.unit.test_previews import BASE
from tests.backend.unit.test_previews import create
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_previews import mock_docs
from tests.backend.unit.test_previews import spec
from tests.backend.unit.test_transformations import core

EXTRACT = {
    "operation": "extract", "field": core("title"), "source": "content", "overwrite": True,
    "pattern": {"pattern": r"N° (\d+)", "conversion": {"kind": "text"}},
}


def list_calls() -> list[httpx.Request]:
    return [c.request for c in respx.calls if c.request.url.path == "/api/documents/"]


@respx.mock
async def test_only_what_a_list_leaves_out_is_read_alone(settings: Settings) -> None:
    documents = {i: doc(i) for i in range(1, 251)}
    lists = respx.get(BASE).mock(side_effect=lambda request: httpx.Response(200, json={
        "count": 1, "next": None, "results": [
            documents[i] for i in map(int, request.url.params["id__in"].split(","))
            if i not in (7, 8)
        ],
    }))
    missing = respx.get(f"{BASE}7/").respond(404)
    refused = respx.get(f"{BASE}8/").respond(403)
    async with PaperlessClient(settings) as client:
        found = await client.read_documents(list(documents), text=False)
    assert list(found) == list(documents)
    assert isinstance(found[7], PaperlessNotFoundError)
    assert isinstance(found[8], PaperlessForbiddenError)
    assert sum(isinstance(item, Document) for item in found.values()) == 248
    assert lists.call_count == 3 and missing.call_count == refused.call_count == 1


@respx.mock
async def test_one_unreadable_document_does_not_hide_its_batch(settings: Settings) -> None:
    respx.get(BASE).respond(200, json={"count": 2, "next": None, "results": [doc(1), {"id": "?"}]})
    respx.get(f"{BASE}1/").respond(200, json=doc(1))
    respx.get(f"{BASE}2/").respond(200, json={"id": "?"})
    async with PaperlessClient(settings) as client:
        found = await client.read_documents([1, 2], text=False)
    assert isinstance(found[1], Document) and isinstance(found[2], ValidationError)


@respx.mock
def test_text_is_requested_only_by_an_operation_that_reads_it(client: TestClient) -> None:
    mock_docs(doc(1, content="N° 12"), doc(2, content="N° 13"))
    respx.get(BASE).mock(side_effect=lambda _: httpx.Response(
        200, json={"count": 1, "next": None, "results": [doc(1, content="N° 12")]}
    ))
    dataset: dict[str, Any] = {}
    assert client.post("/api/v1/documents/query", json={}).status_code == 200
    assert client.post("/api/v1/documents/by-ids", json={"document_ids": [1, 2]}).status_code == 200
    assert client.get("/api/v1/analytics/dashboard?range=30d").status_code == 200
    create(client, spec(ids=[1, 2]))
    create(client, spec(query=dataset))
    assert len(list_calls()) >= 5
    assert all(
        "content" not in request.url.params["fields"].split(",") for request in list_calls()
    )
    respx.calls.clear()
    assert create(client, spec(EXTRACT, ids=[1, 2]))["changed"] == 2
    create(client, spec(EXTRACT, query=dataset))
    assert len(list_calls()) == 2
    assert all("content" in request.url.params["fields"].split(",") for request in list_calls())


async def test_a_job_shares_definitions_between_nearby_documents(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    def reads() -> int:
        return sum(r.url.path == "/api/custom_fields/" for r in harness.requests)

    harness.documents.update({i: doc(i) for i in range(3, 7)})
    first = create_job(await harness.confirmation(spec(ids=[1, 2, 3])))
    second = create_job(await harness.confirmation(spec(ids=[4, 5, 6])))
    harness.requests.clear()
    await harness.run()
    assert reads() == 2  # Once per job, never the copy its preview cached.
    assert job_view(first).status == job_view(second).status == "completed"

    again = {"operation": "set", "field": core("title"), "value": "Again"}
    third = create_job(await harness.confirmation(spec(again, ids=[1, 2, 3])))
    monkeypatch.setattr(engine_module, "DEFINITIONS_SECONDS", 0)
    harness.requests.clear()
    await harness.run()
    assert reads() == 3 and job_view(third).status == "completed"


async def test_builds_queue_per_owner_only(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    body = Transformation.model_validate(spec())
    release, reached = asyncio.Event(), asyncio.Event()
    original = harness.client.read_documents
    blocked = True

    async def slow(*args: Any, **kwargs: Any) -> Any:
        nonlocal blocked
        if blocked:
            blocked = False
            reached.set()
            await release.wait()
        return await original(*args, **kwargs)

    monkeypatch.setattr(harness.client, "read_documents", slow)
    monkeypatch.setattr(service, "QUEUE_SECONDS", 0.01)

    def build(owner_id: int, *, scheduled: bool = False) -> Any:
        return harness.previews.create(
            body, harness.client, harness.registry, owner_id=owner_id, scheduled=scheduled
        )

    async with asyncio.timeout(10):
        first = asyncio.create_task(build(1))
        await reached.wait()
        assert (await build(2)).changed == 1
        with pytest.raises(PaperWrenchError, match="already building"):
            await build(1)
        waiting = asyncio.create_task(build(1, scheduled=True))
        await asyncio.sleep(0.05)
        assert not waiting.done()
        release.set()
        await first
        assert (await waiting).changed == 1
    assert not harness.previews._owners


async def test_only_unconfirmed_previews_count_and_never_for_a_schedule(
    harness: Harness,  # noqa: F811
) -> None:
    body = Transformation.model_validate(spec())

    async def build(*, scheduled: bool = False) -> str:
        preview = await harness.previews.create(
            body, harness.client, harness.registry, owner_id=1, scheduled=scheduled
        )
        return preview.id

    for _ in range(4):
        await build()
    with pytest.raises(PaperWrenchError, match="Four previews"):
        await build()
    await build(scheduled=True)
    with session_scope() as session:
        for preview in session.scalars(select(Preview).limit(2)):
            preview.confirmed = True
    await build()
