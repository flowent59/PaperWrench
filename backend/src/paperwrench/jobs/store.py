"""Short local transactions; never performs network I/O."""

from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any
from typing import Literal

from pydantic import TypeAdapter
from pydantic import ValidationError
from sqlalchemy import Select
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy import text
from sqlalchemy import true
from sqlalchemy import update
from sqlalchemy.orm import Session
from sqlalchemy.orm import aliased

from paperwrench.db.base import utcnow
from paperwrench.db.models import IMMEDIATE_JOBS
from paperwrench.db.models import UNFINISHED_JOBS
from paperwrench.db.models import FieldKind
from paperwrench.db.models import Job
from paperwrench.db.models import JobOperation
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobTarget
from paperwrench.db.models import JobType
from paperwrench.db.models import OperationStatus
from paperwrench.db.models import Preview
from paperwrench.db.models import PreviewDocument
from paperwrench.db.models import RuleSchedule
from paperwrench.db.models import SavedRule
from paperwrench.db.models import ScheduleRun
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperWrenchError
from paperwrench.filters.model import CustomFieldRef
from paperwrench.jobs.model import ApplyStaged
from paperwrench.jobs.model import CreateJob
from paperwrench.jobs.model import CreateRollback
from paperwrench.jobs.model import HistoryPage
from paperwrench.jobs.model import JobView
from paperwrench.jobs.model import OperationView
from paperwrench.jobs.model import RollbackCounts
from paperwrench.jobs.model import TargetView
from paperwrench.notifications.events import job_event
from paperwrench.previews.model import PAGE_SIZE
from paperwrench.previews.model import PreviewRow
from paperwrench.previews.model import PreviewSummary
from paperwrench.previews.service import PreviewService
from paperwrench.previews.service import canonical
from paperwrench.previews.service import limit
from paperwrench.previews.service import stale
from paperwrench.transformations.model import FieldValue
from paperwrench.transformations.model import ResultStatus

IN_FLIGHT_TARGETS = (TargetStatus.READING, TargetStatus.WRITING)
ACTIVE_TARGETS = (TargetStatus.PENDING, *IN_FLIGHT_TARGETS)
RESUMABLE_JOBS = (JobStatus.INTERRUPTED, JobStatus.PAUSED, JobStatus.PAUSING)
RETRYABLE_TARGETS = (TargetStatus.FAILED, TargetStatus.CONFLICT)
PAUSABLE_JOBS = (JobStatus.PENDING, JobStatus.RUNNING)
STOPPABLE_JOBS = (*PAUSABLE_JOBS, JobStatus.PAUSING, JobStatus.PAUSED, JobStatus.INTERRUPTED)
TARGET_OUTCOMES = {
    TargetStatus.SUCCEEDED: OperationStatus.SUCCEEDED,
    TargetStatus.UNCHANGED: OperationStatus.SKIPPED_UNCHANGED,
    TargetStatus.CONFLICT: OperationStatus.SKIPPED_CONFLICT,
    TargetStatus.PERMISSION: OperationStatus.SKIPPED_PERMISSION,
    TargetStatus.MISSING: OperationStatus.SKIPPED_MISSING,
    TargetStatus.FAILED: OperationStatus.FAILED,
    TargetStatus.AMBIGUOUS: OperationStatus.AMBIGUOUS,
}
UNSCOPED_OWNER = object()
JobScope = Literal["all", "bulk", "edits"]
JobState = Literal["all", "active", "finished"]


def encoded(value: Any) -> str:
    return canonical(value).decode("utf-8")


def field_value(payload: str | None) -> Any:
    return json.loads(payload) if payload else None


def rollback_candidate(operation: JobOperation) -> bool:
    if (
        operation.status != OperationStatus.SUCCEEDED
        or operation.attempts <= 0
        or operation.before_value_json is None
        or operation.written_value_json is None
    ):
        return False
    try:
        before = _field_value.validate_json(operation.before_value_json)
        written = _field_value.validate_json(operation.written_value_json)
    except ValidationError:
        # Legacy scalar evidence cannot acquire M8 write provenance via migration.
        return False
    return encoded(before.model_dump(mode="json")) != encoded(written.model_dump(mode="json"))


