"""Bounded scan steps driven by the browser, with their progress in SQLite.

Each step uses the credentials of the request that asked for it. Closing the
page leaves the scan unfinished, and advancing it again resumes at the next page.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from datetime import timedelta
from time import monotonic
from typing import Any
from typing import cast
from uuid import uuid4

from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError
from sqlalchemy import CursorResult
from sqlalchemy import delete
from sqlalchemy import insert
from sqlalchemy import select
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from paperwrench.db.base import utcnow
from paperwrench.db.models import QualityScan
from paperwrench.db.models import QualityScanEntry
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperlessForbiddenError
from paperwrench.errors import PaperWrenchError
from paperwrench.filters.model import DatasetPageRequest
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessNotFoundError
from paperwrench.paperless.models import Document
from paperwrench.scans.model import MAX_DOCUMENTS
from paperwrench.scans.model import MAX_ENTRIES
from paperwrench.scans.model import PAGE_SIZE
from paperwrench.scans.model import STEP_SECONDS
from paperwrench.scans.model import TTL_DAYS
from paperwrench.scans.model import Entry
from paperwrench.scans.model import ScanHandler
from paperwrench.scans.model import ScanKind
from paperwrench.scans.model import ScanStatus
from paperwrench.scans.model import ScanView

#: Holds one row per document until the end, so a repeated ID is detected.
_SEEN = "seen"


class _Rejected(Exception):
    """The scan cannot produce a trustworthy result and must be started again."""


def digest(value: Any) -> str:
    payload = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(payload.encode()).hexdigest()


def view(row: QualityScan) -> ScanView:
    return ScanView(
        id=row.id,
        kind=ScanKind(row.kind),
        target_id=row.target_id,
        status=ScanStatus(row.status),
        matched=row.matched,
        evaluated=row.evaluated,
        error_code=row.error_code,
        summary=json.loads(row.summary_json),
        created_at=row.created_at,
        updated_at=row.updated_at,
        expires_at=row.expires_at,
    )


def cleanup() -> None:
    with session_scope() as session:
        session.execute(delete(QualityScan).where(QualityScan.expires_at <= utcnow()))


def forget_target(session: Session, owner_id: int, kind: ScanKind, target_id: int) -> None:
    session.execute(
        delete(QualityScan).where(
            QualityScan.owner_id == owner_id,
            QualityScan.kind == kind,
            QualityScan.target_id == target_id,
        )
    )


def start(
    session: Session, owner_id: int, kind: ScanKind, target_id: int, definition: str,
    fingerprint: str,
) -> ScanView:
    """Replace the previous scan of the same target. Reads nothing yet."""
    forget_target(session, owner_id, kind, target_id)
    now = utcnow()
    row = QualityScan(
        id=uuid4().hex, owner_id=owner_id, kind=kind, target_id=target_id,
        definition_json=definition, fingerprint=fingerprint, status=ScanStatus.RUNNING,
        created_at=now, updated_at=now, expires_at=now + timedelta(days=TTL_DAYS),
    )
    session.add(row)
    session.commit()
    return view(row)


def owned(
    session: Session, scan_id: str, owner_id: int, kind: ScanKind | None = None
) -> QualityScan:
    row = session.get(QualityScan, scan_id)
    if (
        row is None
        or row.owner_id != owner_id
        or row.expires_at <= utcnow()
        or (kind is not None and row.kind != kind)
    ):
        raise NotFoundError("Scan not found or expired.")
    return row


def completed(session: Session, scan_id: str, owner_id: int, kind: ScanKind) -> QualityScan:
    """Results exist only once every document of the scope was read."""
    row = owned(session, scan_id, owner_id, kind)
    if row.status != ScanStatus.COMPLETE:
        raise PaperWrenchError(
            "This scan is not complete.", status_code=409, code=ErrorCode.SCAN_INCOMPLETE
        )
    return row


def latest(
    session: Session, owner_id: int, kind: ScanKind, target_id: int
) -> QualityScan | None:
    return session.scalar(
        select(QualityScan).where(
            QualityScan.owner_id == owner_id,
            QualityScan.kind == kind,
            QualityScan.target_id == target_id,
            QualityScan.expires_at > utcnow(),
        )
    )


def _store(
    scan_id: str, page: int, matched: int, documents: list[Document], entries: list[Entry],
    handler: ScanHandler, last: bool,
) -> bool:
    """Commit one page, once. ``False`` when another request already did."""
    with session_scope() as session:
        claimed = cast(CursorResult[Any], session.execute(
            update(QualityScan)
            .where(
                QualityScan.id == scan_id,
                QualityScan.next_page == page,
                QualityScan.status == ScanStatus.RUNNING,
            )
            .values(
                next_page=page + 1,
                matched=matched,
                evaluated=QualityScan.evaluated + len(documents),
                entry_count=QualityScan.entry_count + len(entries),
                updated_at=utcnow(),
            )
        ))
        if claimed.rowcount != 1:
            return False
        rows = [
            {
                "scan_id": scan_id, "bucket": entry.bucket, "document_id": entry.document_id,
                "key": entry.key, "tag": entry.tag, "payload_json": entry.payload,
            }
            for entry in [*(Entry(_SEEN, document.id) for document in documents), *entries]
        ]
        if rows:
            try:
                session.execute(insert(QualityScanEntry), rows)
            except IntegrityError as exc:
                raise _Rejected("SCAN_CHANGED") from exc
        row = session.get_one(QualityScan, scan_id, populate_existing=True)
        if row.entry_count > MAX_ENTRIES:
            raise _Rejected("SCAN_TOO_MANY_RESULTS")
        if row.evaluated > matched or (last and row.evaluated != matched):
            raise _Rejected("SCAN_CHANGED")
        if last:
            session.execute(
                delete(QualityScanEntry).where(
                    QualityScanEntry.scan_id == scan_id, QualityScanEntry.bucket == _SEEN
                )
            )
            row.summary_json = json.dumps(handler.finish(session, scan_id))
            row.status = ScanStatus.COMPLETE
        return True


def _fail(scan_id: str, page: int, code: str) -> None:
    with session_scope() as session:
        failed = cast(CursorResult[Any], session.execute(
            update(QualityScan)
            .where(
                QualityScan.id == scan_id,
                QualityScan.next_page == page,
                QualityScan.status == ScanStatus.RUNNING,
            )
            .values(status=ScanStatus.FAILED, error_code=code, updated_at=utcnow())
        ))
        if failed.rowcount:
            session.execute(delete(QualityScanEntry).where(QualityScanEntry.scan_id == scan_id))


async def advance(
    scan_id: str, owner_id: int, client: PaperlessClient, registry: MetadataRegistry
) -> ScanView:
    """Read the next pages of a scan. A Paperless outage leaves it resumable."""
    from paperwrench.api.v1.documents import build_query_params
    from paperwrench.scans.handlers import build_handler

    with session_scope() as session:
        row = owned(session, scan_id, owner_id)
        if row.status != ScanStatus.RUNNING:
            return view(row)
        kind, definition = ScanKind(row.kind), row.definition_json
        page, expected = row.next_page, row.matched
    handler = await build_handler(kind, definition, registry)
    # Creation order is stable while a scan runs: new documents come last.
    params = await build_query_params(
        DatasetPageRequest(
            search=handler.query.search, filters=handler.query.filters,
            ordering="added", page_size=PAGE_SIZE,
        ),
        registry=registry,
    )
    deadline = monotonic() + STEP_SECONDS
    try:
        while True:
            try:
                batch = await client.list_documents(params=params, page=page, page_size=PAGE_SIZE)
            except (PaperlessNotFoundError, ValidationError) as exc:
                raise _Rejected("SCAN_CHANGED") from exc
            if batch.count > MAX_DOCUMENTS:
                raise _Rejected("SCAN_TOO_LARGE")
            if (expected is not None and batch.count != expected) or (
                batch.next and not batch.results
            ):
                raise _Rejected("SCAN_CHANGED")
            expected = batch.count
            entries = [entry for document in batch.results for entry in handler.stage(document)]
            last = not batch.next
            stored = await run_in_threadpool(
                _store, scan_id, page, expected, batch.results, entries, handler, last
            )
            page += 1
            if last or not stored or monotonic() >= deadline:
                break
    except _Rejected as exc:
        _fail(scan_id, page, str(exc))
    with session_scope() as session:
        return view(owned(session, scan_id, owner_id))


async def read_visible(client: PaperlessClient, document_ids: list[int]) -> dict[int, Document]:
    """Current state of the documents this user may still open. Others are left out."""
    gate = asyncio.Semaphore(4)

    async def read(document_id: int) -> Document | None:
        async with gate:
            try:
                return await client.get_document(document_id)
            except (PaperlessNotFoundError, PaperlessForbiddenError):
                return None

    found = await asyncio.gather(*(read(item) for item in dict.fromkeys(document_ids)))
    return {document.id: document for document in found if document is not None}
