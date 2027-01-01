"""An Inspector edit is a Job of one document, run while its caller waits.

It takes the same path as any other write: durable intent before the request,
one PATCH, read back, and a proven or uncertain outcome. See ADR-0022.
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy import text

from paperwrench.db.base import utcnow
from paperwrench.db.models import FieldKind
from paperwrench.db.models import Job
from paperwrench.db.models import JobOperation
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobTarget
from paperwrench.db.models import JobType
from paperwrench.db.models import OperationStatus
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperlessForbiddenError
from paperwrench.errors import PaperWrenchError
from paperwrench.filters.model import CustomFieldRef
from paperwrench.inspector import EditRequest
from paperwrench.inspector import edit_specification
from paperwrench.jobs.engine import JobEngine
from paperwrench.jobs.engine import Outcome
from paperwrench.jobs.model import DocumentHistoryEntry
from paperwrench.jobs.model import HistoryPage
from paperwrench.jobs.model import RestorationState
from paperwrench.jobs.rollback import blocked_operations
from paperwrench.jobs.store import _pagination
from paperwrench.jobs.store import encoded
from paperwrench.jobs.store import field_value
from paperwrench.jobs.store import rollback_candidate
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessConflictError
from paperwrench.paperless.errors import PaperlessNotFoundError
from paperwrench.paperless.errors import PaperlessValidationError
from paperwrench.paperless.models import Document
from paperwrench.paperless.mutations import revision
from paperwrench.previews.model import PreviewRow
from paperwrench.previews.service import _row
from paperwrench.transformations.model import ResultStatus
from paperwrench.transformations.model import Transformation

#: Nothing was written and nothing went wrong: not part of a document's story.
_SILENT = (OperationStatus.SKIPPED_UNCHANGED, OperationStatus.CANCELLED)


@dataclass
class EditResult:
    job_id: int
    before: Document
    written: Document


async def edit_document(
    document_id: int,
    request: EditRequest,
    client: PaperlessClient,
    registry: MetadataRegistry,
    worker: JobEngine,
    owner_id: int,
    source_kind: str = "ids",
) -> EditResult:
    """Apply one reviewed edit, recorded before it is sent. Never retried."""
    worker.check_available()
    spec = await edit_specification(document_id, request, client, registry)
    current = await client.get_document(document_id)
    if current.id != document_id:
        raise PaperlessConflictError("Paperless returned a different document ID.")
    if current.deleted_at is not None:
        raise PaperlessNotFoundError("Document has been deleted or moved to trash.")
    if current.user_can_change is not True:
        raise PaperlessForbiddenError("This document is not confirmed editable.", status_code=403)
    if revision(current) != request.expected_revision:
        raise PaperlessConflictError(
            "Document changed since it was opened; reload and review before saving.",
            details={"document_id": document_id, "phase": "before_write"},
        )
    fields = {field.id: field for field in await registry.all_custom_fields()}
    row = _row(current, spec, fields)
    if row.status == ResultStatus.ERROR:
        raise PaperlessValidationError("The edit is not valid for this document.")
    job_id = _record(
        row, spec, worker.instance_id, owner_id, request.acknowledge_external_race, source_kind
    )
    outcome = await worker.execute_now(job_id, owner_id, document_id, client, registry)
    if outcome.status == TargetStatus.SUCCEEDED and outcome.result is not None:
        return EditResult(job_id, outcome.result.before, outcome.result.written)
    if outcome.status == TargetStatus.UNCHANGED:
        return EditResult(job_id, current, current)
    raise failure(job_id, outcome)


def failure(job_id: int, outcome: Outcome) -> Exception:
    """Why an edit did not succeed, or that nobody can tell."""
    if outcome.status != TargetStatus.AMBIGUOUS and outcome.error is not None:
        return outcome.error
    return PaperWrenchError(
        "The edit may have reached Paperless; review the document before editing again.",
        status_code=502,
        code=ErrorCode.EDIT_UNCERTAIN,
        params={"job_id": job_id},
    )


def _record(
    row: PreviewRow, spec: Transformation, instance_id: str, owner_id: int, race: bool,
    source_kind: str,
) -> int:
    """Store the edit with its target already claimed, so no worker takes it."""
    with session_scope() as session:
        session.execute(text("BEGIN IMMEDIATE"))
        now = utcnow()
        job = Job(
            owner_id=owner_id,
            type=JobType.EDIT,
            status=JobStatus.RUNNING,
            title="Inspector edit",
            source_kind=source_kind,
            transformation_json=encoded([o.model_dump(mode="json") for o in spec.operations]),
            acknowledge_external_race=race,
            total_count=1,
            started_at=now,
            heartbeat_at=now,
        )
        session.add(job)
        session.flush()
        session.add(
            JobTarget(
                job_id=job.id,
                document_id=row.document_id,
                position=0,
                preview_json=row.model_dump_json(),
                status=TargetStatus.READING,
                execution_owner=instance_id,
                started_at=now,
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
                        change.intended.model_dump_json() if change.intended is not None else None
                    ),
                )
            )
        return job.id


def _restoration(
    operation: JobOperation, job: Job, blocked: dict[int, str]
) -> RestorationState:
    if (
        job.type in (JobType.ROLLBACK, JobType.TRASH, JobType.RESTORE)
        or not JobStatus(job.status).is_terminal
        or not rollback_candidate(operation)
    ):
        return "none"
    states: dict[str, RestorationState] = {
        "ALREADY_RESTORED": "restored",
        "MANUAL_REVIEW": "manual_review",
        "ROLLBACK_IN_PROGRESS": "in_progress",
    }
    return states[blocked[operation.id]] if operation.id in blocked else "available"


def document_history(
    document_id: int, page: int, page_size: int, owner_id: int
) -> HistoryPage[DocumentHistoryEntry]:
    """What this account did to one document through PaperWrench, newest first."""
    _pagination(page, page_size, 0)
    with session_scope() as session:
        query = (
            select(JobOperation, Job)
            .join(Job, Job.id == JobOperation.job_id)
            .where(
                JobOperation.document_id == document_id,
                Job.owner_id == owner_id,
                JobOperation.status.not_in(_SILENT),
            )
        )
        total = session.scalar(select(func.count()).select_from(query.subquery())) or 0
        rows = session.execute(
            query.order_by(JobOperation.id.desc()).offset((page - 1) * page_size).limit(page_size)
        ).all()
        blocked = blocked_operations(session, [operation.id for operation, _ in rows])
        return HistoryPage[DocumentHistoryEntry](
            items=[
                DocumentHistoryEntry(
                    id=operation.id,
                    job_id=job.id,
                    job_type=job.type,
                    job_title=job.title,
                    field_key=operation.field_key,
                    status=operation.status,
                    before=field_value(operation.before_value_json),
                    intended=field_value(operation.intended_value_json),
                    written=field_value(operation.written_value_json),
                    error=operation.error,
                    http_status=operation.http_status,
                    at=operation.finished_at or operation.started_at or job.created_at,
                    restoration=_restoration(operation, job, blocked),
                )
                for operation, job in rows
            ],
            **_pagination(page, page_size, total),
        )
