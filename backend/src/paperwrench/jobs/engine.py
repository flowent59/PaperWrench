"""Fixed-size in-process worker pool. SQLite is the queue and the evidence."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from dataclasses import field
from datetime import datetime
from time import monotonic
from typing import Any
from typing import Literal

from sqlalchemy import select
from sqlalchemy import text
from sqlalchemy import update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from paperwrench.config import Settings
from paperwrench.db.base import utcnow
from paperwrench.db.lock import STALE_AFTER
from paperwrench.db.models import IMMEDIATE_JOBS
from paperwrench.db.models import UNFINISHED_JOBS
from paperwrench.db.models import Job
from paperwrench.db.models import JobOperation
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobTarget
from paperwrench.db.models import JobType
from paperwrench.db.models import OperationStatus
from paperwrench.db.models import RuntimeLock
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperlessForbiddenError
from paperwrench.errors import PaperWrenchError
from paperwrench.filters.model import CustomFieldRef
from paperwrench.inspector import catalog_revision
from paperwrench.jobs.store import ACTIVE_TARGETS
from paperwrench.jobs.store import IN_FLIGHT_TARGETS
from paperwrench.jobs.store import RESUMABLE_JOBS
from paperwrench.jobs.store import TARGET_OUTCOMES
from paperwrench.jobs.store import encoded
from paperwrench.jobs.store import require_job
from paperwrench.jobs.store import settle
from paperwrench.logging import get_logger
from paperwrench.notifications.events import job_event
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessConflictError
from paperwrench.paperless.errors import PaperlessNotFoundError
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.paperless.models import MetadataKind
from paperwrench.paperless.mutations import MutationPlan
from paperwrench.paperless.mutations import MutationResult
from paperwrench.paperless.mutations import revision
from paperwrench.previews.model import PreviewRow
from paperwrench.transformations import evaluate
from paperwrench.transformations.engine import ReferenceNames
from paperwrench.transformations.model import FieldValue
from paperwrench.transformations.model import ProposedChange
from paperwrench.transformations.model import ResultStatus
from paperwrench.transformations.model import Transformation
from paperwrench.transformations.names import reference_names

logger = get_logger(__name__)


#: The connection is at fault, not the document: every other target would fail
#: the same way, so the job waits for its owner instead.
SUSPENDING = frozenset({
    ErrorCode.PAPERLESS_UNREACHABLE,
    ErrorCode.PAPERLESS_UNAUTHORIZED,
    ErrorCode.PAPERLESS_NOT_CONFIGURED,
    ErrorCode.AUTH_REQUIRED,
})
#: A proxy answering for a stopped Paperless, or a server refusing more requests.
UNAVAILABLE_STATUS = (429, 502, 503, 504)

#: Targets of a running job share the custom field definitions this long.
DEFINITIONS_SECONDS = 5.0

RETRY_SECONDS = 1.0
MAX_RETRY_SECONDS = 30.0

EngineState = Literal["ok", "recovering", "stopped"]


class OwnershipLost(Exception):
    pass


class OwnershipStale(OwnershipLost):
    """The lock is still ours but its heartbeat is late. The next one repairs it."""


class StorageFault(Exception):
    """SQLite refused a job transition. The worker retries it, never the document."""

    def __init__(self, *, sent: bool) -> None:
        super().__init__("Job state could not be stored.")
        self.sent = sent


class Held(Exception):
    """A pause or stop arrived before this target was sent."""


@dataclass
class Outcome:
    """How one target ended, for a caller waiting on it."""

    status: TargetStatus
    result: MutationResult | None = None
    error: Exception | None = None


@dataclass
class _Definitions:
    read_at: float
    fields: dict[int, CustomField] | None = None
    names: ReferenceNames = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


#: Jobs a restart leaves with work to settle.
RECOVERED_JOBS = (JobStatus.INTERRUPTED, JobStatus.PAUSING, JobStatus.STOPPING)


def suspension_cause(exc: Exception) -> str | None:
    """Why this failure concerns the whole job, or None when it is the document's own."""
    if not isinstance(exc, PaperWrenchError):
        return None
    if exc.code in SUSPENDING:
        return str(exc.code)
    if (exc.details or {}).get("upstream_status") in UNAVAILABLE_STATUS:
        return str(ErrorCode.PAPERLESS_UNREACHABLE)
    return None


