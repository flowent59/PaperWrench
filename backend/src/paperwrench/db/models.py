"""PaperWrench-owned ORM models.

Scope rule (ADR-0001): these tables hold PaperWrench concepts and the audit
trail of PaperWrench's own operations. They never mirror the Paperless library.

The only document data stored is *historical evidence* inside
``job_operations`` - a record of a past state at the moment we acted on it. It
is never read as current truth; it is only ever compared against freshly
fetched values.

Paperless document IDs are stored as plain integers with no foreign keys, so a
deletion in Paperless surfaces as a clean per-operation failure rather than a
corrupt join.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import Boolean
from sqlalchemy import CheckConstraint
from sqlalchemy import ForeignKey
from sqlalchemy import Index
from sqlalchemy import Integer
from sqlalchemy import String
from sqlalchemy import Text
from sqlalchemy import UniqueConstraint
from sqlalchemy.orm import Mapped
from sqlalchemy.orm import mapped_column
from sqlalchemy.orm import relationship

from paperwrench.db.base import Base
from paperwrench.db.base import UtcDateTime
from paperwrench.db.base import utcnow

# ---------------------------------------------------------------------------
# Enumerations
# ---------------------------------------------------------------------------

class PaperlessIdentity(Base):
    """Verified upstream identity bound to an existing local owner key."""

    __tablename__ = "paperless_identities"
    __table_args__ = (UniqueConstraint("paperless_url", "upstream_user_id"),)

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    upstream_user_id: Mapped[int] = mapped_column(Integer)
    paperless_url: Mapped[str] = mapped_column(Text)


class LocalCredential(Base):
    """One recoverable credential per verified Paperless identity (ADR-0019)."""

    __tablename__ = "local_credentials"

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    username: Mapped[str] = mapped_column(String(255), unique=True)
    paperless_url: Mapped[str] = mapped_column(Text)
    password_hash: Mapped[str] = mapped_column(Text)
    encrypted_token: Mapped[str] = mapped_column(Text)



class JobType(StrEnum):
    TRANSFORM = "transform"
    ROLLBACK = "rollback"
    #: One document edited by hand in the Inspector.
    EDIT = "edit"
    #: Copies of a duplicate moved to the Paperless trash, and put back.
    TRASH = "trash"
    RESTORE = "restore"


#: Sent while the person waits. After an interruption they are closed, never sent later.
IMMEDIATE_JOBS = (JobType.EDIT, JobType.TRASH, JobType.RESTORE)


class JobStatus(StrEnum):
    """Execution lifecycle of a job (ADR-0006).

    Rollback is *not* a status: it is expressed relationally via
    ``Job.rollback_of_job_id``, so partial rollbacks are representable.
    """

    PENDING = "pending"
    RUNNING = "running"
    COMPLETED = "completed"
    PARTIAL = "partial"
    FAILED = "failed"
    CANCELLED = "cancelled"
    #: Process died mid-run. Honest, and resumable - better than a job stuck
    #: at RUNNING forever.
    INTERRUPTED = "interrupted"
    #: The owner asked for a pause while requests were in flight. No new target
    #: is taken; the job becomes PAUSED once those requests are settled.
    PAUSING = "pausing"
    PAUSED = "paused"
    #: Unsent targets are already cancelled; requests in flight are finishing.
    STOPPING = "stopping"

    @property
    def is_terminal(self) -> bool:
        return self in {
            JobStatus.COMPLETED,
            JobStatus.PARTIAL,
            JobStatus.FAILED,
            JobStatus.CANCELLED,
        }


#: A document in one of these jobs may still be written by it.
UNFINISHED_JOBS = tuple(status for status in JobStatus if not status.is_terminal)


class OperationStatus(StrEnum):
    """Outcome of a single document/field write."""

    PENDING = "pending"
    AMBIGUOUS = "ambiguous"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    SKIPPED_UNCHANGED = "skipped_unchanged"
    #: The value moved between preview and apply: never overwrite silently
    #: (forward conflict detection).
    SKIPPED_CONFLICT = "skipped_conflict"
    SKIPPED_PERMISSION = "skipped_permission"
    #: Document deleted or moved to trash between preview and apply.
    SKIPPED_MISSING = "skipped_missing"
    #: Never sent: the owner stopped the job first.
    CANCELLED = "cancelled"

    @property
    def is_terminal(self) -> bool:
        return self is not OperationStatus.PENDING


class FieldKind(StrEnum):
    CORE = "core"
    CUSTOM_FIELD = "custom_field"


class TargetStatus(StrEnum):
    PENDING = "pending"
    READING = "reading"
    WRITING = "writing"
    SUCCEEDED = "succeeded"
    UNCHANGED = "unchanged"
    CONFLICT = "conflict"
    PERMISSION = "permission"
    MISSING = "missing"
    FAILED = "failed"
    AMBIGUOUS = "ambiguous"
    CANCELLED = "cancelled"


class CollectionKind(StrEnum):
    STATIC = "static"
    #: Membership is resolved from ``filterset_json`` against Paperless on access.
    DYNAMIC = "dynamic"


# ---------------------------------------------------------------------------
# Settings / runtime
# ---------------------------------------------------------------------------


class AppSettings(Base):
    """Singleton row of user-editable, **non-secret** settings.

    There is deliberately no token column: the Paperless token lives only in
    the environment and is never persisted (ADR-0002).
    """

    __tablename__ = "settings"
    __table_args__ = (CheckConstraint("id = 1", name="singleton"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    default_page_size: Mapped[int] = mapped_column(Integer, default=100, nullable=False)
    max_concurrency: Mapped[int] = mapped_column(Integer, default=4, nullable=False)
    theme: Mapped[str] = mapped_column(String(16), default="system", nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


class UserPreference(Base):
    """Non-secret UI preferences keyed by the stable Paperless user identity."""

    __tablename__ = "user_preferences"
    __table_args__ = (
        CheckConstraint("locale IN ('en', 'fr')", name="locale_supported"),
    )

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    locale: Mapped[str] = mapped_column(String(8), nullable=False, default="en")
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


class HistoryRetention(Base):
    """How long an owner's finished jobs are kept. No row: forever."""

    __tablename__ = "history_retention"

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    days: Mapped[int] = mapped_column(Integer, nullable=False)


