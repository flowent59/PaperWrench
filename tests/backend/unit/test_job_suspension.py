"""An outage pauses a job, a busy database only delays it, and failures can be retried."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from paperwrench import main
from paperwrench.db.base import utcnow
from paperwrench.db.lock import STALE_AFTER
from paperwrench.db.models import Job
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobTarget
from paperwrench.db.models import RuntimeLock
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.errors import PaperlessUnauthorizedError
from paperwrench.errors import PaperlessUnreachableError
from paperwrench.errors import PaperWrenchError
from paperwrench.jobs import engine as engine_module
from paperwrench.jobs import store
from paperwrench.jobs.engine import OwnershipStale
from paperwrench.jobs.model import CreateRollback
from paperwrench.jobs.retry import RetryRows
from paperwrench.jobs.retry import create_retry
from paperwrench.jobs.store import create_job
from paperwrench.jobs.store import job_view
from paperwrench.paperless.errors import PaperlessApiError
from paperwrench.previews.model import CreatedPreview
from tests.backend.unit.test_jobs import Harness
from tests.backend.unit.test_jobs import harness  # noqa: F401
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_previews import spec


def patches(harness: Harness) -> list[str]:  # noqa: F811
    return [r.url.path for r in harness.requests if r.method == "PATCH"]


def fail_when(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
    condition: Callable[[str, str], bool], error: Exception,
) -> None:
    original = harness.client._request

    async def request(method: str, path: str, **kwargs: Any) -> httpx.Response:
        if condition(method, path):
            raise error
        return await original(method, path, **kwargs)

    monkeypatch.setattr(harness.client, "_request", request)


@pytest.mark.parametrize(("error", "cause"), [
    (PaperlessUnreachableError("down"), "PAPERLESS_UNREACHABLE"),
    (PaperlessApiError("proxy", upstream_status=502), "PAPERLESS_UNREACHABLE"),
    (PaperlessUnauthorizedError("revoked", details={"upstream_status": 401}),
     "PAPERLESS_UNAUTHORIZED"),
])
async def test_an_outage_keeps_unsent_documents_waiting(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
    error: Exception, cause: str,
) -> None:
    harness.documents[3] = doc(3)
    job_id = create_job(await harness.confirmation(spec(ids=[1, 2, 3])))
    with monkeypatch.context() as outage:
        fail_when(harness, outage, lambda _, path: path.endswith("/documents/2/"), error)
        await harness.run()
    view = job_view(job_id)
    assert view.status == JobStatus.INTERRUPTED and view.resumable
    assert view.interrupted_by == cause
    assert view.counts["succeeded"] == 1 and view.counts["pending"] == 2
    harness.worker.resume(job_id)
    assert job_view(job_id).interrupted_by is None
    await harness.run()
    assert job_view(job_id).status == JobStatus.COMPLETED
    assert patches(harness) == [f"/api/documents/{i}/" for i in (1, 2, 3)]


async def test_a_lost_answer_is_uncertain_and_interrupts_the_rest(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    job_id = create_job(await harness.confirmation(spec(ids=[1, 2])))
    with monkeypatch.context() as outage:
        fail_when(harness, outage, lambda method, _: method == "PATCH",
                  PaperlessUnreachableError("timeout"))
        await harness.run()
    view = job_view(job_id)
    assert view.status == JobStatus.INTERRUPTED
    assert view.counts["ambiguous"] == 1 and view.counts["pending"] == 1
    harness.worker.resume(job_id)
    await harness.run()
    assert patches(harness) == ["/api/documents/2/"]
    final = job_view(job_id)
    assert final.status == JobStatus.PARTIAL and final.interrupted_by is None


async def test_a_closed_session_interrupts_instead_of_failing(
    harness: Harness,  # noqa: F811
) -> None:
    job_id = create_job(await harness.confirmation(spec(ids=[1, 2])))
    await harness.client.invalidate_credentials()
    await harness.run()
    view = job_view(job_id)
    assert view.interrupted_by == "AUTH_REQUIRED"
    assert view.counts["pending"] == 2 and patches(harness) == []


async def test_a_requested_pause_wins_over_an_outage(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    job_id = create_job(await harness.confirmation(spec(ids=[1, 2])))
    target = harness.worker._claim()
    assert target is not None
    store.pause(job_id)
    fail_when(harness, monkeypatch, lambda *_: True, PaperlessUnreachableError("down"))
    await harness.worker.execute(*target)
    view = job_view(job_id)
    assert view.status == JobStatus.PAUSED and view.interrupted_by is None


def locked() -> OperationalError:
    return OperationalError("BEGIN IMMEDIATE", {}, Exception("database is locked"))


async def drain(harness: Harness, job_id: int) -> None:  # noqa: F811
    harness.worker.start()
    async with asyncio.timeout(10):
        while not JobStatus(job_view(job_id).status).is_terminal:  # noqa: ASYNC110
            await asyncio.sleep(0.01)


@pytest.mark.parametrize("step", ["_claim", "_before", "_store"])
async def test_a_busy_database_delays_the_job_without_losing_evidence(
    harness: Harness, monkeypatch: pytest.MonkeyPatch, step: str,  # noqa: F811
) -> None:
    monkeypatch.setattr(engine_module, "RETRY_SECONDS", 0.01)
    job_id = create_job(await harness.confirmation(spec(ids=[1, 2])))
    original = getattr(harness.worker, step)
    failures = 3

    def flaky(*args: Any, **kwargs: Any) -> Any:
        nonlocal failures
        if failures:
            failures -= 1
            raise locked()
        return original(*args, **kwargs)

    monkeypatch.setattr(harness.worker, step, flaky)
    await drain(harness, job_id)
    assert failures == 0
    assert job_view(job_id).status == JobStatus.COMPLETED
    assert sorted(patches(harness)) == ["/api/documents/1/", "/api/documents/2/"]
    assert harness.worker.state == "ok"


async def test_an_orphaned_send_becomes_uncertain_and_is_not_repeated(
    harness: Harness,  # noqa: F811
) -> None:
    job_id = create_job(await harness.confirmation(spec(ids=[1, 2])))
    assert harness.worker._claim() == (job_id, 1)
    with session_scope() as session:
        target = session.get(JobTarget, (job_id, 1))
        assert target is not None
        target.status = TargetStatus.WRITING
    harness.worker._faulted = True
    assert harness.worker.state == "recovering"
    await drain(harness, job_id)
    assert patches(harness) == ["/api/documents/2/"]
    assert job_view(job_id).counts["ambiguous"] == 1


async def test_a_late_heartbeat_refuses_work_until_the_next_one(
    harness: Harness,  # noqa: F811
) -> None:
    def beat(age: Any) -> None:
        with session_scope() as session:
            lock = session.get(RuntimeLock, 1)
            assert lock is not None
            lock.heartbeat_at = utcnow() - age

    beat(STALE_AFTER * 2)
    with pytest.raises(OwnershipStale):
        harness.worker._claim()
    with pytest.raises(PaperWrenchError):
        harness.worker.check_available()
    beat(STALE_AFTER / 60)
    harness.worker.check_available()
    assert harness.worker.state == "ok"


async def test_heartbeat_survives_errors_and_stops_only_for_a_lost_lock(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    answers: Iterator[OperationalError | bool] = iter([locked(), True, False])

    def refresh(*_: Any) -> bool:
        answer = next(answers)
        if isinstance(answer, Exception):
            raise answer
        return answer

    class Sessions:
        async def cleanup_expired(self) -> None:
            raise RuntimeError("one failing step")

    monkeypatch.setattr(main, "refresh_lock", refresh)
    monkeypatch.setattr(main, "HEARTBEAT_INTERVAL_SECONDS", 0)
    monkeypatch.setattr(main, "HEARTBEAT_RETRY_SECONDS", 0)
    async with asyncio.timeout(5):
        await main._heartbeat_loop("m8-test", harness.worker, Sessions())  # type: ignore[arg-type]
    assert next(answers, None) is None
    assert harness.worker.state == "stopped"


async def retry_of(harness: Harness, job_id: int) -> CreatedPreview:  # noqa: F811
    with session_scope() as session:
        job = session.get(Job, job_id)
        assert job is not None
        job.owner_id = 1
    return await harness.previews.create(
        None, harness.client, harness.registry, owner_id=1,
        source=RetryRows(job_id, 1, harness.client, harness.registry),
    )


def confirmed(preview: CreatedPreview) -> CreateRollback:
    return CreateRollback(
        preview_id=preview.id, preview_token=preview.preview_token,
        target_fingerprint=preview.target_fingerprint,
        result_fingerprint=preview.result_fingerprint, version=1, acknowledge=True,
        acknowledge_external_race=True,
    )


async def test_retry_takes_failures_and_conflicts_only(
    harness: Harness,  # noqa: F811
) -> None:
    harness.documents.update({i: doc(i) for i in range(3, 6)})
    job_id = create_job(await harness.confirmation(spec(ids=[1, 2, 3, 4, 5])))
    outcomes = {1: TargetStatus.SUCCEEDED, 2: TargetStatus.CONFLICT, 3: TargetStatus.FAILED,
                4: TargetStatus.AMBIGUOUS, 5: TargetStatus.FAILED}
    with session_scope() as session:
        for target in session.scalars(select(JobTarget).where(JobTarget.job_id == job_id)):
            target.status = outcomes[target.document_id]
        session.flush()
        store.settle(session, job_id)
    assert job_view(job_id).retryable == 3
    # Document 5 can no longer be changed: it is recorded, and blocks nobody.
    harness.documents[5]["user_can_change"] = False
    preview, competing = await retry_of(harness, job_id), await retry_of(harness, job_id)
    assert (preview.evaluated, preview.changed, preview.errors) == (3, 2, 1)
    retry_id = create_retry(job_id, confirmed(preview), 1)
    with pytest.raises(PaperWrenchError):
        create_retry(job_id, confirmed(competing), 1)
    harness.worker.bind(retry_id, 1, harness.client, harness.registry)
    await harness.run()
    assert patches(harness) == ["/api/documents/2/", "/api/documents/3/"]
    view = job_view(retry_id)
    assert view.retry_of_job_id == job_id and view.status == JobStatus.PARTIAL
    assert view.counts["succeeded"] == 2 and view.counts["permission"] == 1
    original = job_view(job_id)
    assert original.retry_job_id == retry_id and original.retryable == 0
    with pytest.raises(PaperWrenchError):
        RetryRows(job_id, 1, harness.client, harness.registry)
    with pytest.raises(PaperWrenchError) as foreign:
        RetryRows(job_id, 2, harness.client, harness.registry)
    assert foreign.value.status_code == 404