def classify(
    exc: Exception, *, sent: bool, acknowledged: bool
) -> tuple[TargetStatus, str, int | None]:
    """How a failure is recorded: outcome, code and HTTP status."""
    code = str(exc.code) if isinstance(exc, PaperWrenchError) else "INTERNAL_FAILURE"
    upstream = (
        (exc.details or {}).get("upstream_status") if isinstance(exc, PaperWrenchError) else None
    )
    definite = upstream in (400, 401, 403, 404, 409, 422, 429)
    if sent and (acknowledged or not definite):
        status = TargetStatus.AMBIGUOUS
    elif isinstance(exc, PaperlessForbiddenError):
        status = TargetStatus.PERMISSION
    elif isinstance(exc, PaperlessNotFoundError):
        status = TargetStatus.MISSING
    elif isinstance(exc, PaperlessConflictError):
        status = TargetStatus.CONFLICT
    else:
        status = TargetStatus.FAILED
    return status, code, upstream


def equal(left: FieldValue | None, right: FieldValue | None) -> bool:
    # Canonical JSON preserves false/0 and exact monetary strings.
    return encoded(left.model_dump(mode="json") if left else None) == encoded(
        right.model_dump(mode="json") if right else None
    )


def recover() -> None:
    """Boot never writes upstream. A durable send marker is never replayed."""
    with session_scope() as session:
        uncertain = select(JobTarget.document_id).where(
            JobTarget.job_id == JobOperation.job_id, JobTarget.status == TargetStatus.WRITING
        )
        session.execute(
            update(JobOperation)
            .where(
                JobOperation.document_id.in_(uncertain),
                JobOperation.status == OperationStatus.PENDING,
            )
            .values(
                status=OperationStatus.AMBIGUOUS, error="PROCESS_INTERRUPTED", finished_at=utcnow()
            ),
            execution_options={"synchronize_session": False},
        )
        session.execute(
            update(JobTarget)
            .where(JobTarget.status == TargetStatus.WRITING)
            .values(
                status=TargetStatus.AMBIGUOUS,
                error="PROCESS_INTERRUPTED",
                finished_at=utcnow(),
                execution_owner=None,
            )
        )
        session.execute(
            update(JobTarget)
            .where(JobTarget.status == TargetStatus.READING)
            .values(
                status=TargetStatus.PENDING,
                execution_owner=None,
            )
        )
        # Nobody is waiting for these any more: close them instead of offering
        # to send them later.
        session.execute(
            update(Job)
            .where(Job.type.in_(IMMEDIATE_JOBS), Job.status.in_(UNFINISHED_JOBS))
            .values(status=JobStatus.STOPPING)
        )
        session.execute(
            update(Job)
            .where(Job.status.in_((JobStatus.PENDING, JobStatus.RUNNING)))
            .values(status=JobStatus.INTERRUPTED)
        )
        # Clear attempt ownership for the recovered Job, including completed
        # targets. An old scheduler may still wake after the new one resumes.
        session.execute(
            update(JobTarget)
            .where(
                JobTarget.job_id.in_(
                    select(Job.id).where(Job.status.in_((*RECOVERED_JOBS, JobStatus.PAUSED)))
                ),
                JobTarget.execution_owner.is_not(None),
            )
            .values(execution_owner=None),
            execution_options={"synchronize_session": False},
        )
        last = 0
        while True:
            ids = session.scalars(
                select(Job.id)
                .where(Job.id > last, Job.status.in_(RECOVERED_JOBS))
                .order_by(Job.id)
                .limit(100)
            ).all()
            if not ids:
                break
            for job_id in ids:
                settle(session, job_id)
            last = ids[-1]


