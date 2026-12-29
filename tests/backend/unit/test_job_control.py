"""Pause, resume and stop: what was sent is finished, nothing else leaves."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

import httpx
import pytest

from paperwrench.db.base import utcnow
from paperwrench.db.models import Job
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobTarget
from paperwrench.db.models import RuleSchedule
from paperwrench.db.models import RuntimeLock
from paperwrench.db.models import ScheduleRun
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.errors import PaperlessUnreachableError
from paperwrench.errors import PaperWrenchError
from paperwrench.jobs import store
from paperwrench.jobs.engine import OwnershipLost
from paperwrench.jobs.engine import recover
from paperwrench.jobs.model import CreateRollback
from paperwrench.jobs.rollback import create_rollback
from paperwrench.jobs.store import create_job
from paperwrench.jobs.store import job_view
from paperwrench.jobs.store import operation_page
from paperwrench.schedules.engine import ScheduleEngine
from tests.backend.unit.test_jobs import Harness
from tests.backend.unit.test_jobs import harness  # noqa: F401 - shared fixture
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_previews import spec


def patched(harness: Harness) -> list[int]:  # noqa: F811
    return [
        int(request.url.path.rstrip("/").split("/")[-1])
        for request in harness.requests
        if request.method == "PATCH"
    ]


async def job_of(harness: Harness, count: int) -> int:  # noqa: F811
    harness.documents.update({i: doc(i) for i in range(1, count + 1)})
    return create_job(await harness.confirmation(spec(ids=list(range(1, count + 1)))))


class Gate:
    """Hold every PATCH after it reached Paperless, until released."""

    def __init__(self, harness: Harness, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
        self.sent = asyncio.Event()
        self.release = asyncio.Event()
        original = harness.client._request

        async def request(method: str, path: str, **kwargs: Any) -> httpx.Response:
            response = await original(method, path, **kwargs)
            if method == "PATCH":
                self.sent.set()
                await self.release.wait()
            return response

        monkeypatch.setattr(harness.client, "_request", request)


async def test_pause_before_any_send_then_resume(harness: Harness) -> None:  # noqa: F811
    job_id = await job_of(harness, 3)
    store.pause(job_id)
    view = job_view(job_id)
    assert view.status == JobStatus.PAUSED and view.resumable and view.stoppable
    assert not view.pausable
    assert harness.worker._claim() is None
    harness.worker.resume(job_id)
    await harness.run()
    assert job_view(job_id).status == JobStatus.COMPLETED
    assert patched(harness) == [1, 2, 3]


async def test_pause_lets_the_sent_request_finish_and_be_verified(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 3)
    gate = Gate(harness, monkeypatch)
    running = asyncio.create_task(harness.run())
    await gate.sent.wait()
    store.pause(job_id)
    store.pause(job_id)
    view = job_view(job_id)
    assert view.status == JobStatus.PAUSING and view.counts["writing"] == 1
    gate.release.set()
    await running
    view = job_view(job_id)
    assert view.status == JobStatus.PAUSED and view.processed == 1
    assert view.counts["succeeded"] == 1 and view.counts["pending"] == 2
    assert operation_page(job_id, 1, 25, 1).items[0].rollback_candidate
    harness.worker.resume(job_id)
    harness.worker.resume(job_id)
    await harness.run()
    assert patched(harness) == [1, 2, 3]


@pytest.mark.parametrize("command", ["pause", "stop"])
async def test_a_target_being_read_is_not_sent_after_the_command(
    harness: Harness, monkeypatch: pytest.MonkeyPatch, command: str,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 2)
    original = harness.client.get_document

    async def read(document_id: int) -> Any:
        result = await original(document_id)
        getattr(store, command)(job_id)
        return result

    monkeypatch.setattr(harness.client, "get_document", read)
    await harness.run()
    assert patched(harness) == []
    view = job_view(job_id)
    if command == "pause":
        assert view.status == JobStatus.PAUSED and view.counts["pending"] == 2
    else:
        assert view.status == JobStatus.CANCELLED and view.counts["cancelled"] == 2


async def test_pause_with_several_workers(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 12)
    gate = Gate(harness, monkeypatch)
    harness.worker.start()
    await gate.sent.wait()
    await asyncio.sleep(0.05)
    store.pause(job_id)
    in_flight = job_view(job_id).counts["writing"]
    assert in_flight > 1
    gate.release.set()
    for _ in range(200):
        if job_view(job_id).status == JobStatus.PAUSED:
            break
        await asyncio.sleep(0.01)
    assert job_view(job_id).counts["succeeded"] == in_flight == len(patched(harness))
    harness.worker.resume(job_id)
    for _ in range(200):
        if job_view(job_id).status == JobStatus.COMPLETED:
            break
        await asyncio.sleep(0.01)
    assert sorted(patched(harness)) == list(range(1, 13))


async def test_resume_while_the_pause_is_still_settling(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 2)
    gate = Gate(harness, monkeypatch)
    running = asyncio.create_task(harness.run())
    await gate.sent.wait()
    store.pause(job_id)
    harness.worker.resume(job_id)
    gate.release.set()
    await running
    assert job_view(job_id).status == JobStatus.COMPLETED
    assert patched(harness) == [1, 2]


async def test_simultaneous_commands_leave_one_consistent_state(
    harness: Harness,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 2)
    await asyncio.gather(
        *(asyncio.to_thread(store.pause, job_id) for _ in range(4)),
        *(asyncio.to_thread(harness.worker.resume, job_id) for _ in range(4)),
        return_exceptions=True,
    )
    store.pause(job_id)
    await asyncio.gather(*(asyncio.to_thread(store.stop, job_id) for _ in range(4)))
    assert job_view(job_id).status == JobStatus.CANCELLED
    with pytest.raises(PaperWrenchError):
        harness.worker.resume(job_id)


async def test_stop_keeps_results_and_offers_rollback_of_proven_writes(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 3)
    gate = Gate(harness, monkeypatch)
    running = asyncio.create_task(harness.run())
    await gate.sent.wait()
    store.stop(job_id)
    view = job_view(job_id)
    assert view.status == JobStatus.STOPPING and view.counts["cancelled"] == 2
    assert not view.stoppable and not view.resumable
    gate.release.set()
    await running
    store.stop(job_id)
    view = job_view(job_id)
    assert view.status == JobStatus.CANCELLED and view.finished_at is not None
    assert view.processed == 1 and view.counts["succeeded"] == 1
    assert operation_page(job_id, 1, 25, 2).items[0].status == "cancelled"
    assert harness.documents[1]["title"] == "New"

    preview = await harness.previews.create(
        None, harness.client, harness.registry, rollback_of_job_id=job_id
    )
    assert preview.changed == 1
    rollback_id = create_rollback(job_id, CreateRollback(
        preview_id=preview.id, preview_token=preview.preview_token,
        target_fingerprint=preview.target_fingerprint,
        result_fingerprint=preview.result_fingerprint, version=1, acknowledge=True,
    ))
    # A stopped rollback proves nothing: the same write can be restored later.
    store.pause(rollback_id)
    store.stop(rollback_id)
    assert job_view(rollback_id).status == JobStatus.CANCELLED
    again = await harness.previews.create(
        None, harness.client, harness.registry, rollback_of_job_id=job_id
    )
    assert again.changed == 1


async def test_stop_during_the_last_request_reports_the_real_outcome(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 1)
    gate = Gate(harness, monkeypatch)
    running = asyncio.create_task(harness.run())
    await gate.sent.wait()
    store.stop(job_id)
    gate.release.set()
    await running
    assert job_view(job_id).status == JobStatus.COMPLETED


async def test_uncertain_write_during_a_pause_is_never_replayed(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 2)
    original = harness.client._request

    async def timeout(method: str, path: str, **kwargs: Any) -> httpx.Response:
        response = await original(method, path, **kwargs)
        if method == "PATCH":
            store.pause(job_id)
            raise PaperlessUnreachableError("timeout")
        return response

    monkeypatch.setattr(harness.client, "_request", timeout)
    await harness.run()
    view = job_view(job_id)
    assert view.status == JobStatus.PAUSED and view.counts["ambiguous"] == 1
    monkeypatch.setattr(harness.client, "_request", original)
    harness.worker.resume(job_id)
    await harness.run()
    assert patched(harness) == [1, 2]
    assert job_view(job_id).status == JobStatus.PARTIAL


@pytest.mark.parametrize("command,status,counts", [
    ("pause", JobStatus.PAUSED, {"ambiguous": 1, "pending": 2}),
    ("stop", JobStatus.CANCELLED, {"ambiguous": 1, "cancelled": 2}),
])
async def test_restart_keeps_the_request(
    harness: Harness, command: str, status: JobStatus, counts: dict[str, int],  # noqa: F811
) -> None:
    job_id = await job_of(harness, 3)
    assert harness.worker._claim() == (job_id, 1)
    assert harness.worker._claim() == (job_id, 2)
    with session_scope() as session:
        sent = session.get(JobTarget, (job_id, 1))
        assert sent is not None
        sent.status = TargetStatus.WRITING
    getattr(store, command)(job_id)
    recover()
    recover()
    view = job_view(job_id)
    assert view.status == status
    assert {key: view.counts[key] for key in counts} == counts
    assert harness.worker._claim() is None


async def test_lost_runtime_keeps_the_pause_and_allows_a_stop(
    harness: Harness,  # noqa: F811
) -> None:
    paused, interrupted = await job_of(harness, 2), await job_of(harness, 2)
    store.pause(paused)
    with session_scope() as session:
        lock = session.get(RuntimeLock, 1)
        assert lock is not None
        lock.instance_id = "another"
        job = session.get(Job, interrupted)
        assert job is not None
        job.status = JobStatus.INTERRUPTED
    harness.worker.stop_scheduling()
    assert job_view(paused).status == JobStatus.PAUSED
    # Neither is over: both still wait for a decision.
    assert {job.id for job in store.job_page(1, 25, state="active").items} == {paused, interrupted}
    assert store.job_page(1, 25, state="finished").total == 0
    with pytest.raises((PaperWrenchError, OwnershipLost)):
        harness.worker.resume(paused)
    with pytest.raises(PaperWrenchError):
        store.pause(interrupted)
    store.stop(interrupted)
    assert job_view(interrupted).status == JobStatus.CANCELLED
    assert [job.id for job in store.job_page(1, 25, state="finished").items] == [interrupted]


async def test_only_the_owner_controls_a_job(harness: Harness) -> None:  # noqa: F811
    job_id = await job_of(harness, 1)
    for command in (store.pause, store.stop):
        with pytest.raises(PaperWrenchError) as refused:
            command(job_id, 12345)
        assert refused.value.status_code == 404
    assert job_view(job_id).status == JobStatus.PENDING


@pytest.mark.parametrize("failed", [False, True])
async def test_stopping_a_scheduled_job_keeps_its_schedule(
    harness: Harness, failed: bool,  # noqa: F811
) -> None:
    job_id = await job_of(harness, 2)
    with session_scope() as session:
        schedule = RuleSchedule(
            owner_id=1, rule_id=9, rule_revision=1, approved_spec_json="{}",
            approval_preview_id="x", recurrence_json="{}", enabled=True, status="enabled",
            next_run_at=utcnow() + timedelta(days=1),
        )
        session.add(schedule)
        session.flush()
        run = ScheduleRun(
            schedule_id=schedule.id, owner_id=1, scheduled_for=utcnow(), rule_revision=1,
            approval_preview_id="x", status="running", job_id=job_id,
        )
        session.add(run)
        job = session.get(Job, job_id)
        assert job is not None
        job.rule_id = 9
        session.flush()
        schedule_id, run_id = schedule.id, run.id
    assert job_view(job_id).schedule_id == schedule_id
    schedules = ScheduleEngine(harness.worker, None, harness.previews)  # type: ignore[arg-type]
    store.pause(job_id)
    schedules.reconcile()

    def states() -> tuple[str, bool]:
        with session_scope() as session:
            run, schedule = session.get(ScheduleRun, run_id), session.get(RuleSchedule, schedule_id)
            assert run is not None and schedule is not None
            return run.status, schedule.enabled

    assert states() == ("running", True)
    if failed:
        with session_scope() as session:
            target = session.get(JobTarget, (job_id, 1))
            assert target is not None
            target.status = TargetStatus.AMBIGUOUS
    store.stop(job_id)
    schedules.reconcile()
    assert states() == ("cancelled", not failed)