_field_value: TypeAdapter[FieldValue] = TypeAdapter(FieldValue)


def create_job(
    request: CreateJob, owner_id: int | None = None, rule_id: int | None = None,
    *, schedule_run_id: int | None = None,
) -> int:
    spec = request.transformation
    # Nobody watches a scheduled run: any error blocks it.
    excluding = request.exclude_errors and schedule_run_id is None
    if (
        any(isinstance(o.field, CustomFieldRef) for o in spec.operations)
        and not request.acknowledge_external_race
    ):
        raise limit("Custom writes require acknowledgement of the external-writer race.")
    with session_scope() as session:
        session.execute(text("BEGIN IMMEDIATE"))
        occurrence = None
        if schedule_run_id is not None:
            occurrence = session.get(ScheduleRun, schedule_run_id)
            if occurrence is None or occurrence.owner_id != owner_id:
                raise stale("Schedule occurrence not found.")
            if occurrence.job_id is not None:
                return occurrence.job_id
            schedule = session.get(RuleSchedule, occurrence.schedule_id)
            if (
                schedule is None or not schedule.enabled or schedule.rule_id != rule_id
                or occurrence.status != "preparing"
                or occurrence.approval_preview_id != schedule.approval_preview_id
                or schedule.approved_spec_json != spec.model_dump_json()
            ):
                raise stale("Schedule approval changed during preparation.")
        preview = session.get(Preview, request.preview_id)
        if preview is None or preview.rule_id != rule_id:
            raise stale("Preview source does not match this execution.")
        rule = None
        if rule_id is not None:
            rule = session.get(SavedRule, rule_id)
            if (
                rule is None or rule.owner_id != owner_id
                or rule.revision != preview.rule_revision
                or preview.rule_spec_json != spec.model_dump_json()
            ):
                raise stale("Rule changed since preview; review a new preview.")
            if schedule_run_id is not None:
                if occurrence is None or occurrence.rule_revision != rule.revision:
                    raise stale("Rule revision changed during scheduled preparation.")
                from paperwrench.api.v1.rules import RuleDefinition
                from paperwrench.api.v1.rules import _spec

                assert owner_id is not None
                current_spec = _spec(
                    session, RuleDefinition.model_validate_json(rule.definition_json), owner_id,
                )
                if current_spec != spec:
                    raise stale("Collection changed during scheduled preparation.")
        # BEGIN IMMEDIATE serializes all local apply requests. A target still
        # present in any unfinished job cannot be claimed by another job.
        refuse_overlap(session, request.preview_id, only_rules=rule_id is None)
        summary = PreviewService().claim(
            session, request.preview_id, request, owner_id, exclude_errors=excluding
        )
        job = Job(
            owner_id=owner_id,
            rule_id=rule_id,
            rule_revision=rule.revision if rule else None,
            rule_name=rule.name if rule else None,
            type=JobType.TRANSFORM,
            title=rule.name if rule else "Document transformation",
            preview_id=request.preview_id,
            preview_summary_json=summary.model_dump_json(),
            source_kind=spec.targets.source,
            transformation_json=encoded([o.model_dump(mode="json") for o in spec.operations]),
            filterset_json=(
                spec.targets.query.model_dump_json() if spec.targets.source == "dataset" else None
            ),
            acknowledge_external_race=request.acknowledge_external_race,
            total_count=summary.evaluated,
        )
        session.add(job)
        session.flush()
        if occurrence is not None:
            occurrence.job_id = job.id
            occurrence.status = "running"
        adopt_targets(
            session, job, request.preview_id, summary.evaluated, record_errors=excluding
        )
        return job.id


