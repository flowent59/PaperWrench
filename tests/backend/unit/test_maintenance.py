"""Backups, history retention and their routes (ADR-0026)."""

from __future__ import annotations

import asyncio
import shutil
import sqlite3
import stat
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy.orm import Session

from paperwrench.auth.service import AuthSession
from paperwrench.db.base import utcnow
from paperwrench.db.models import FieldKind
from paperwrench.db.models import HistoryRetention
from paperwrench.db.models import Job
from paperwrench.db.models import JobOperation
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobTarget
from paperwrench.db.models import JobType
from paperwrench.db.models import OperationStatus
from paperwrench.db.models import ScheduleRun
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.maintenance.backup import BackupError
from paperwrench.maintenance.backup import BackupService
from paperwrench.maintenance.retention import count_purgeable
from paperwrench.maintenance.retention import purge

OLD = utcnow() - timedelta(days=100)


def add_job(
    db: Session,
    *,
    owner: int = 1,
    age: int = 100,
    status: JobStatus = JobStatus.COMPLETED,
    target: TargetStatus = TargetStatus.SUCCEEDED,
    rollback_of: int | None = None,
    retry_of: int | None = None,
) -> int:
    at = utcnow() - timedelta(days=age)
    job = Job(
        owner_id=owner, type=JobType.ROLLBACK if rollback_of else JobType.TRANSFORM,
        status=status, title="job", total_count=1, created_at=at,
        finished_at=at if status.is_terminal else None,
        rollback_of_job_id=rollback_of, retry_of_job_id=retry_of,
    )
    db.add(job)
    db.flush()
    db.add(JobTarget(job_id=job.id, document_id=7, position=0, status=target))
    db.add(JobOperation(
        job_id=job.id, document_id=7, field_kind=FieldKind.CORE, field_key="title",
        status=OperationStatus.SUCCEEDED,
    ))
    db.commit()
    return job.id


def keep(db: Session, days: int = 30, owner: int = 1) -> None:
    db.add(HistoryRetention(owner_id=owner, days=days))
    db.commit()


def remaining(db: Session) -> set[int]:
    db.expire_all()
    return set(db.scalars(select(Job.id)))


def test_nothing_is_forgotten_by_default(session: Session) -> None:
    first = add_job(session, age=3000)
    last = add_job(session)

    assert purge() == 0
    assert remaining(session) == {first, last}


def test_purge_takes_only_old_finished_jobs_of_the_owner(session: Session) -> None:
    old = add_job(session)
    recent = add_job(session, age=5)
    paused = add_job(session, status=JobStatus.PAUSED)
    uncertain = add_job(session, status=JobStatus.PARTIAL, target=TargetStatus.AMBIGUOUS)
    other = add_job(session, owner=2)
    newest = add_job(session)
    keep(session)

    assert count_purgeable(session, 1, 30) == 1
    assert purge() == 1

    assert old not in remaining(session)
    assert remaining(session) == {recent, paused, uncertain, other, newest}
    for table in (JobTarget, JobOperation):
        rows = select(func.count()).select_from(table).where(table.job_id == old)
        assert session.scalar(rows) == 0
    assert purge() == 0


def test_purge_keeps_links_that_still_mean_something(session: Session) -> None:
    undone = add_job(session)
    rollback = add_job(session, rollback_of=undone)
    retried = add_job(session)
    retry = add_job(session, age=1, retry_of=retried)
    busy = add_job(session)
    running = add_job(session, status=JobStatus.PAUSED, rollback_of=busy)
    uncertain = add_job(session, status=JobStatus.PARTIAL, target=TargetStatus.AMBIGUOUS)
    its_retry = add_job(session, retry_of=uncertain)
    newest = add_job(session, age=1)
    keep(session)

    assert purge() == 3

    assert remaining(session) == {retry, busy, running, uncertain, its_retry, newest}
    assert rollback not in remaining(session)
    kept = session.get(Job, retry)
    assert kept is not None and kept.retry_of_job_id is None


def test_purge_removes_old_schedule_runs(session: Session) -> None:
    old = add_job(session)
    add_job(session, age=1)
    for number, (job_id, finished) in enumerate([(old, OLD), (None, OLD), (None, utcnow())]):
        session.add(ScheduleRun(
            schedule_id=1, owner_id=1, scheduled_for=OLD + timedelta(hours=number),
            finished_at=finished, rule_revision=1, approval_preview_id="x", status="completed",
            job_id=job_id,
        ))
    session.commit()
    keep(session)

    purge()

    session.expire_all()
    assert session.scalar(select(func.count()).select_from(ScheduleRun)) == 1