class RuntimeLock(Base):
    """Single-instance guard.

    The in-process Job Engine is only safe if exactly one scheduler exists.
    Two Uvicorn workers would race over the same job rows and double-write to
    Paperless. See ADR-0006.
    """

    __tablename__ = "runtime_lock"
    __table_args__ = (CheckConstraint("id = 1", name="singleton"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    instance_id: Mapped[str] = mapped_column(String(64), nullable=False)
    acquired_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    heartbeat_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)


# ---------------------------------------------------------------------------
# Jobs
# ---------------------------------------------------------------------------


class Job(Base):
    """A significant bulk mutation, durable across restarts."""

    __tablename__ = "jobs"
    __table_args__ = (
        Index("ix_jobs_status", "status"),
        Index("ix_jobs_created_at", "created_at"),
        Index("ix_jobs_owner_created", "owner_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: Null only for quarantined v0.1 history. Never exposed to a user.
    owner_id: Mapped[int | None] = mapped_column(Integer, index=True)
    type: Mapped[JobType] = mapped_column(String(32), nullable=False)
    status: Mapped[JobStatus] = mapped_column(
        String(32), default=JobStatus.PENDING, nullable=False
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    rule_id: Mapped[int | None] = mapped_column(Integer, index=True)
    rule_revision: Mapped[int | None] = mapped_column(Integer)
    rule_name: Mapped[str | None] = mapped_column(String(255))

    #: How the dataset was obtained. Kept for History even though execution
    #: uses the snapshot below.
    filterset_json: Mapped[str | None] = mapped_column(Text)
    transformation_json: Mapped[str | None] = mapped_column(Text)

    #: Staging may expire; this identifier intentionally has no preview FK.
    preview_id: Mapped[str | None] = mapped_column(String(32), unique=True, index=True)
    preview_summary_json: Mapped[str | None] = mapped_column(Text)
    source_kind: Mapped[str | None] = mapped_column(String(16))
    acknowledge_external_race: Mapped[bool] = mapped_column(default=False, nullable=False)

    rollback_of_job_id: Mapped[int | None] = mapped_column(
        ForeignKey("jobs.id", ondelete="SET NULL")
    )

    #: The job whose failed documents this one takes again. No FK: it stays true
    #: even once that job is gone.
    retry_of_job_id: Mapped[int | None] = mapped_column(Integer, index=True)

    total_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    succeeded_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    failed_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    skipped_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    #: Which Paperless contract this job was executed against - relevant when
    #: interpreting old history after a Paperless upgrade.
    paperless_api_version: Mapped[int | None] = mapped_column(Integer)
    paperless_server_version: Mapped[str | None] = mapped_column(String(32))

    error: Mapped[str | None] = mapped_column(Text)

    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    #: Liveness proof; a stale heartbeat on a RUNNING job means "possibly
    #: stalled" rather than silently spinning.
    heartbeat_at: Mapped[datetime | None] = mapped_column(UtcDateTime)

    operations: Mapped[list[JobOperation]] = relationship(
        back_populates="job",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )

    @property
    def pending_count(self) -> int:
        return max(
            0,
            self.total_count - self.succeeded_count - self.failed_count - self.skipped_count,
        )


class JobOperation(Base):
    """One document + one field: the finest granularity supporting partial
    failure and per-field rollback.

    Three values are recorded, not two (ADR-0005):

    * ``before_value``   - what was there beforehand.
    * ``intended_value`` - what we asked Paperless to write.
    * ``written_value``  - what Paperless actually confirmed.

    Rollback conflict detection compares the *current* value against
    ``written_value``. Comparing against ``intended_value`` would report
    phantom conflicts on correctly-written documents, because Paperless
    normalises input (monetary currency prefixes, select option IDs, date
    coercion, tag hierarchy).
    """

    __tablename__ = "job_operations"
    __table_args__ = (
        Index("ix_ops_job", "job_id", "status"),
        Index("ix_ops_doc", "document_id"),
        # Audit identity only. The durable target state prevents unsafe replay.
        UniqueConstraint(
            "job_id",
            "document_id",
            "field_kind",
            "field_key",
            name="ops_job_doc_field",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    job_id: Mapped[int] = mapped_column(
        ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False
    )

    #: Paperless document ID. Intentionally no FK - Paperless owns it.
    document_id: Mapped[int] = mapped_column(Integer, nullable=False)
    document_title: Mapped[str | None] = mapped_column(Text)

    field_kind: Mapped[FieldKind] = mapped_column(String(32), nullable=False)
    field_key: Mapped[str] = mapped_column(String(255), nullable=False)

    before_value_json: Mapped[str | None] = mapped_column(Text)
    intended_value_json: Mapped[str | None] = mapped_column(Text)
    written_value_json: Mapped[str | None] = mapped_column(Text)

    #: Full custom-field snapshot taken before the write.
    #:
    #: Safety net for the destructive-PATCH hazard: PATCHing ``custom_fields``
    #: replaces the whole set, so if the read-modify-write rule were ever
    #: violated we can still restore the document. See ADR-0004.
    before_custom_fields_json: Mapped[str | None] = mapped_column(Text)

    #: Document ``modified`` timestamp at preview time, for forward conflict
    #: detection between Preview and Apply.
    source_modified: Mapped[datetime | None] = mapped_column(UtcDateTime)

    status: Mapped[OperationStatus] = mapped_column(
        String(32), default=OperationStatus.PENDING, nullable=False
    )
    error: Mapped[str | None] = mapped_column(Text)
    http_status: Mapped[int | None] = mapped_column(Integer)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    rollback_of_operation_id: Mapped[int | None] = mapped_column(
        ForeignKey("job_operations.id", ondelete="SET NULL"), index=True,
    )

    started_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UtcDateTime)

    job: Mapped[Job] = relationship(back_populates="operations")


class JobTarget(Base):
    """Immutable target identity plus the durable per-document execution state."""

    __tablename__ = "job_targets"
    __table_args__ = (
        UniqueConstraint("job_id", "position", name="target_job_position"),
        Index("ix_targets_claim", "job_id", "status", "position"),
        Index("ix_targets_document_id", "document_id"),
    )
    job_id: Mapped[int] = mapped_column(
        ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    preview_json: Mapped[str | None] = mapped_column(Text)
    execution_owner: Mapped[str | None] = mapped_column(String(64))
    status: Mapped[TargetStatus] = mapped_column(
        String(32), nullable=False, default=TargetStatus.PENDING
    )
    before_custom_fields_json: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(Text)
    http_status: Mapped[int | None] = mapped_column(Integer)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    started_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


# ---------------------------------------------------------------------------
# Schemas / Quality
# ---------------------------------------------------------------------------


class DocumentSchema(Base):
    """Expectations for a class of documents.

    ``rules_json`` is a single typed rule list rather than separate
    "required fields" and "expected metadata" concepts, so future rule kinds
    (min, max, regex, date_range, unique, expected_tags) are additive.
    See ADR-0007.
    """

    __tablename__ = "schemas"
    __table_args__ = (
        UniqueConstraint("owner_id", "name", name="schema_owner_name"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: Null marks legacy data that is deliberately not assigned on upgrade.
    owner_id: Mapped[int | None] = mapped_column(Integer, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    applies_when_json: Mapped[str] = mapped_column(Text, nullable=False)
    rules_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


# ---------------------------------------------------------------------------
# Collections
# ---------------------------------------------------------------------------


class Collection(Base):
    """A user-owned static set or a saved dynamic Paperless filter."""

    __tablename__ = "collections"
    __table_args__ = (
        UniqueConstraint("owner_id", "name", name="collection_owner_name"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: Null marks legacy data that is deliberately not assigned on upgrade.
    owner_id: Mapped[int | None] = mapped_column(Integer, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    kind: Mapped[CollectionKind] = mapped_column(
        String(16), default=CollectionKind.STATIC, nullable=False
    )
    #: Present only for dynamic collections; document rows are never materialized locally.
    filterset_json: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )

    documents: Mapped[list[CollectionDocument]] = relationship(
        back_populates="collection",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class CollectionDocument(Base):
    """Membership of a Paperless document in a static collection."""

    __tablename__ = "collection_documents"

    collection_id: Mapped[int] = mapped_column(
        ForeignKey("collections.id", ondelete="CASCADE"), primary_key=True
    )
    #: Paperless document ID; no FK by design.
    document_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    added_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)

    collection: Mapped[Collection] = relationship(back_populates="documents")


class SavedExplorerView(Base):
    """A private, user-owned snapshot of Explorer query and display state."""

    __tablename__ = "saved_explorer_views"
    __table_args__ = (
        UniqueConstraint("owner_id", "name", name="saved_view_owner_name"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    definition_json: Mapped[str] = mapped_column(Text, nullable=False)
    is_default: Mapped[bool] = mapped_column(default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


class SavedAnalysis(Base):
    """A private chart, board or yearly statement: what it asks, never a figure or a title."""

    __tablename__ = "saved_analyses"
    __table_args__ = (
        UniqueConstraint("owner_id", "kind", "name", name="saved_analysis_owner_kind_name"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    definition_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


class WatchPreference(Base):
    """The fields whose amounts and dates an owner wants to be told about."""

    __tablename__ = "watch_preferences"

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    settings_json: Mapped[str] = mapped_column(Text, nullable=False)


class DismissedSignal(Base):
    """A signal an owner set aside. Its fingerprint changes with the values behind it."""

    __tablename__ = "dismissed_signals"

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    fingerprint: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)


class ExtractionTemplate(Base):
    """A private, reusable extraction. Holds the pattern, never document text."""

    __tablename__ = "extraction_templates"
    __table_args__ = (UniqueConstraint("owner_id", "name", name="extraction_owner_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    operation_json: Mapped[str] = mapped_column(Text, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)


class SavedRule(Base):
    """Private reusable transformation definition; documents remain in Paperless."""

    __tablename__ = "saved_rules"
    __table_args__ = (UniqueConstraint("owner_id", "name", name="rule_owner_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    definition_json: Mapped[str] = mapped_column(Text, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)


class SavedRuleRevision(Base):
    """Immutable rule edit history, including the initial definition."""

    __tablename__ = "saved_rule_revisions"
    __table_args__ = (UniqueConstraint("rule_id", "revision", name="rule_revision_identity"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    rule_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    definition_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)


class QualityScan(Base):
    """One resumable, read-only walk over a dataset. Expiring, never a document cache."""

    __tablename__ = "quality_scans"
    __table_args__ = (
        UniqueConstraint("owner_id", "kind", "target_id", name="scan_owner_target"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    #: Schema or expectation ID. Zero for the owner's single duplicate search.
    target_id: Mapped[int] = mapped_column(Integer, nullable=False)
    #: Snapshot of what is evaluated: a later edit never changes a running scan.
    definition_json: Mapped[str] = mapped_column(Text, nullable=False)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    next_page: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    matched: Mapped[int | None] = mapped_column(Integer)
    evaluated: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    entry_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(80))
    summary_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime, nullable=False, index=True)


class QualityScanEntry(Base):
    """One fact about one document. ``bucket`` and ``key`` belong to the scan kind."""

    __tablename__ = "quality_scan_entries"
    __table_args__ = (Index("ix_scan_entries_key", "scan_id", "bucket", "key"),)

    scan_id: Mapped[str] = mapped_column(
        ForeignKey("quality_scans.id", ondelete="CASCADE"), primary_key=True
    )
    bucket: Mapped[str] = mapped_column(String(32), primary_key=True)
    document_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    key: Mapped[str] = mapped_column(String(64), default="", nullable=False)
    tag: Mapped[str] = mapped_column(String(64), default="", nullable=False)
    payload_json: Mapped[str | None] = mapped_column(Text)


class DuplicateGroup(Base):
    """Documents one search brought together. Members are scan entries."""

    __tablename__ = "duplicate_groups"

    scan_id: Mapped[str] = mapped_column(
        ForeignKey("quality_scans.id", ondelete="CASCADE"), primary_key=True
    )
    group_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    values_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)


class DuplicateReview(Base):
    """A person's decision. It outlives scans and applies to unchanged groups only."""

    __tablename__ = "duplicate_reviews"
    __table_args__ = (
        UniqueConstraint(
            "owner_id", "criteria_fingerprint", "group_key", name="duplicate_review_identity"
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False)
    criteria_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    group_key: Mapped[str] = mapped_column(String(64), nullable=False)
    values_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    decision: Mapped[str] = mapped_column(String(16), nullable=False)
    reference_document_id: Mapped[int | None] = mapped_column(Integer)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)


class DocumentExpectation(Base):
    """Private statement that a document should exist for each period."""

    __tablename__ = "document_expectations"
    __table_args__ = (UniqueConstraint("owner_id", "name", name="expectation_owner_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    definition_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)


class ExpectationException(Base):
    """One period a person declared as not needing a document."""

    __tablename__ = "expectation_exceptions"

    expectation_id: Mapped[int] = mapped_column(
        ForeignKey("document_expectations.id", ondelete="CASCADE"), primary_key=True
    )
    group_key: Mapped[str] = mapped_column(String(255), primary_key=True)
    period: Mapped[str] = mapped_column(String(10), primary_key=True)
    reason: Mapped[str] = mapped_column(Text, default="", nullable=False)


class CsvExport(Base):
    """What a CSV file sent to a spreadsheet contained. Expiring, no document value."""

    __tablename__ = "csv_exports"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime, nullable=False, index=True)
    columns_json: Mapped[str] = mapped_column(Text, nullable=False)
    document_count: Mapped[int] = mapped_column(Integer, nullable=False)


class CsvExportDocument(Base):
    """The trusted revision of one exported document. The file only quotes it."""

    __tablename__ = "csv_export_documents"

    export_id: Mapped[str] = mapped_column(
        ForeignKey("csv_exports.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    revision: Mapped[str] = mapped_column(String(64), nullable=False)


__all__ = [
    "IMMEDIATE_JOBS",
    "AppSettings",
    "Base",
    "Collection",
    "CollectionDocument",
    "CollectionKind",
    "CsvExport",
    "CsvExportDocument",
    "DocumentExpectation",
    "DocumentSchema",
    "DuplicateGroup",
    "DuplicateReview",
    "ExpectationException",
    "ExtractionTemplate",
    "FieldKind",
    "Job",
    "JobOperation",
    "JobStatus",
    "JobType",
    "OperationStatus",
    "QualityScan",
    "QualityScanEntry",
    "RuntimeLock",
    "SavedExplorerView",
    "SavedRule",
    "SavedRuleRevision",
    "UserPreference",
]

# Silence "imported but unused" for the re-exported Base.
_ = Any


class Preview(Base):
    """Expiring M7 staging, never a durable Job or a live document cache."""

    __tablename__ = "previews"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    #: Null only for legacy/abandoned staging; authenticated APIs never expose it.
    owner_id: Mapped[int | None] = mapped_column(Integer, index=True)
    rule_id: Mapped[int | None] = mapped_column(Integer, index=True)
    rule_revision: Mapped[int | None] = mapped_column(Integer)
    rule_spec_json: Mapped[str | None] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime, nullable=False, index=True)
    ready: Mapped[bool] = mapped_column(default=False, nullable=False)
    confirmed: Mapped[bool] = mapped_column(default=False, nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    summary_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")


class PreviewDocument(Base):
    __tablename__ = "preview_documents"
    __table_args__ = (
        UniqueConstraint("preview_id", "document_id", name="preview_document_identity"),
        Index("ix_preview_status_position", "preview_id", "status", "position"),
    )
    preview_id: Mapped[str] = mapped_column(
        ForeignKey("previews.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    document_id: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    result_json: Mapped[str] = mapped_column(Text, nullable=False)


class RuleSchedule(Base):
    __tablename__ = "rule_schedules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    rule_id: Mapped[int] = mapped_column(Integer, nullable=False, unique=True)
    rule_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    approved_spec_json: Mapped[str] = mapped_column(Text, nullable=False)
    approval_preview_id: Mapped[str] = mapped_column(String(32), nullable=False)
    approved_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    recurrence_json: Mapped[str] = mapped_column(Text, nullable=False)
    autonomous: Mapped[bool] = mapped_column(default=False, server_default="0", nullable=False)
    enabled: Mapped[bool] = mapped_column(default=False, nullable=False)
    #: Null when the rule only runs for documents received at its address.
    next_run_at: Mapped[datetime | None] = mapped_column(UtcDateTime, index=True)
    #: SHA-256 of the secret address. Null: the rule has none.
    trigger_hash: Mapped[str | None] = mapped_column(String(64), unique=True)
    trigger_created_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    acknowledge_external_race: Mapped[bool] = mapped_column(default=False, nullable=False)
    status: Mapped[str] = mapped_column(String(40), default="disabled", nullable=False)
    notification: Mapped[str | None] = mapped_column(String(80))


class AiSettings(Base):
    """The provider chosen in the interface, for the whole instance. No row: the environment."""

    __tablename__ = "ai_settings"
    __table_args__ = (CheckConstraint("id = 1", name="singleton"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    url: Mapped[str] = mapped_column(Text, nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    #: Encrypted, and never shown again.
    encrypted_key: Mapped[str | None] = mapped_column(Text)
    daily_documents: Mapped[int] = mapped_column(Integer, nullable=False)
    timeout: Mapped[int] = mapped_column(Integer, nullable=False)


class AssistantKey(Base):
    """Lets one assistant act for its owner through MCP (ADR-0039)."""

    __tablename__ = "assistant_keys"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, index=True)
    name: Mapped[str] = mapped_column(String(60))
    key_hash: Mapped[str] = mapped_column(String(64), unique=True)
    reads_text: Mapped[bool] = mapped_column(Boolean)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class AssistantCall(Base):
    """What an assistant asked for. Never what it was answered."""

    __tablename__ = "assistant_calls"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, index=True)
    #: Kept by name: the key may be gone.
    key_name: Mapped[str] = mapped_column(String(60))
    tool: Mapped[str] = mapped_column(String(64))
    documents: Mapped[int] = mapped_column(Integer)
    succeeded: Mapped[bool] = mapped_column(Boolean)
    called_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class Filing(Base):
    """One owner's round of filing: what is asked, until it is applied or dropped (ADR-0038)."""

    __tablename__ = "filings"

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    #: Changes with each round, so that a late answer never lands in the next one.
    round_id: Mapped[str] = mapped_column(String(32), nullable=False)
    #: ``ai`` for the configured model, ``assistant`` for proposals deposited through MCP.
    source: Mapped[str] = mapped_column(String(16), default="ai", nullable=False)
    request_json: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


class FilingDocument(Base):
    """What is proposed for one document: IDs, values and the words they come from."""

    __tablename__ = "filing_documents"

    owner_id: Mapped[int] = mapped_column(
        ForeignKey("filings.owner_id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(64))
    proposal_json: Mapped[str | None] = mapped_column(Text)
    #: What the person made of it. The proposal stays, to change one's mind.
    choice_json: Mapped[str | None] = mapped_column(Text)


class OrganizationDraft(Base):
    """The organization an owner is preparing: short labels, never document text (ADR-0035)."""

    __tablename__ = "organization_drafts"

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    data_json: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


class NotificationSettings(Base):
    """Where an owner is told about finished jobs. No row: nowhere."""

    __tablename__ = "notification_settings"

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    #: The address is a secret by itself: encrypted, and never shown again.
    encrypted_url: Mapped[str] = mapped_column(Text, nullable=False)
    host: Mapped[str] = mapped_column(String(255), nullable=False)
    on_finished: Mapped[bool] = mapped_column(nullable=False)
    on_failed: Mapped[bool] = mapped_column(nullable=False)
    on_approval: Mapped[bool] = mapped_column(nullable=False)
    last_sent_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    last_error: Mapped[str | None] = mapped_column(String(80))


class NotificationEvent(Base):
    """A notification waiting to be sent, written with the change it announces."""

    __tablename__ = "notification_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    event: Mapped[str] = mapped_column(String(40), nullable=False)
    data_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    next_attempt_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=utcnow, nullable=False, index=True
    )


class ScheduleRun(Base):
    __tablename__ = "schedule_runs"
    __table_args__ = (UniqueConstraint("schedule_id", "scheduled_for", name="schedule_occurrence"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    schedule_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False)
    scheduled_for: Mapped[datetime] = mapped_column(UtcDateTime, nullable=False)
    #: The only document this run may touch. Null for a calendar run.
    document_id: Mapped[int | None] = mapped_column(Integer)
    #: Readings so far. A run with a job is never started again.
    attempts: Mapped[int] = mapped_column(Integer, default=1, server_default="1", nullable=False)
    retry_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    started_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    rule_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    approval_preview_id: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(40), default="preparing", nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(80))
    job_id: Mapped[int | None] = mapped_column(Integer, unique=True)