def refuse_overlap(session: Session, preview_id: str, *, only_rules: bool) -> None:
    """Rules never share a document with an unfinished job, in either direction."""
    query = (
        select(JobTarget.document_id)
        .join(Job, Job.id == JobTarget.job_id)
        .join(PreviewDocument, PreviewDocument.document_id == JobTarget.document_id)
        .where(PreviewDocument.preview_id == preview_id, Job.status.in_(UNFINISHED_JOBS))
        .limit(1)
    )
    if only_rules:
        query = query.where(Job.rule_id.is_not(None))
    if session.scalar(query) is not None:
        raise PaperWrenchError(
            "Documents overlap an unfinished job; finish it before applying.",
            status_code=409, code=ErrorCode.CONFLICT,
        )


def claim_staged(
    session: Session, request: CreateRollback, owner_id: int | None
) -> tuple[Preview, PreviewSummary]:
    """Match a confirmation with a preview whose rows carry their own operations.

    The caller checks what the preview is for, then marks it confirmed in the
    same transaction.
    """
    preview = session.get(Preview, request.preview_id)
    if (
        preview is None
        or preview.owner_id != owner_id
        or not preview.ready
        or preview.confirmed
        or preview.expires_at <= utcnow()
    ):
        raise stale()
    summary = PreviewSummary.model_validate_json(preview.summary_json)
    if (
        not summary.changed
        or request.target_fingerprint != summary.target_fingerprint
        or request.result_fingerprint != summary.result_fingerprint
        or request.version != summary.version
        or not hmac.compare_digest(
            preview.token_hash, hashlib.sha256(request.preview_token.encode()).hexdigest()
        )
    ):
        raise stale("Confirmation does not match a preview with eligible changes.")
    return preview, summary


def create_staged_job(
    request: ApplyStaged, owner_id: int, *, title: str, source_kind: Literal["csv", "ai"]
) -> int:
    """An ordinary Job from a reviewed preview whose rows carry their own operations."""
    with session_scope() as session:
        session.execute(text("BEGIN IMMEDIATE"))
        preview, summary = claim_staged(session, request, owner_id)
        origin = summary.csv_export_id if source_kind == "csv" else summary.ai_model
        if (
            origin is None
            or (summary.errors and not request.exclude_errors)
            or summary.retry_of_job_id is not None
        ):
            raise stale("Confirmation does not match this kind of preview.")
        if summary.requires_external_race_ack and not request.acknowledge_external_race:
            raise limit("Custom writes require acknowledgement of the external-writer race.")
        refuse_overlap(session, preview.id, only_rules=True)
        preview.confirmed = True
        job = Job(
            owner_id=owner_id,
            type=JobType.TRANSFORM,
            title=title,
            preview_id=preview.id,
            preview_summary_json=summary.model_copy(update={"confirmed": True}).model_dump_json(),
            source_kind=source_kind,
            total_count=summary.evaluated,
            acknowledge_external_race=request.acknowledge_external_race,
        )
        session.add(job)
        session.flush()
        adopt_targets(
            session, job, preview.id, summary.evaluated, record_errors=request.exclude_errors
        )
        return job.id


def _refusal(row: PreviewRow) -> tuple[TargetStatus, str]:
    """How a document the preview could not prepare is recorded, without being sent."""
    issue = row.issue or next((change.issue for change in row.changes if change.issue), None)
    code = issue.code if issue else "INVALID_OPERATION"
    if code == "DOCUMENT_UNAVAILABLE":
        return TargetStatus.MISSING, code
    if code in ("DOCUMENT_FORBIDDEN", "DOCUMENT_NOT_EDITABLE"):
        return TargetStatus.PERMISSION, code
    return TargetStatus.FAILED, code