@pytest.fixture
def backups(session: Session, db_path: Path) -> BackupService:
    return BackupService(db_path, interval_hours=24, keep=2)


def pretend(service: BackupService, directory: Path, kind: str, hours: int) -> Path:
    stamp = (utcnow() - timedelta(hours=hours)).strftime("%Y%m%dT%H%M%SZ")
    path = directory / f"paperwrench-{kind}-{stamp}.db"
    path.write_bytes(b"x")
    return path


def test_backup_is_a_usable_private_copy(
    session: Session, backups: BackupService, db_path: Path
) -> None:
    job = add_job(session)
    # A reader and an open write do not prevent it.
    session.add(HistoryRetention(owner_id=9, days=30))
    session.flush()

    created = backups.create("manual")
    session.rollback()

    path = db_path.parent / "backups" / created.name
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    copy = sqlite3.connect(path)
    assert copy.execute("SELECT id FROM jobs").fetchall() == [(job,)]
    assert copy.execute("SELECT count(*) FROM history_retention").fetchone() == (0,)
    assert copy.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    copy.close()
    assert [item.name for item in backups.files()] == [created.name]


def test_each_kind_has_its_own_rotation(backups: BackupService, db_path: Path) -> None:
    directory = db_path.parent / "backups"
    directory.mkdir()
    manual = [pretend(backups, directory, "manual", hours) for hours in (1, 2, 3)]
    auto = pretend(backups, directory, "auto", 100)
    foreign = directory / "mine.db"
    foreign.write_bytes(b"x")

    backups.create("manual")

    assert [path.exists() for path in manual] == [True, False, False]
    assert auto.exists() and foreign.exists()


def test_schedule_and_failure(
    backups: BackupService, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert backups.due()
    monkeypatch.setattr(
        shutil, "disk_usage", lambda _path: type("Usage", (), {"free": 1})()
    )
    with pytest.raises(BackupError):
        backups.create("auto")
    assert backups.last_error == "BACKUP_NO_SPACE"
    assert backups.late() and not backups.due()

    monkeypatch.undo()
    backups.create("auto")
    assert not backups.last_error
    assert not backups.late()
    assert not BackupService(db_path, interval_hours=0, keep=2).due()


def test_nothing_is_forgotten_while_a_scheduled_backup_is_missing(
    session: Session, backups: BackupService, monkeypatch: pytest.MonkeyPatch
) -> None:
    from paperwrench.main import _maintain

    old = add_job(session)
    add_job(session, age=1)
    keep(session)

    def refuse(_kind: str) -> None:
        raise BackupError("no")

    with monkeypatch.context() as patch:
        patch.setattr(backups, "_write", refuse)
        asyncio.run(_maintain(backups))
    assert old in remaining(session)

    monkeypatch.setattr(backups, "_failed_at", None)
    asyncio.run(_maintain(backups))
    assert old not in remaining(session)
    assert len(backups.files()) == 1


def test_routes(client: TestClient, auth_record: AuthSession) -> None:
    with session_scope() as db:
        add_job(db)
        add_job(db, owner=2)
        add_job(db, age=1)

    view = client.get("/api/v1/maintenance").json()
    assert view["database_bytes"] > 0
    assert (view["jobs"], view["retention_days"]) == (2, None)
    assert view["backups"] == {
        "available": True, "interval_hours": 0, "keep": 7, "last_error": None, "items": [],
    }

    url = "/api/v1/maintenance/retention"
    assert client.get(f"{url}/preview?days=30").json() == {"days": 30, "jobs": 1}
    assert client.get(f"{url}/preview?days=1").status_code == 422
    assert client.put(url, json={"days": 30}).status_code == 409
    assert client.put(url, json={"days": 30, "expected_jobs": 1}).status_code == 200
    assert client.get("/api/v1/maintenance").json()["retention_days"] == 30
    auth_record.paperless_user_id = 2
    assert client.get("/api/v1/maintenance").json()["retention_days"] is None
    auth_record.paperless_user_id = 1
    assert client.put(url, json={"days": None}).status_code == 200
    assert client.get("/api/v1/maintenance").json()["retention_days"] is None

    created = client.post("/api/v1/maintenance/backups")
    assert created.status_code == 201
    listed = client.get("/api/v1/maintenance").json()["backups"]["items"]
    assert [item["name"] for item in listed] == [created.json()["name"]]


def test_routes_need_a_session(unauthenticated_client: TestClient) -> None:
    assert unauthenticated_client.get("/api/v1/maintenance").status_code == 401
    assert unauthenticated_client.post("/api/v1/maintenance/backups").status_code == 401
