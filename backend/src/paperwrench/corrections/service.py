"""Export with a server-side manifest, and import into the ordinary preview.

The file is untrusted. The revision a document had at export time is read from
the manifest, never from the file, and an import can only produce a preview.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import timedelta
from uuid import uuid4

from pydantic import TypeAdapter
from sqlalchemy import delete
from sqlalchemy import func
from sqlalchemy import insert
from sqlalchemy import select
from sqlalchemy import text

from paperwrench.corrections import cells
from paperwrench.corrections import table
from paperwrench.corrections.cells import CellError
from paperwrench.corrections.cells import Names
from paperwrench.corrections.model import MAX_BYTES
from paperwrench.corrections.model import MAX_EXPORTS
from paperwrench.corrections.model import MAX_ISSUES
from paperwrench.corrections.model import MAX_ROWS
from paperwrench.corrections.model import TTL_DAYS
from paperwrench.corrections.model import ApplyImport
from paperwrench.corrections.model import DateFormat
from paperwrench.corrections.model import ExportColumn
from paperwrench.corrections.model import ExportRequest
from paperwrench.corrections.model import ExportView
from paperwrench.corrections.model import ImportIssue
from paperwrench.corrections.model import ImportReport
from paperwrench.corrections.model import IssueCode
from paperwrench.corrections.table import FileRejected
from paperwrench.db.base import utcnow
from paperwrench.db.models import CsvExport
from paperwrench.db.models import CsvExportDocument
from paperwrench.db.models import Job
from paperwrench.db.models import JobType
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperWrenchError
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import DatasetPageRequest
from paperwrench.filters.model import FieldRef
from paperwrench.jobs.store import adopt_targets
from paperwrench.jobs.store import claim_staged
from paperwrench.jobs.store import refuse_overlap
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.paperless.models import MetadataKind
from paperwrench.paperless.mutations import revision
from paperwrench.paperless.value_validation import EDITABLE_CUSTOM_TYPES
from paperwrench.previews.model import PAGE_SIZE
from paperwrench.previews.model import PreviewRow
from paperwrench.previews.service import PreviewService
from paperwrench.previews.service import _row
from paperwrench.previews.service import fingerprint
from paperwrench.previews.service import limit
from paperwrench.previews.service import stale
from paperwrench.scans.service import read_visible
from paperwrench.transformations import evaluate
from paperwrench.transformations.model import ExplicitTargets
from paperwrench.transformations.model import ResultStatus
from paperwrench.transformations.model import Targets
from paperwrench.transformations.model import Transformation

_columns: TypeAdapter[list[ExportColumn]] = TypeAdapter(list[ExportColumn])


def _refused(message: str, code: ErrorCode, status_code: int = 422) -> PaperWrenchError:
    return PaperWrenchError(message, status_code=status_code, code=code)


def cleanup() -> None:
    with session_scope() as session:
        session.execute(delete(CsvExport).where(CsvExport.expires_at <= utcnow()))


def _definition(ref: FieldRef, fields: dict[int, CustomField]) -> CustomField | None:
    return fields.get(ref.field_id) if isinstance(ref, CustomFieldRef) else None


async def _names(refs: list[FieldRef], registry: MetadataRegistry, *, fresh: bool) -> Names:
    wanted = {ref.name.value for ref in refs if isinstance(ref, CoreFieldRef)}
    names = Names()
    for name, kind, load in (
        ("tags", MetadataKind.TAG, registry.all_tags),
        ("correspondent", MetadataKind.CORRESPONDENT, registry.all_correspondents),
        ("document_type", MetadataKind.DOCUMENT_TYPE, registry.all_document_types),
        ("storage_path", MetadataKind.STORAGE_PATH, registry.all_storage_paths),
    ):
        if name in wanted:
            if fresh:
                await registry.refresh(kind)
            names.by_field[name] = {item.id: item.name for item in await load()}
    return names


# ------------------------------------------------------------------- export


async def _selected(
    targets: Targets, client: PaperlessClient, registry: MetadataRegistry
) -> AsyncIterator[list[Document]]:
    from paperwrench.api.v1.documents import build_query_params

    too_large = _refused(
        f"A CSV export holds at most {MAX_ROWS} documents.", ErrorCode.CSV_TOO_LARGE
    )
    if targets.source == "ids":
        if len(targets.document_ids) > MAX_ROWS:
            raise too_large
        ids = sorted(targets.document_ids)
        for start in range(0, len(ids), PAGE_SIZE):
            batch = ids[start:start + PAGE_SIZE]
            found = await read_visible(client, batch)
            if len(found) != len(batch):
                raise NotFoundError("A selected document is missing or no longer visible.")
            yield [found[document_id] for document_id in batch]
        return
    params = await build_query_params(
        DatasetPageRequest(**targets.query.model_dump(), page_size=PAGE_SIZE), registry=registry
    )
    page, seen, expected = 1, 0, None
    while True:
        result = await client.list_documents(params=params, page=page, page_size=PAGE_SIZE)
        if result.count > MAX_ROWS:
            raise too_large
        expected = result.count if expected is None else expected
        seen += len(result.results)
        if result.count != expected or (result.next and not result.results) or (
            not result.next and seen != expected
        ):
            raise stale("The selection changed while it was read; export it again.")
        yield result.results
        if not result.next:
            return
        page += 1


async def export(
    request: ExportRequest, client: PaperlessClient, registry: MetadataRegistry, owner_id: int
) -> tuple[str, bytes]:
    """Return the file and keep what is needed to recognise it: IDs and revisions."""
    cleanup()
    with session_scope() as session:
        kept = session.scalar(
            select(func.count()).select_from(CsvExport).where(CsvExport.owner_id == owner_id)
        )
        if (kept or 0) >= MAX_EXPORTS:
            raise _refused(
                "Delete an earlier export before creating another.", ErrorCode.CSV_EXPORT_LIMIT, 409
            )
    fields = {field.id: field for field in await registry.all_custom_fields()}
    columns: list[ExportColumn] = []
    headers: list[str] = []
    label: str
    for ref in request.columns:
        definition = _definition(ref, fields)
        if isinstance(ref, CoreFieldRef):
            if ref.name.value not in cells.EDITABLE_CORE:
                raise limit("This field cannot be corrected by CSV.")
            label = ref.name.value
        elif definition is None or definition.data_type not in EDITABLE_CUSTOM_TYPES:
            raise limit("This custom field is unavailable or cannot be corrected by CSV.")
        else:
            label = definition.name
        columns.append(ExportColumn(
            field=ref, data_type=str(definition.data_type) if definition else None
        ))
        headers.append(table.header(ref.key, label))
    names = await _names(request.columns, registry, fresh=False)

    export_id = uuid4().hex
    rows: list[list[str]] = []
    manifest: list[dict[str, object]] = []
    size = 0
    async for documents in _selected(request.targets, client, registry):
        for document in documents:
            seen = revision(document)
            row = [
                f"{table.FORMAT}:{export_id}", str(document.id), table.short_revision(seen),
                *(cells.render(column.field, document, _definition(column.field, fields), names)
                  for column in columns),
            ]
            size += sum(len(cell.encode()) + 3 for cell in row)
            if size > MAX_BYTES:
                raise _refused("The CSV file would be too large.", ErrorCode.CSV_TOO_LARGE)
            rows.append(row)
            manifest.append(
                {"export_id": export_id, "document_id": document.id, "revision": seen}
            )
    if not rows:
        raise _refused("No document matches this selection.", ErrorCode.CSV_EMPTY_SELECTION)
    if len({item["document_id"] for item in manifest}) != len(manifest):
        raise stale("The selection changed while it was read; export it again.")
    now = utcnow()
    with session_scope() as session:
        session.add(CsvExport(
            id=export_id, owner_id=owner_id, created_at=now,
            expires_at=now + timedelta(days=TTL_DAYS),
            columns_json=json.dumps([column.model_dump(mode="json") for column in columns]),
            document_count=len(rows),
        ))
        session.flush()
        session.execute(insert(CsvExportDocument), manifest)
    return export_id, table.write(headers, rows, request.delimiter)


def exports(owner_id: int) -> list[ExportView]:
    with session_scope() as session:
        return [
            ExportView(
                id=row.id, created_at=row.created_at, expires_at=row.expires_at,
                documents=row.document_count, columns=_columns.validate_json(row.columns_json),
            )
            for row in session.scalars(
                select(CsvExport)
                .where(CsvExport.owner_id == owner_id, CsvExport.expires_at > utcnow())
                .order_by(CsvExport.created_at.desc())
            )
        ]


def forget(export_id: str, owner_id: int) -> None:
    with session_scope() as session:
        row = session.get(CsvExport, export_id)
        if row is None or row.owner_id != owner_id:
            raise NotFoundError("Export not found or expired.")
        session.delete(row)


# ------------------------------------------------------------------- import


class _Nothing(Exception):
    """The file has errors or asks for no change: no preview is kept."""


class _Import:
    """The rows of one file, turned into preview rows as documents are read."""

    def __init__(
        self, data: bytes, owner_id: int, date_format: DateFormat,
        client: PaperlessClient, registry: MetadataRegistry,
    ) -> None:
        self.client, self.registry, self.date_format = client, registry, date_format
        self.report = ImportReport()
        content = table.read(data)
        self.export_id, self.columns, self.revisions = self._manifest(content, owner_id)
        self.report.rows = len(content.rows) + len(content.issues)
        for issue in content.issues:
            self._issue(issue)
        self.rows = self._recognised(content)
        self.fingerprint = fingerprint({"csv": self.export_id, "dates": date_format, "rows": [
            [document_id, row.cells] for document_id, row in self.rows
        ]})

    def _issue(self, issue: ImportIssue) -> None:
        self.report.issue_count += 1
        if len(self.report.issues) < MAX_ISSUES:
            self.report.issues.append(issue)

    def _manifest(
        self, content: table.Table, owner_id: int
    ) -> tuple[str, dict[str, ExportColumn], dict[int, str]]:
        first = content.rows[0].cells[table.EXPORT_COLUMN].strip() if content.rows else ""
        version, _, export_id = first.partition(":")
        if version != table.FORMAT:
            raise FileRejected(IssueCode.FILE_FORMAT)
        with session_scope() as session:
            row = session.get(CsvExport, export_id)
            if row is None or row.owner_id != owner_id or row.expires_at <= utcnow():
                raise FileRejected(IssueCode.EXPORT_UNKNOWN)
            exported = {item.field.key: item for item in _columns.validate_json(row.columns_json)}
            revisions = {
                item.document_id: item.revision for item in session.scalars(
                    select(CsvExportDocument).where(CsvExportDocument.export_id == export_id)
                )
            }
        columns: dict[str, ExportColumn] = {}
        for name in content.columns:
            if name in exported:
                columns[name] = exported[name]
            elif name.startswith(("core:", "custom_field:")):
                raise FileRejected(IssueCode.UNKNOWN_COLUMN, name)
            elif name not in table.FIXED_COLUMNS:
                self.report.ignored_columns.append(name[:100])
        if not columns:
            raise FileRejected(IssueCode.MISSING_COLUMN)
        return export_id, columns, revisions

    def _recognised(self, content: table.Table) -> list[tuple[int, table.Row]]:
        """Rows that name one exported document each. The file decides nothing else."""
        known: list[tuple[int, table.Row]] = []
        seen: set[int] = set()
        for row in content.rows:
            raw = row.cells[table.DOCUMENT_COLUMN].strip()
            document_id = int(raw) if raw.isascii() and raw.isdigit() and len(raw) < 16 else None
            code = None
            if row.cells[table.EXPORT_COLUMN].strip() != f"{table.FORMAT}:{self.export_id}":
                code = IssueCode.EXPORT_MISMATCH
            elif document_id not in self.revisions:
                code = IssueCode.UNKNOWN_DOCUMENT
            elif document_id in seen:
                code = IssueCode.DUPLICATE_DOCUMENT
            elif row.cells[table.REVISION_COLUMN].strip() != table.short_revision(
                self.revisions[document_id]
            ):
                code = IssueCode.REVISION_MISMATCH
            if code is not None or document_id is None:
                self._issue(ImportIssue(
                    code=code or IssueCode.UNKNOWN_DOCUMENT, row=row.number, document_id=document_id
                ))
                continue
            seen.add(document_id)
            known.append((document_id, row))
        return known

    async def preview_rows(
        self, fields: dict[int, CustomField]
    ) -> AsyncIterator[list[PreviewRow]]:
        """Read each document again and keep only what the file really changes."""
        for key, column in self.columns.items():
            definition = _definition(column.field, fields)
            if isinstance(column.field, CustomFieldRef) and (
                definition is None or definition.data_type != column.data_type
            ):
                self._issue(ImportIssue(code=IssueCode.FIELD_CHANGED, column=key))
        if any(issue.code == IssueCode.FIELD_CHANGED for issue in self.report.issues):
            raise _Nothing
        names = await _names(
            [column.field for column in self.columns.values()], self.registry, fresh=True
        )
        for start in range(0, len(self.rows), PAGE_SIZE):
            batch = self.rows[start:start + PAGE_SIZE]
            documents = await read_visible(self.client, [document_id for document_id, _ in batch])
            staged = [
                staged_row for document_id, row in batch
                if (staged_row := self._staged(
                    row, document_id, documents.get(document_id), fields, names
                )) is not None
            ]
            if staged and not self.report.issue_count:
                yield staged
        self.report.issues.sort(key=lambda issue: issue.row or 0)
        if self.report.issue_count or not self.report.changed:
            raise _Nothing

    def _staged(
        self, row: table.Row, document_id: int, document: Document | None,
        fields: dict[int, CustomField], names: Names,
    ) -> PreviewRow | None:
        def refuse(code: IssueCode, column: str | None = None) -> None:
            self._issue(ImportIssue(
                code=code, row=row.number, document_id=document_id, column=column
            ))

        if document is None or document.deleted_at is not None:
            refuse(IssueCode.DOCUMENT_UNAVAILABLE)
            return None
        operations = []
        failed = False
        for key, column in self.columns.items():
            try:
                operation = cells.parse(
                    row.cells[key], column.field, document, _definition(column.field, fields),
                    names, self.date_format,
                )
                if operation is None:
                    continue
                single = Transformation(
                    targets=ExplicitTargets(document_ids=[document_id]), operations=[operation]
                )
                change = evaluate(document, single, fields).changes[0]
                if change.status == ResultStatus.ERROR:
                    raise CellError(IssueCode.INVALID_VALUE)
            except CellError as exc:
                refuse(exc.code, key)
                failed = True
                continue
            if change.status == ResultStatus.CHANGE:
                operations.append(operation)
        if failed:
            return None
        if not operations:
            self.report.unchanged += 1
            return None
        # Only now: a row that changes nothing does not care about newer edits.
        if revision(document) != self.revisions[document_id]:
            refuse(IssueCode.DOCUMENT_CHANGED)
            return None
        if document.user_can_change is not True:
            refuse(IssueCode.DOCUMENT_NOT_EDITABLE)
            return None
        self.report.changed += 1
        spec = Transformation(
            targets=ExplicitTargets(document_ids=[document_id]), operations=operations
        )
        return _row(document, spec, fields).model_copy(update={"document_spec": spec})


async def read_import(
    data: bytes, date_format: DateFormat, client: PaperlessClient, registry: MetadataRegistry,
    previews: PreviewService, owner_id: int,
) -> ImportReport:
    """Check every row. Any problem means a report and no preview."""
    try:
        source = _Import(data, owner_id, date_format, client, registry)
    except FileRejected as exc:
        return ImportReport(issues=[exc.issue], issue_count=1)
    try:
        preview = await previews.create(None, client, registry, source=source, owner_id=owner_id)
    except _Nothing:
        return source.report
    return source.report.model_copy(update={"preview": preview})


def create_import_job(request: ApplyImport, owner_id: int) -> int:
    """Turn a reviewed import into an ordinary Job. The file is not involved any more."""
    with session_scope() as session:
        session.execute(text("BEGIN IMMEDIATE"))
        preview, summary = claim_staged(session, request, owner_id)
        if summary.csv_export_id is None or summary.errors:
            raise stale("Confirmation does not match a CSV import.")
        if summary.requires_external_race_ack and not request.acknowledge_external_race:
            raise limit("Custom writes require acknowledgement of the external-writer race.")
        refuse_overlap(session, preview.id, only_rules=True)
        preview.confirmed = True
        job = Job(
            owner_id=owner_id,
            type=JobType.TRANSFORM,
            title="CSV corrections",
            preview_id=preview.id,
            preview_summary_json=summary.model_copy(update={"confirmed": True}).model_dump_json(),
            source_kind="csv",
            total_count=summary.evaluated,
            acknowledge_external_race=request.acknowledge_external_race,
        )
        session.add(job)
        session.flush()
        adopt_targets(session, job, preview.id, summary.evaluated)
        return job.id
