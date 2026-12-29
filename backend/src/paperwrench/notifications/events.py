"""What is worth telling an owner, recorded with the change itself.

Only counts, states and the name of a rule: never a title, a value or anything
else read from a document.
"""

from __future__ import annotations

import json
from typing import Literal

from sqlalchemy.orm import Session

from paperwrench.db.models import Job
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobType
from paperwrench.db.models import NotificationEvent
from paperwrench.db.models import NotificationSettings
from paperwrench.db.models import RuleSchedule
from paperwrench.db.models import SavedRule

Event = Literal["job_finished", "job_failed", "run_failed", "approval_required", "test"]


def _wanted(settings: NotificationSettings, event: Event) -> bool:
    return {
        "job_finished": settings.on_finished,
        "job_failed": settings.on_failed,
        "run_failed": settings.on_failed,
        "approval_required": settings.on_approval,
        "test": True,
    }[event]


def emit(db: Session, owner_id: int | None, event: Event, data: dict[str, object]) -> None:
    """Queue one notification in the caller's transaction, if its owner asked for it."""
    if owner_id is None:
        return
    settings = db.get(NotificationSettings, owner_id)
    if settings is not None and _wanted(settings, event):
        db.add(NotificationEvent(owner_id=owner_id, event=event, data_json=json.dumps(data)))


def job_event(db: Session, job: Job) -> None:
    """A job has just finished, or cannot go on without its owner."""
    # Whoever edits one document by hand is already looking at the outcome.
    if job.type == JobType.EDIT:
        return
    good = job.status in (JobStatus.COMPLETED, JobStatus.CANCELLED)
    emit(db, job.owner_id, "job_finished" if good else "job_failed", {
        "job_id": job.id,
        "status": str(job.status),
        "rule_id": job.rule_id,
        "rule_name": job.rule_name,
        "total": job.total_count,
        "succeeded": job.succeeded_count,
        "skipped": job.skipped_count,
        "failed": job.failed_count,
    })


def _rule(db: Session, schedule: RuleSchedule) -> dict[str, object]:
    rule = db.get(SavedRule, schedule.rule_id)
    return {"rule_id": schedule.rule_id, "rule_name": rule.name if rule is not None else None}


def approval_event(db: Session, schedule: RuleSchedule, code: str) -> None:
    """Call before pausing: a schedule that is already paused was announced."""
    if schedule.enabled:
        emit(db, schedule.owner_id, "approval_required",
             {**_rule(db, schedule), "error_code": code})


def run_failed_event(db: Session, schedule: RuleSchedule, code: str) -> None:
    emit(db, schedule.owner_id, "run_failed", {**_rule(db, schedule), "error_code": code})