def adopt_targets(
    session: Session, job: Job, preview_id: str, expected: int, *, record_errors: bool = False,
) -> None:
    """Copy the exact reviewed rows into a job, page by page.

    With ``record_errors``, a document in error enters history already closed,
    with its reason. The caller has refused such previews otherwise.
    """
    position = -1
    copied = 0
    while True:
        batch = session.scalars(
            select(PreviewDocument)
            .where(
                PreviewDocument.preview_id == preview_id,
                PreviewDocument.position > position,
            )
            .order_by(PreviewDocument.position)
            .limit(PAGE_SIZE)
        ).all()
        if not batch:
            break
        for staged in batch:
            row = PreviewRow.model_validate_json(staged.result_json)
            refused = record_errors and row.status == ResultStatus.ERROR
            if not refused and not (row.observed_revision and row.catalog_revision):
                raise stale("This preview predates execution preconditions; preview again.")
            status, error = _refusal(row) if refused else (TargetStatus.PENDING, None)
            finished = utcnow() if refused else None
            session.add(
                JobTarget(
                    job_id=job.id,
                    document_id=staged.document_id,
                    position=staged.position,
                    preview_json=staged.result_json,
                    status=status,
                    error=error,
                    finished_at=finished,
                )
            )
            for change in row.changes:
                custom = isinstance(change.field, CustomFieldRef)
                session.add(
                    JobOperation(
                        job_id=job.id,
                        document_id=row.document_id,
                        document_title=row.title,
                        field_kind=FieldKind.CUSTOM_FIELD if custom else FieldKind.CORE,
                        field_key=change.field.key,
                        intended_value_json=(
                            change.intended.model_dump_json()
                            if change.intended is not None
                            else None
                        ),
                        status=TARGET_OUTCOMES.get(status, OperationStatus.PENDING),
                        error=error,
                        finished_at=finished,
                    )
                )
            copied += 1
        position = batch[-1].position
        session.flush()
        # SQLAlchemy's identity map holds weak references, not all batches.
    if copied != expected:
        raise stale("Preview target snapshot is incomplete.")


def require_job(
    session: Session, job_id: int, owner_id: int | object | None = UNSCOPED_OWNER
) -> Job:
    job = session.get(Job, job_id)
    if job is None or (owner_id is not UNSCOPED_OWNER and job.owner_id != owner_id):
        raise NotFoundError("Job not found.")
    return job


def counts_for(session: Session, job_id: int) -> dict[str, int]:
    counts: dict[str, int] = {status.value: 0 for status in TargetStatus}
    for status, count in session.execute(
        select(JobTarget.status, func.count())
        .where(JobTarget.job_id == job_id)
        .group_by(JobTarget.status)
    ):
        counts[status] = count
    return counts


def _cancel_unsent(session: Session, job_id: int) -> None:
    """Close the targets no request was ever sent for. Finished ones are untouched."""
    now = utcnow()
    unsent = select(JobTarget.document_id).where(
        JobTarget.job_id == job_id, JobTarget.status == TargetStatus.PENDING
    )
    session.execute(
        update(JobOperation)
        .where(
            JobOperation.job_id == job_id,
            JobOperation.status == OperationStatus.PENDING,
            JobOperation.document_id.in_(unsent),
        )
        .values(status=OperationStatus.CANCELLED, finished_at=now),
        execution_options={"synchronize_session": False},
    )
    session.execute(
        update(JobTarget)
        .where(JobTarget.job_id == job_id, JobTarget.status == TargetStatus.PENDING)
        .values(status=TargetStatus.CANCELLED, finished_at=now, execution_owner=None),
        execution_options={"synchronize_session": False},
    )


