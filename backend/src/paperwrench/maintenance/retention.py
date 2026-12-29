"""Forget old history, only for owners who asked for it."""

from __future__ import annotations

from datetime import datetime
from datetime import timedelta

from sqlalchemy import ColumnElement
from sqlalchemy import delete
from sqlalchemy import func
from sqlalchemy import or_
from sqlalchemy import select
from sqlalchemy import update
from sqlalchemy.orm import Session
from sqlalchemy.orm import aliased

from paperwrench.db.base import utcnow
from paperwrench.db.models import UNFINISHED_JOBS
from paperwrench.db.models import HistoryRetention
from paperwrench.db.models import Job
from paperwrench.db.models import JobTarget
from paperwrench.db.models import ScheduleRun
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.logging import get_logger

logger = get_logger(__name__)

MIN_DAYS = 30
MAX_DAYS = 3650


def _cutoff(days: int) -> datetime:
    return utcnow() - timedelta(days=days)


def _purgeable(owner_id: int, cutoff: datetime) -> list[ColumnElement[bool]]:
    """Finished long ago, with nothing left to check and nothing depending on it."""
    child = aliased(Job)
    newest = select(func.max(Job.id)).scalar_subquery()
    return [
        Job.owner_id == owner_id,
        Job.finished_at < cutoff,
        Job.status.not_in(UNFINISHED_JOBS),
        # An uncertain write is evidence that someone still has to look at.
        ~select(JobTarget.job_id)
        .where(JobTarget.job_id == Job.id, JobTarget.status == TargetStatus.AMBIGUOUS)
        .exists(),
        ~select(child.id)
        .where(
            or_(child.rollback_of_job_id == Job.id, child.retry_of_job_id == Job.id),
            child.status.in_(UNFINISHED_JOBS),
        )
        .exists(),
        # SQLite gives the highest number out again once its row is gone.
        Job.id != newest,
    ]


def count_purgeable(db: Session, owner_id: int, days: int) -> int:
    """How many jobs this setting forgets today."""
    return db.scalar(
        select(func.count()).select_from(Job).where(*_purgeable(owner_id, _cutoff(days)))
    ) or 0


def purge() -> int:
    """Apply every owner's setting, one transaction per job. Returns the count."""
    with session_scope() as db:
        owners = [(row.owner_id, row.days) for row in db.scalars(select(HistoryRetention))]
    return sum(_purge_owner(owner_id) for owner_id, _days in owners)


def _purge_owner(owner_id: int) -> int:
    purged = 0
    after = 0
    while True:
        with session_scope() as db:
            # Read again each time: the owner may just have turned it off.
            setting = db.get(HistoryRetention, owner_id)
            if setting is None:
                break
            cutoff = _cutoff(setting.days)
            # Oldest first, so a job goes before its rollback or its retry.
            job = db.scalar(
                select(Job)
                .where(Job.id > after, *_purgeable(owner_id, cutoff))
                .order_by(Job.id)
                .limit(1)
            )
            if job is None:
                db.execute(
                    delete(ScheduleRun).where(
                        ScheduleRun.owner_id == owner_id,
                        ScheduleRun.job_id.is_(None),
                        ScheduleRun.finished_at < cutoff,
                    )
                )
                break
            after = job.id
            # While its original is kept, a rollback or a retry says what became of it.
            parents = [i for i in (job.rollback_of_job_id, job.retry_of_job_id) if i is not None]
            if parents and db.scalar(select(Job.id).where(Job.id.in_(parents)).limit(1)):
                continue
            db.execute(delete(ScheduleRun).where(ScheduleRun.job_id == job.id))
            db.execute(
                update(Job).where(Job.retry_of_job_id == job.id).values(retry_of_job_id=None)
            )
            # Straight SQL: the foreign keys remove the documents and their values.
            db.execute(delete(Job).where(Job.id == job.id))
            purged += 1
    if purged:
        logger.info("history_purged", owner_id=owner_id, jobs=purged)
    return purged
