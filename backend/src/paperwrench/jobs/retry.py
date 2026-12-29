"""Prepare the failed documents of a finished Job again, as a new reviewed Job.

A retry never resends anything: each document is read again, evaluated again and
shown in a preview before its owner confirms. Uncertain writes are left out,
because only a person can tell whether Paperless kept them.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

from pydantic import TypeAdapter
from sqlalchemy import select
from sqlalchemy import text

from paperwrench.db.models import Job
from paperwrench.db.models import JobTarget
from paperwrench.db.models import JobType
from paperwrench.db.session import session_scope
from paperwrench.jobs.model import CreateRollback
from paperwrench.jobs.store import adopt_targets
from paperwrench.jobs.store import claim_staged
from paperwrench.jobs.store import refuse_overlap
from paperwrench.jobs.store import require_job
from paperwrench.jobs.store import retryable_targets
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import CustomField
from paperwrench.previews.model import PAGE_SIZE
from paperwrench.previews.model import PreviewRow
from paperwrench.previews.model import PreviewSummary
from paperwrench.previews.service import _error_row
from paperwrench.previews.service import _row
from paperwrench.previews.service import fingerprint
from paperwrench.previews.service import limit
from paperwrench.previews.service import stale
from paperwrench.scans.service import read_visible
from paperwrench.transformations.model import ExplicitTargets
from paperwrench.transformations.model import Operation
from paperwrench.transformations.model import Transformation
from paperwrench.transformations.names import reference_names


class RetryRows:
    """The unfinished documents of one Job, with the operations it had for each."""

    def __init__(
        self, job_id: int, owner_id: int, client: PaperlessClient, registry: MetadataRegistry
    ) -> None:
        self.client = client
        self.registry = registry
        self.retry_of_job_id = job_id
        with session_scope() as session:
            job = require_job(session, job_id, owner_id)
            self.document_ids = list(session.scalars(retryable_targets(job)))
            if not self.document_ids:
                raise stale("This Job has no failed document left to retry.")
            self.shared_operations = job.transformation_json
            origin = (
                PreviewSummary.model_validate_json(job.preview_summary_json)
                if job.preview_summary_json else None
            )
        self.export_id = origin.csv_export_id if origin else None
        self.ai_model = origin.ai_model if origin else None
        self.fingerprint = fingerprint({"retry": job_id, "document_ids": self.document_ids})

    async def preview_rows(
        self, fields: dict[int, CustomField]
    ) -> AsyncIterator[list[PreviewRow]]:
        # A template is shared by the whole Job: rows of their own never quote one.
        shared = TypeAdapter(list[Operation]).validate_json(self.shared_operations or "[]")
        names = await reference_names(shared, self.registry, refresh=True)
        for start in range(0, len(self.document_ids), PAGE_SIZE):
            batch = self.document_ids[start:start + PAGE_SIZE]
            specs = self._specs(batch)
            documents = await read_visible(
                self.client, batch, text=any(spec.reads_text for spec in specs.values())
            )
            rows = []
            for document_id in batch:
                document = documents.get(document_id)
                if document is None:
                    rows.append(_error_row(
                        document_id, "DOCUMENT_UNAVAILABLE",
                        "Document is missing or invisible to this credential.",
                    ))
                    continue
                spec = specs[document_id]
                rows.append(
                    _row(document, spec, fields, names).model_copy(update={"document_spec": spec})
                )
            yield rows

    def _specs(self, document_ids: list[int]) -> dict[int, Transformation]:
        with session_scope() as session:
            staged = {
                document_id: PreviewRow.model_validate_json(payload or "")
                for document_id, payload in session.execute(
                    select(JobTarget.document_id, JobTarget.preview_json).where(
                        JobTarget.job_id == self.retry_of_job_id,
                        JobTarget.document_id.in_(document_ids),
                    )
                )
            }
        return {
            document_id: row.document_spec or Transformation(
                targets=ExplicitTargets(document_ids=[document_id]),
                operations=json.loads(self.shared_operations or "[]"),
            )
            for document_id, row in staged.items()
        }


def create_retry(job_id: int, request: CreateRollback, owner_id: int) -> int:
    """Adopt a reviewed retry. Documents still in error are recorded, not sent."""
    with session_scope() as session:
        session.execute(text("BEGIN IMMEDIATE"))
        original = require_job(session, job_id, owner_id)
        preview, summary = claim_staged(session, request, owner_id)
        if summary.retry_of_job_id != job_id:
            raise stale("Confirmation does not match a retry of this Job.")
        if summary.requires_external_race_ack and not request.acknowledge_external_race:
            raise limit("Custom writes require acknowledgement of the external-writer race.")
        # Another confirmed retry may have taken these documents since the preview.
        expected = fingerprint({
            "retry": job_id, "document_ids": list(session.scalars(retryable_targets(original))),
        })
        if summary.selection_fingerprint != expected:
            raise stale("The documents left to retry changed; review a new preview.")
        refuse_overlap(session, preview.id, only_rules=True)
        preview.confirmed = True
        job = Job(
            owner_id=owner_id,
            type=JobType.TRANSFORM,
            title=original.title,
            preview_id=preview.id,
            preview_summary_json=summary.model_copy(update={"confirmed": True}).model_dump_json(),
            source_kind=original.source_kind if original.source_kind in ("csv", "ai") else "ids",
            transformation_json=original.transformation_json,
            retry_of_job_id=job_id,
            total_count=summary.evaluated,
            acknowledge_external_race=request.acknowledge_external_race,
        )
        session.add(job)
        session.flush()
        adopt_targets(session, job, preview.id, summary.evaluated, record_errors=True)
        return job.id