def settle(session: Session, job_id: int) -> None:
    """Move a job to the state its targets allow, honouring a pause or stop request."""
    session.flush()
    job = require_job(session, job_id)
    if job.status == JobStatus.STOPPING:
        _cancel_unsent(session, job_id)

    def any_in(statuses: tuple[TargetStatus, ...]) -> bool:
        return session.scalar(
            select(JobTarget.document_id)
            .where(JobTarget.job_id == job_id, JobTarget.status.in_(statuses))
            .limit(1)
        ) is not None

    if any_in(IN_FLIGHT_TARGETS):
        return
    if any_in((TargetStatus.PENDING,)):
        if job.status == JobStatus.PAUSING:
            job.status = JobStatus.PAUSED
        return
    counts = counts_for(session, job_id)
    good = counts[TargetStatus.SUCCEEDED] + counts[TargetStatus.UNCHANGED]
    job.status = (
        JobStatus.CANCELLED
        if counts[TargetStatus.CANCELLED]
        else JobStatus.COMPLETED
        if good == job.total_count
        else JobStatus.PARTIAL
        if good or counts[TargetStatus.AMBIGUOUS]
        else JobStatus.FAILED
    )
    job.succeeded_count = counts[TargetStatus.SUCCEEDED]
    job.skipped_count = sum(
        counts[s]
        for s in (
            TargetStatus.UNCHANGED,
            TargetStatus.CONFLICT,
            TargetStatus.PERMISSION,
            TargetStatus.MISSING,
        )
    )
    job.failed_count = counts[TargetStatus.FAILED] + counts[TargetStatus.AMBIGUOUS]
    job.error = None
    announced = job.finished_at is not None
    job.finished_at = utcnow()
    if not announced:
        job_event(session, job)


def pause(job_id: int, owner_id: int | object | None = UNSCOPED_OWNER) -> None:
    """Take no new target. Repeating the request changes nothing."""
    with session_scope() as session:
        session.execute(text("BEGIN IMMEDIATE"))
        job = require_job(session, job_id, owner_id)
        if job.status in (JobStatus.PAUSING, JobStatus.PAUSED):
            return
        if job.type in IMMEDIATE_JOBS or job.status not in PAUSABLE_JOBS:
            raise _not_controllable()
        job.status = JobStatus.PAUSING
        settle(session, job_id)


def stop(job_id: int, owner_id: int | object | None = UNSCOPED_OWNER) -> None:
    """Cancel every unsent target for good. Finished writes stay in Paperless."""
    with session_scope() as session:
        session.execute(text("BEGIN IMMEDIATE"))
        job = require_job(session, job_id, owner_id)
        if job.status in (JobStatus.STOPPING, JobStatus.CANCELLED):
            return
        if job.type in IMMEDIATE_JOBS or job.status not in STOPPABLE_JOBS:
            raise _not_controllable()
        job.status = JobStatus.STOPPING
        settle(session, job_id)


def _not_controllable() -> PaperWrenchError:
    return PaperWrenchError(
        "This Job is already finished, stopping or interrupted.",
        status_code=409,
        code=ErrorCode.JOB_NOT_CONTROLLABLE,
    )


def _view(session: Session, job: Job) -> JobView:
    counts = counts_for(session, job.id)
    remaining = sum(counts[s] for s in (*ACTIVE_TARGETS, TargetStatus.CANCELLED))
    return JobView(
        id=job.id,
        rule_id=job.rule_id,
        rule_revision=job.rule_revision,
        rule_name=job.rule_name,
        type=job.type,
        rollback_of_job_id=job.rollback_of_job_id,
        rollback_job_id=session.scalar(
            select(Job.id).where(Job.rollback_of_job_id == job.id).order_by(Job.id.desc())
        ),
        rollback_counts=RollbackCounts(
            selected=job.total_count,
            restored=counts[TargetStatus.SUCCEEDED],
            conflicted=counts[TargetStatus.CONFLICT],
            skipped=job.total_count - remaining
            - counts[TargetStatus.SUCCEEDED] - counts[TargetStatus.CONFLICT],
        ) if job.type == JobType.ROLLBACK else None,
        title=job.title,
        status=job.status,
        total=job.total_count,
        processed=job.total_count - remaining,
        counts=counts,
        source_kind=job.source_kind,
        dataset_query=json.loads(job.filterset_json) if job.filterset_json else None,
        operations=json.loads(job.transformation_json) if job.transformation_json else [],
        preview=json.loads(job.preview_summary_json) if job.preview_summary_json else None,
        created_at=job.created_at,
        started_at=job.started_at,
        finished_at=job.finished_at,
        retry_of_job_id=job.retry_of_job_id,
        retry_job_id=session.scalar(
            select(Job.id).where(Job.retry_of_job_id == job.id).order_by(Job.id.desc()).limit(1)
        ),
        retryable=session.scalar(
            select(func.count()).select_from(retryable_targets(job).subquery())
        ) or 0 if any(counts[s] for s in RETRYABLE_TARGETS) else 0,
        interrupted_by=job.error if job.status == JobStatus.INTERRUPTED else None,
        restorable=session.scalar(
            select(func.count()).select_from(trashed_operations(job.id).subquery())
        ) or 0 if job.type == JobType.TRASH else 0,
        resumable=(
            job.type not in IMMEDIATE_JOBS
            and job.status in RESUMABLE_JOBS
            and counts[TargetStatus.PENDING] > 0
        ),
        # Over before anyone could interrupt it.
        pausable=job.type not in IMMEDIATE_JOBS and job.status in PAUSABLE_JOBS,
        stoppable=job.type not in IMMEDIATE_JOBS and job.status in STOPPABLE_JOBS,
        schedule_id=session.scalar(
            select(RuleSchedule.id)
            .join(ScheduleRun, ScheduleRun.schedule_id == RuleSchedule.id)
            .where(ScheduleRun.job_id == job.id)
        ) if job.rule_id is not None else None,
    )