class JobEngine:
    def __init__(
        self,
        client: PaperlessClient | None,
        registry: MetadataRegistry | None,
        settings: Settings,
        instance_id: str,
    ) -> None:
        self.client = client
        self.registry = registry
        self.settings = settings
        self.instance_id = instance_id
        self._credentials: dict[int, tuple[int, PaperlessClient, MetadataRegistry]] = {}
        self.owned_clients: dict[int, PaperlessClient] = {}
        self.stopped = False
        self.wake = asyncio.Event()
        self.workers: list[asyncio.Task[None]] = []
        self._definitions: dict[int, _Definitions] = {}
        self._faulted = False
        #: Targets a coroutine of this process is handling right now.
        self._active: set[tuple[int, int]] = set()
        #: One removal or restoration at a time: two people tidying the same
        #: duplicates must not each remove what the other one keeps.
        self.trash_lock = asyncio.Lock()
        #: Outcomes SQLite refused, kept in order until it accepts them.
        self._unsaved: list[Callable[[], None]] = []

    @property
    def state(self) -> EngineState:
        if self.stopped or any(worker.done() for worker in self.workers):
            return "stopped"
        return "recovering" if self._faulted else "ok"

    def bind(
        self,
        job_id: int,
        owner_id: int,
        client: PaperlessClient,
        registry: MetadataRegistry,
    ) -> None:
        """Attach an active server-side credential to a durable job.

        The binding is deliberately not persisted. After restart, jobs remain
        interrupted until their owner authenticates and explicitly resumes.
        """
        with session_scope() as session:
            require_job(session, job_id, owner_id)
        self._credentials[job_id] = (owner_id, client, registry)

    def _credential_for(
        self, job_id: int
    ) -> tuple[int | None, PaperlessClient, MetadataRegistry]:
        credential = self._credentials.get(job_id)
        if credential is not None:
            return credential
        if self.client is not None and self.registry is not None:
            return None, self.client, self.registry
        raise PaperWrenchError(
            "The job owner must sign in before this job can run.",
            status_code=409,
            code=ErrorCode.AUTH_REQUIRED,
        )

    def start(self) -> None:
        self.workers = [
            asyncio.create_task(self._worker()) for _ in range(self.settings.max_concurrency)
        ]

    def stop_scheduling(self) -> None:
        self.stopped = True
        self.wake.set()
        with session_scope() as session:
            session.execute(text("BEGIN IMMEDIATE"))
            lock = session.get(RuntimeLock, 1)
            condition: ColumnElement[bool] = Job.status.in_((JobStatus.PENDING, JobStatus.RUNNING))
            if lock is None or lock.instance_id != self.instance_id:
                condition = condition & Job.id.in_(
                    select(JobTarget.job_id).where(
                        JobTarget.execution_owner == self.instance_id,
                    )
                )
            session.execute(update(Job).where(condition).values(status=JobStatus.INTERRUPTED))

    def ensure_owner(self, session: Session) -> None:
        lock = session.get(RuntimeLock, 1)
        if (
            self.stopped
            or lock is None
            or lock.instance_id != self.instance_id
        ):
            self.stopped = True
            raise OwnershipLost
        if utcnow() - lock.heartbeat_at > STALE_AFTER:
            raise OwnershipStale

    def check_available(self) -> None:
        try:
            with session_scope() as session:
                self.ensure_owner(session)
        except OwnershipLost as exc:
            raise PaperWrenchError(
                "Runtime ownership is unavailable; restart before applying.",
                status_code=503,
                code=ErrorCode.SINGLE_INSTANCE_VIOLATION,
            ) from exc

    def resume(self, job_id: int, owner_id: int | None = None) -> None:
        self.check_available()
        with session_scope() as session:
            session.execute(text("BEGIN IMMEDIATE"))
            self.ensure_owner(session)
            job = require_job(session, job_id, owner_id)
            if job.status in (JobStatus.PENDING, JobStatus.RUNNING):
                return
            pending = session.scalar(
                select(JobTarget.document_id)
                .where(JobTarget.job_id == job_id, JobTarget.status == TargetStatus.PENDING)
                .limit(1)
            )
            if (
                job.type in IMMEDIATE_JOBS
                or job.status not in RESUMABLE_JOBS
                or pending is None
            ):
                raise PaperWrenchError(
                    "Only paused or interrupted Jobs with unsent targets can resume.",
                    status_code=409,
                    code=ErrorCode.JOB_NOT_RESUMABLE,
                )
            job.status = JobStatus.PENDING
            job.error = None
            job.finished_at = None
        self.wake.set()

    def _claim(self) -> tuple[int, int] | None:
        with session_scope() as session:
            session.execute(text("BEGIN IMMEDIATE"))
            self.ensure_owner(session)
            query = (
                select(JobTarget)
                .join(Job)
                .where(
                    Job.status.in_((JobStatus.PENDING, JobStatus.RUNNING)),
                    JobTarget.status == TargetStatus.PENDING,
                    # Their own request sends them, in order.
                    Job.type.not_in(IMMEDIATE_JOBS),
                )
                .order_by(Job.id, JobTarget.position)
            )
            if self.client is None:
                if not self._credentials:
                    return None
                query = query.where(Job.id.in_(tuple(self._credentials)))
            target = session.scalar(query.limit(1))
            if target is None:
                return None
            target.status = TargetStatus.READING
            target.execution_owner = self.instance_id
            target.started_at = utcnow()
            job = require_job(session, target.job_id)
            job.status = JobStatus.RUNNING
            job.started_at = job.started_at or utcnow()
            job.heartbeat_at = utcnow()
            return target.job_id, target.document_id

    async def _worker(self) -> None:
        delay = RETRY_SECONDS
        while not self.stopped:
            try:
                if self._faulted:
                    self._repair()
                target = self._claim()
                if target is None:
                    self.wake.clear()
                    await self.wake.wait()
                    continue
                await self.execute(*target)
                delay = RETRY_SECONDS
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                if isinstance(exc, OwnershipLost) and not isinstance(exc, OwnershipStale):
                    # Another instance may be writing: never come back from this.
                    self.stop_after_loss()
                    return
                # A locked or full database must not end the pool for good. No raw
                # upstream or SQL exception values in durable history/logs.
                self._faulted = True
                if self.state == "stopped":
                    return
                logger.error("job_worker_retrying", reason="internal_failure", delay=delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, MAX_RETRY_SECONDS)

    def stop_after_loss(self) -> None:
        self.stopped = True
        try:
            self.stop_scheduling()
        except SQLAlchemyError:
            logger.error("job_interruption_not_stored", reason="internal_failure")

    def _repair(self) -> None:
        """Store what SQLite refused, then settle targets nobody handles any more.

        Unsent ones go back to the queue. One that may have been sent is uncertain
        and is never sent again.
        """
        with session_scope() as session:
            self.ensure_owner(session)
        while self._unsaved:
            self._unsaved[0]()
            self._unsaved.pop(0)
        with session_scope() as session:
            orphans = [
                (job_id, document_id, status)
                for job_id, document_id, status in session.execute(
                    select(JobTarget.job_id, JobTarget.document_id, JobTarget.status).where(
                        JobTarget.execution_owner == self.instance_id,
                        JobTarget.status.in_(IN_FLIGHT_TARGETS),
                    )
                )
                if (job_id, document_id) not in self._active
            ]
        for job_id, document_id, status in orphans:
            if status == TargetStatus.WRITING:
                self._store(
                    job_id, document_id, TargetStatus.AMBIGUOUS, error="PROCESS_INTERRUPTED"
                )
            else:
                self._release_unsent(job_id, document_id, interrupt=False)
        self._faulted = False
        logger.info("job_engine_recovered", settled_targets=len(orphans))
        self.wake.set()

    async def release_finished_clients(self) -> None:
        if not self.owned_clients:
            return
        with session_scope() as db:
            active = set(db.scalars(select(Job.id).where(
                Job.id.in_(self.owned_clients.keys()),
                Job.status.in_((
                    JobStatus.RUNNING, JobStatus.PENDING, JobStatus.PAUSING, JobStatus.STOPPING,
                )),
            )))
        # An interrupted job may still be finishing a request with this client.
        active |= {job_id for job_id, _ in self._active}
        for job_id in self.owned_clients.keys() - active:
            client = self.owned_clients.pop(job_id)
            binding = self._credentials.get(job_id)
            if binding and binding[1] is client:
                self._credentials.pop(job_id)
            await client.invalidate_credentials()

    async def close(self) -> None:
        self.stop_after_loss()
        for worker in self.workers:
            worker.cancel()
        await asyncio.gather(*self.workers, return_exceptions=True)
        for client in self.owned_clients.values():
            await client.invalidate_credentials()
        self.owned_clients.clear()

    def _finish(
        self,
        job_id: int,
        document_id: int,
        status: TargetStatus,
        *,
        error: str | None = None,
        http_status: int | None = None,
        written: dict[str, FieldValue] | None = None,
        suspend: str | None = None,
    ) -> None:
        """Record an outcome now, or as soon as SQLite accepts it again."""
        def store() -> None:
            self._store(
                job_id, document_id, status, error=error, http_status=http_status,
                written=written, suspend=suspend,
            )

        try:
            store()
        except SQLAlchemyError as exc:
            self._unsaved.append(store)
            self._faulted = True
            self.wake.set()
            raise StorageFault(sent=True) from exc

    def _store(
        self,
        job_id: int,
        document_id: int,
        status: TargetStatus,
        *,
        error: str | None = None,
        http_status: int | None = None,
        written: dict[str, FieldValue] | None = None,
        suspend: str | None = None,
    ) -> None:
        with session_scope() as session:
            session.execute(text("BEGIN IMMEDIATE"))
            target = session.get(JobTarget, (job_id, document_id))
            assert target is not None
            # A new runtime may have recovered this target while HTTP was in flight.
            if target.execution_owner != self.instance_id or target.status not in ACTIVE_TARGETS:
                return
            target.status, target.error, target.http_status = status, error, http_status
            target.finished_at = utcnow()
            job = require_job(session, job_id)
            before = job.status
            job.heartbeat_at = utcnow()
            if suspend is not None:
                self._interrupt(job, suspend)
            operations = session.scalars(
                select(JobOperation).where(
                    JobOperation.job_id == job_id,
                    JobOperation.document_id == document_id,
                    JobOperation.status == OperationStatus.PENDING,
                )
            )
            for operation in operations:
                operation.status = TARGET_OUTCOMES[status]
                operation.error, operation.http_status = error, http_status
                operation.finished_at = target.finished_at
                if written is not None:
                    operation.written_value_json = written[operation.field_key].model_dump_json()
            self._settle(session, job_id, before)
        self.wake.set()

    def _before(
        self,
        job_id: int,
        current: Document,
        changes: list[ProposedChange],
        *,
        send: bool,
        client: PaperlessClient,
    ) -> None:
        with session_scope() as session:
            session.execute(text("BEGIN IMMEDIATE"))
            self.ensure_owner(session)
            target = session.get(JobTarget, (job_id, current.id))
            assert target is not None
            if target.execution_owner != self.instance_id or target.status != TargetStatus.READING:
                raise OwnershipLost
            job = require_job(session, job_id)
            if send and job.status in (JobStatus.PAUSING, JobStatus.STOPPING):
                raise Held
            target.before_custom_fields_json = encoded(
                [field.model_dump(mode="json") for field in current.custom_fields]
            )
            job.paperless_api_version = self.settings.paperless_api_version
            job.paperless_server_version = client.paperless_version
            if send:
                target.status = TargetStatus.WRITING
                target.attempts += 1
            by_key = {change.field.key: change for change in changes}
            for operation in session.scalars(
                select(JobOperation).where(
                    JobOperation.job_id == job_id, JobOperation.document_id == current.id
                )
            ):
                change = by_key[operation.field_key]
                operation.before_value_json = change.before.model_dump_json()
                operation.source_modified = (
                    datetime.fromisoformat(current.modified) if current.modified else None
                )
                operation.started_at = utcnow()
                if equal(change.before, change.intended):
                    operation.status = OperationStatus.SKIPPED_UNCHANGED
                    operation.finished_at = utcnow()
                elif send:
                    operation.attempts += 1

    @staticmethod
    def _interrupt(job: Job, cause: str | None) -> None:
        """Leave unsent targets waiting for the owner. A pause or stop request wins."""
        if job.type not in IMMEDIATE_JOBS and job.status in (JobStatus.PENDING, JobStatus.RUNNING):
            job.status = JobStatus.INTERRUPTED
            job.error = cause

    @staticmethod
    def _settle(session: Session, job_id: int, before: JobStatus) -> None:
        """Settle, and tell the owner when the job now waits for them."""
        settle(session, job_id)
        job = require_job(session, job_id)
        if job.status == JobStatus.INTERRUPTED and before != JobStatus.INTERRUPTED:
            job_event(session, job)

    def _release_unsent(
        self, job_id: int, document_id: int, *, interrupt: bool, cause: str | None = None
    ) -> None:
        """Put a claimed target back in the queue: nothing was sent for it."""
        with session_scope() as session:
            session.execute(text("BEGIN IMMEDIATE"))
            target = session.get(JobTarget, (job_id, document_id))
            if target is not None and target.execution_owner == self.instance_id:
                target.status = TargetStatus.PENDING
                target.execution_owner = None
                job = require_job(session, job_id)
                before = job.status
                if job.type in IMMEDIATE_JOBS:
                    job.status = JobStatus.STOPPING
                elif interrupt:
                    self._interrupt(job, cause)
                self._settle(session, job_id, before)

    async def execute_now(
        self, job_id: int, owner_id: int, document_id: int,
        client: PaperlessClient, registry: MetadataRegistry,
    ) -> Outcome:
        """Run one already claimed target for a caller that waits for its outcome."""
        self.bind(job_id, owner_id, client, registry)
        try:
            return await self.execute(job_id, document_id)
        except StorageFault as exc:
            if exc.sent:
                return Outcome(TargetStatus.AMBIGUOUS, error=exc)
            raise PaperWrenchError(
                "PaperWrench could not record this edit; nothing was sent.",
                status_code=503,
                code=ErrorCode.INTERNAL_ERROR,
            ) from exc
        except OwnershipLost as exc:
            if not isinstance(exc, OwnershipStale):
                self.stop_after_loss()
            raise PaperWrenchError(
                "Runtime ownership was lost; restart before writing.",
                status_code=503,
                code=ErrorCode.SINGLE_INSTANCE_VIOLATION,
            ) from exc
        finally:
            self._credentials.pop(job_id, None)

    async def execute(self, job_id: int, document_id: int) -> Outcome:
        self._active.add((job_id, document_id))
        try:
            return await self._execute(job_id, document_id)
        finally:
            self._active.discard((job_id, document_id))

    async def _definitions_for(
        self, job_id: int, registry: MetadataRegistry, spec: Transformation
    ) -> tuple[dict[int, CustomField], ReferenceNames]:
        """Custom fields and quoted names as they are now, shared by nearby targets.

        The first target of a job always reads them, whatever the preview cached.
        """
        now = monotonic()
        for other in [
            key for key, held in self._definitions.items()
            if held.read_at < now - DEFINITIONS_SECONDS and not held.lock.locked()
        ]:
            del self._definitions[other]
        held = self._definitions.setdefault(job_id, _Definitions(read_at=now))
        async with held.lock:
            if held.fields is None or monotonic() - held.read_at > DEFINITIONS_SECONDS:
                await registry.refresh(MetadataKind.CUSTOM_FIELD)
                held.names = await reference_names(spec.operations, registry, refresh=True)
                held.fields = {field.id: field for field in await registry.all_custom_fields()}
                held.read_at = monotonic()
            return held.fields, held.names

    async def _execute(self, job_id: int, document_id: int) -> Outcome:
        sent = False
        acknowledged = False
        edit = False
        try:
            owner_id, client, registry = self._credential_for(job_id)
            with session_scope() as session:
                target = session.get(JobTarget, (job_id, document_id))
                assert target is not None and target.preview_json is not None
                staged = PreviewRow.model_validate_json(target.preview_json)
                job = require_job(session, job_id)
                edit = job.type == JobType.EDIT
                if job.owner_id != owner_id:
                    raise PaperWrenchError(
                        "Job credential ownership changed before execution.",
                        status_code=409,
                        code=ErrorCode.CONFLICT,
                    )
                rollback = job.type == JobType.ROLLBACK
                spec = (
                    staged.rollback_spec
                    if rollback
                    else staged.document_spec
                    if staged.document_spec is not None
                    else Transformation.model_validate(
                        {
                            "targets": {"source": "ids", "document_ids": [document_id]},
                            "operations": json.loads(job.transformation_json or "[]"),
                        }
                    )
                )
                assert spec is not None
                race_ack = job.acknowledge_external_race
            definitions, names = await self._definitions_for(job_id, registry, spec)
            if catalog_revision(list(definitions.values())) != staged.catalog_revision:
                raise PaperlessConflictError("Metadata changed since preview.")

            def prepare(current: Document) -> MutationPlan | None:
                nonlocal sent, acknowledged
                fresh = evaluate(current, spec, definitions, names)
                # Already at the reviewed target is a no-write observation, never
                # a claim that this runtime performed an earlier unknown write.
                if not rollback and all(
                    equal(c.before, p.intended)
                    for c, p in zip(fresh.changes, staged.changes, strict=True)
                ):
                    observed = [
                        c.model_copy(update={"intended": p.intended})
                        for c, p in zip(fresh.changes, staged.changes, strict=True)
                    ]
                    self._before(job_id, current, observed, send=False, client=client)
                    return None
                if (not rollback and revision(current) != staged.observed_revision) or any(
                    c.status == ResultStatus.ERROR
                    or not equal(c.before, p.before)
                    or not equal(c.intended, p.intended)
                    for c, p in zip(fresh.changes, staged.changes, strict=True)
                ):
                    raise PaperlessConflictError("Document changed since preview.")
                core: dict[str, Any] = {}
                updates: list[dict[str, Any]] = []
                removals: list[int] = []
                for change in fresh.changes:
                    if change.status == ResultStatus.UNCHANGED:
                        continue
                    assert change.intended is not None
                    if isinstance(change.field, CustomFieldRef):
                        if change.intended.kind == "absent":
                            removals.append(change.field.field_id)
                        else:
                            updates.append(
                                {"field": change.field.field_id, "value": change.intended.raw}
                            )
                    else:
                        core[change.field.name.value] = change.intended.raw

                def before_send() -> None:
                    nonlocal sent
                    self._before(job_id, current, fresh.changes, send=True, client=client)
                    sent = True

                def after_response() -> None:
                    nonlocal acknowledged
                    acknowledged = True

                return MutationPlan(
                    core=core,
                    custom_updates=updates,
                    remove_custom_fields=removals,
                    acknowledge_external_race=race_ack,
                    before_send=before_send,
                    after_response=after_response,
                    readback=True,
                )

            result = await client.mutate_document_with_plan(document_id, prepare)
            if result is None:
                self._finish(job_id, document_id, TargetStatus.UNCHANGED)
                return Outcome(TargetStatus.UNCHANGED)
            assert result.response is not None
            response_values = evaluate(result.response, spec, definitions, names).changes
            readback_values = evaluate(result.written, spec, definitions, names).changes
            if (
                result.response.id != document_id
                or result.written.id != document_id
                or any(
                    not equal(a.before, b.before)
                    for a, b in zip(response_values, readback_values, strict=True)
                )
            ):
                self._finish(
                    job_id, document_id, TargetStatus.AMBIGUOUS, error="READBACK_DISAGREES"
                )
                return Outcome(TargetStatus.AMBIGUOUS, result)
            self._finish(
                job_id,
                document_id,
                TargetStatus.SUCCEEDED,
                written={c.field.key: c.before for c in readback_values},
            )
            return Outcome(TargetStatus.SUCCEEDED, result)
        except Held:
            self._release_unsent(job_id, document_id, interrupt=False)
            return Outcome(TargetStatus.PENDING)
        except StorageFault:
            raise
        except (asyncio.CancelledError, OwnershipLost) as exc:
            if sent:
                self._finish(
                    job_id, document_id, TargetStatus.AMBIGUOUS, error="PROCESS_INTERRUPTED"
                )
            else:
                self._release_unsent(
                    job_id, document_id, interrupt=not isinstance(exc, OwnershipStale)
                )
            raise
        except SQLAlchemyError as exc:
            # Raised before the request leaves: the target returns to the queue.
            self._faulted = True
            self.wake.set()
            raise StorageFault(sent=sent) from exc
        except Exception as exc:
            cause = suspension_cause(exc)
            if cause is not None and not sent and not edit:
                self._release_unsent(job_id, document_id, interrupt=True, cause=cause)
                logger.warning("job_interrupted", job_id=job_id, cause=cause)
                return Outcome(TargetStatus.PENDING, error=exc)
            status, code, upstream = classify(exc, sent=sent, acknowledged=acknowledged)
            self._finish(
                job_id, document_id, status, error=code, http_status=upstream, suspend=cause
            )
            return Outcome(status, error=exc)

    async def send_now(
        self,
        job_id: int,
        document_id: int,
        client: PaperlessClient,
        *,
        needed: Callable[[], Awaitable[bool]],
        send: Callable[[], Awaitable[None]],
        key: str,
        written: FieldValue,
    ) -> Outcome:
        """Send one request that is not an edit of fields, with the same evidence.

        ``needed`` reads the documents again under the lock of this one: it raises
        to refuse, or answers that nothing is left to do. ``send`` runs once.
        """
        target = (job_id, document_id)
        sent = acknowledged = False
        self._active.add(target)
        try:
            self._start(job_id, document_id, client, TargetStatus.READING)
            async with client.coordinator.hold(document_id):
                if not await needed():
                    self._finish(job_id, document_id, TargetStatus.UNCHANGED)
                    return Outcome(TargetStatus.UNCHANGED)
                self._start(job_id, document_id, client, TargetStatus.WRITING)
                sent = True
                await send()
                acknowledged = True
            self._finish(job_id, document_id, TargetStatus.SUCCEEDED, written={key: written})
            return Outcome(TargetStatus.SUCCEEDED)
        except StorageFault as exc:
            return Outcome(
                TargetStatus.SUCCEEDED if acknowledged else TargetStatus.AMBIGUOUS, error=exc
            )
        except (asyncio.CancelledError, OwnershipLost):
            if sent:
                self._finish(
                    job_id, document_id, TargetStatus.AMBIGUOUS, error="PROCESS_INTERRUPTED"
                )
            else:
                self._release_unsent(job_id, document_id, interrupt=False)
            raise
        except Exception as exc:
            status, code, upstream = classify(exc, sent=sent, acknowledged=acknowledged)
            # An outcome SQLite refuses is kept for later by ``_finish``.
            with suppress(StorageFault):
                self._finish(job_id, document_id, status, error=code, http_status=upstream)
            return Outcome(status, error=exc)
        finally:
            self._active.discard(target)

    def _start(
        self, job_id: int, document_id: int, client: PaperlessClient, status: TargetStatus
    ) -> None:
        """Commit that this target is being read, then that its request is leaving."""
        with session_scope() as session:
            session.execute(text("BEGIN IMMEDIATE"))
            self.ensure_owner(session)
            target = session.get(JobTarget, (job_id, document_id))
            assert target is not None
            reading = status == TargetStatus.READING
            if target.status != (TargetStatus.PENDING if reading else TargetStatus.READING):
                raise OwnershipLost
            target.status = status
            target.execution_owner = self.instance_id
            target.started_at = target.started_at or utcnow()
            job = require_job(session, job_id)
            job.heartbeat_at = utcnow()
            job.paperless_api_version = self.settings.paperless_api_version
            job.paperless_server_version = client.paperless_version
            if not reading:
                target.attempts += 1
                for operation in session.scalars(select(JobOperation).where(
                    JobOperation.job_id == job_id, JobOperation.document_id == document_id
                )):
                    operation.attempts += 1
                    operation.started_at = utcnow()

    def close_unsent(self, job_id: int) -> None:
        """Cancel what an immediate job did not send, now or once SQLite accepts it."""
        def store() -> None:
            with session_scope() as session:
                session.execute(text("BEGIN IMMEDIATE"))
                job = require_job(session, job_id)
                if not JobStatus(job.status).is_terminal:
                    job.status = JobStatus.STOPPING
                    settle(session, job_id)

        try:
            store()
        except SQLAlchemyError:
            self._unsaved.append(store)
            self._faulted = True
            self.wake.set()