def retryable_targets(job: Job) -> Select[int]:
    """Failed or conflicting documents that no later retry has taken over.

    Uncertain writes are never here. A document a retry handled belongs to that
    retry: repeating it from the original could apply a template twice.
    """
    closed = job.type == JobType.TRANSFORM and JobStatus(job.status).is_terminal
    retried = (
        select(JobTarget.document_id)
        .join(Job, Job.id == JobTarget.job_id)
        .where(Job.retry_of_job_id == job.id, JobTarget.status != TargetStatus.CANCELLED)
    )
    return (
        select(JobTarget.document_id)
        .where(
            JobTarget.job_id == job.id,
            JobTarget.status.in_(RETRYABLE_TARGETS if closed else ()),
            JobTarget.preview_json.is_not(None),
            JobTarget.document_id.not_in(retried),
        )
        .order_by(JobTarget.position)
    )


def trashed_operations(job_id: int) -> Select[JobOperation]:
    """What this job moved to the trash, or may have, and that is not back yet."""
    restoration = aliased(JobOperation)
    return (
        select(JobOperation)
        .where(
            JobOperation.job_id == job_id,
            JobOperation.status.in_((OperationStatus.SUCCEEDED, OperationStatus.AMBIGUOUS)),
            ~select(restoration.id).where(
                restoration.rollback_of_operation_id == JobOperation.id,
                restoration.status.in_(
                    (OperationStatus.SUCCEEDED, OperationStatus.SKIPPED_UNCHANGED)
                ),
            ).exists(),
        )
        .order_by(JobOperation.id)
    )


def job_view(job_id: int, owner_id: int | object | None = UNSCOPED_OWNER) -> JobView:
    with session_scope() as session:
        return _view(session, require_job(session, job_id, owner_id))


def rollback_page(
    job_id: int, page: int, page_size: int,
    owner_id: int | object | None = UNSCOPED_OWNER,
) -> HistoryPage[JobView]:
    _pagination(page, page_size, 0)
    with session_scope() as session:
        require_job(session, job_id, owner_id)
        query = select(Job).where(Job.rollback_of_job_id == job_id)
        total = session.scalar(select(func.count()).select_from(query.subquery())) or 0
        rows = session.scalars(
            query.order_by(Job.id.desc()).offset((page - 1) * page_size).limit(page_size)
        ).all()
        return HistoryPage[JobView](
            items=[_view(session, row) for row in rows],
            **_pagination(page, page_size, total),
        )


def _pagination(page: int, page_size: int, total: int) -> dict[str, int]:
    if page < 1 or page_size not in (25, 50, 100, 250):
        raise limit("History requires positive pages and page_size 25, 50, 100 or 250.")
    return {
        "page": page,
        "page_size": page_size,
        "total": total,
        "page_count": (total + page_size - 1) // page_size,
    }


def job_page(
    page: int, page_size: int, owner_id: int | object | None = UNSCOPED_OWNER,
    scope: JobScope = "all", state: JobState = "all",
) -> HistoryPage[JobView]:
    with session_scope() as session:
        condition = true() if owner_id is UNSCOPED_OWNER else Job.owner_id == owner_id
        if scope != "all":
            edits = select(Job.id).where(Job.type == JobType.EDIT)
            # Restoring an edit belongs with edits.
            is_edit = (Job.type == JobType.EDIT) | func.coalesce(
                Job.rollback_of_job_id.in_(edits), False
            )
            condition = condition & (is_edit if scope == "edits" else ~is_edit)
        if state != "all":
            # Paused and interrupted Jobs still expect something: not finished.
            active = Job.status.in_(UNFINISHED_JOBS)
            condition = condition & (active if state == "active" else ~active)
        total = session.scalar(select(func.count()).select_from(Job).where(condition)) or 0
        pagination = _pagination(page, page_size, total)
        jobs = session.scalars(
            select(Job)
            .where(condition)
            .order_by(Job.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
        return HistoryPage(items=[_view(session, job) for job in jobs], **pagination)


def target_page(
    job_id: int,
    page: int,
    page_size: int,
    status: TargetStatus | None,
    owner_id: int | object | None = UNSCOPED_OWNER,
) -> HistoryPage[TargetView]:
    with session_scope() as session:
        require_job(session, job_id, owner_id)
        condition = JobTarget.job_id == job_id
        if status is not None:
            condition = condition & (JobTarget.status == status)
        total = session.scalar(select(func.count()).select_from(JobTarget).where(condition)) or 0
        pagination = _pagination(page, page_size, total)
        targets = session.scalars(
            select(JobTarget)
            .where(condition)
            .order_by(JobTarget.position)
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
        return HistoryPage(
            items=[
                TargetView(
                    document_id=t.document_id,
                    position=t.position,
                    title=json.loads(t.preview_json).get("title") if t.preview_json else None,
                    excluded_operations=(
                        json.loads(t.preview_json).get("excluded_operations", {})
                        if t.preview_json else {}
                    ),
                    status=t.status,
                    error=t.error,
                    http_status=t.http_status,
                    attempts=t.attempts,
                    started_at=t.started_at,
                    finished_at=t.finished_at,
                )
                for t in targets
            ],
            **pagination,
        )


def operation_page(
    job_id: int,
    page: int,
    page_size: int,
    document_id: int | None,
    owner_id: int | object | None = UNSCOPED_OWNER,
) -> HistoryPage[OperationView]:
    with session_scope() as session:
        require_job(session, job_id, owner_id)
        condition = JobOperation.job_id == job_id
        if document_id is not None:
            condition = condition & (JobOperation.document_id == document_id)
        total = session.scalar(select(func.count()).select_from(JobOperation).where(condition)) or 0
        pagination = _pagination(page, page_size, total)
        operations = session.scalars(
            select(JobOperation)
            .where(condition)
            .order_by(JobOperation.id)
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
        return HistoryPage(
            items=[
                OperationView(
                    id=o.id,
                    rollback_of_operation_id=o.rollback_of_operation_id,
                    document_id=o.document_id,
                    field_kind=o.field_kind,
                    field_key=o.field_key,
                    status=o.status,
                    before=field_value(o.before_value_json),
                    intended=field_value(o.intended_value_json),
                    written=field_value(o.written_value_json),
                    rollback_candidate=rollback_candidate(o),
                    error=o.error,
                    http_status=o.http_status,
                    attempts=o.attempts,
                    started_at=o.started_at,
                    finished_at=o.finished_at,
                )
                for o in operations
            ],
            **pagination,
        )
