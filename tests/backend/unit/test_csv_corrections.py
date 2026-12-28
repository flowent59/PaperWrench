"""CSV round trip: reversible cells, an untrusted file, and no write before Apply."""

from __future__ import annotations

import asyncio
import csv
import io
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func
from sqlalchemy import select

from paperwrench.corrections import cells
from paperwrench.corrections import service
from paperwrench.corrections.cells import CellError
from paperwrench.corrections.cells import Names
from paperwrench.corrections.model import ApplyImport
from paperwrench.corrections.model import DateFormat
from paperwrench.corrections.model import ExportRequest
from paperwrench.corrections.model import ImportReport
from paperwrench.db.base import utcnow
from paperwrench.db.models import CsvExport
from paperwrench.db.models import CsvExportDocument
from paperwrench.db.models import Job
from paperwrench.db.models import JobStatus
from paperwrench.db.models import Preview
from paperwrench.db.session import session_scope
from paperwrench.errors import PaperWrenchError
from paperwrench.filters.model import CoreField
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.jobs.model import CreateJob
from paperwrench.jobs.model import CreateRollback
from paperwrench.jobs.rollback import create_rollback
from paperwrench.jobs.store import create_job
from paperwrench.jobs.store import job_view
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.transformations import Transformation
from tests.backend.unit.test_jobs import Harness
from tests.backend.unit.test_jobs import harness  # noqa: F401 - shared fixture
from tests.backend.unit.test_previews import FIELDS
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_previews import spec
from tests.backend.unit.test_transformations import core
from tests.backend.unit.test_transformations import custom

OWNER = 7
TITLE = CoreFieldRef(name=CoreField.TITLE)
TAGS = CoreFieldRef(name=CoreField.TAGS)
CORRESPONDENT = CoreFieldRef(name=CoreField.CORRESPONDENT)
CREATED = CoreFieldRef(name=CoreField.CREATED)
DEFINITIONS = {item["id"]: CustomField.model_validate(item) for item in FIELDS}
NAMES = Names({
    "tags": {1: "Urgent", 2: "=Été", 3: "a;b", 4: "Urgent"},
    "correspondent": {5: "EDF", 6: "Banque, Agence \"Nord\""},
})

# ---------------------------------------------------------------- one cell


def value_document(ref: Any, value: Any) -> Document:
    if isinstance(ref, CustomFieldRef):
        return Document(id=1, title="t", custom_fields=[{"field": ref.field_id, "value": value}])
    return Document.model_validate({"id": 1, "title": "t", ref.name.value: value})


def parse(
    cell: str, ref: Any, document: Document, dates: DateFormat = "iso"
) -> Any:
    definition = DEFINITIONS.get(ref.field_id) if isinstance(ref, CustomFieldRef) else None
    return cells.parse(cell, ref, document, definition, NAMES, dates)


def render(ref: Any, document: Document) -> str:
    definition = DEFINITIONS.get(ref.field_id) if isinstance(ref, CustomFieldRef) else None
    return cells.render(ref, document, definition, NAMES)


@pytest.mark.parametrize("text", [
    "=1+1", "+33 6", "-5", "@SUM(A1)", "\t=1", "\r=1", "  =1", "\uff1d1", "'quoted", "<b>",
    "<null>", "<empty>", "0012", "1-2", "3/4", "1E5", "12,50", "TRUE", "vrai", "mars 2024", "5 mai",
    "12 mars 2024", "Été, \"guillemets\"; point-virgule", "deux\nlignes", "deux\r\nlignes",
    " espaces ", "Facture ordinaire", "",
])
def test_text_survives_the_round_trip_exactly(text: str) -> None:
    source, blank = value_document(CustomFieldRef(field_id=1), text), Document(id=1, title="t")
    cell = render(CustomFieldRef(field_id=1), source)
    assert cell and (cell[0] not in "=+-@\t\r\uff1d") and not cell.lstrip().startswith("=")
    # Unchanged against its own document, and exact when applied to another one.
    assert parse(cell, CustomFieldRef(field_id=1), source) is None
    assert parse(cell, CustomFieldRef(field_id=1), blank).value == text


@pytest.mark.parametrize("text", ["0012", "1-2", "1E5", "TRUE", "mars 2024", "5 mai", "3/4"])
def test_text_a_spreadsheet_would_rewrite_is_marked(text: str) -> None:
    assert cells.protect(text) == f"'{text}"


def test_line_breaks_rewritten_by_a_spreadsheet_are_not_a_change() -> None:
    document = value_document(CustomFieldRef(field_id=1), "a\r\nb")
    assert parse("a\nb", CustomFieldRef(field_id=1), document) is None


@pytest.mark.parametrize("ref,value,cell", [
    (CustomFieldRef(field_id=2), "EUR12345678901234567.10", "EUR12345678901234567.10"),
    (CustomFieldRef(field_id=3), False, "false"),
    (CustomFieldRef(field_id=4), "2024-02-29", "2024-02-29"),
    (CustomFieldRef(field_id=5), "opaque", "Été [#opaque]"),
    (CustomFieldRef(field_id=6), 0, "0"),
    (CustomFieldRef(field_id=6), None, "<null>"),
    (CORRESPONDENT, 6, 'Banque, Agence "Nord" [#6]'),
    (CORRESPONDENT, 99, "[#99]"),
    (CORRESPONDENT, None, ""),
    (TAGS, [1, 2, 3], "Urgent [#1]; =Été [#2]; [#3]"),
    (TAGS, [2], "'=Été [#2]"),
    (TAGS, [], ""),
])
def test_typed_values_are_written_without_loss(ref: Any, value: Any, cell: str) -> None:
    document = value_document(ref, value)
    assert render(ref, document) == cell
    assert parse(cell, ref, document) is None


def test_absent_field_is_an_empty_cell_and_too_long_text_is_left_alone() -> None:
    ref = CustomFieldRef(field_id=1)
    assert render(ref, Document(id=1, title="t")) == ""
    document = value_document(ref, "x" * 40_000)
    assert render(ref, document) == cells.TOO_LONG
    assert parse(cells.TOO_LONG, ref, document) is None


@pytest.mark.parametrize("cell,ref,expected", [
    ("", CustomFieldRef(field_id=1), None),
    ("   ", CustomFieldRef(field_id=1), None),
    ("<absent>", CustomFieldRef(field_id=1), ("clear", "absent")),
    ("<null>", CustomFieldRef(field_id=2), ("clear", "null")),
    ("<empty>", CustomFieldRef(field_id=1), ("set", "")),
    ("<null>", CORRESPONDENT, ("clear", None)),
    ("<empty>", TAGS, ("clear", None)),
    ("'<absent>", CustomFieldRef(field_id=1), ("set", "<absent>")),
    ("VRAI", CustomFieldRef(field_id=3), ("set", True)),
    ("Non", CustomFieldRef(field_id=3), ("set", False)),
    ("Été", CustomFieldRef(field_id=5), ("set", "opaque")),
    ("EDF", CORRESPONDENT, ("set", 5)),
    ("[#5]", CORRESPONDENT, ("set", 5)),
    ("'=Été", TAGS, ("set", [2])),
    ("[#3]; [#1]", TAGS, ("set", [3, 1])),
    ("-12", CustomFieldRef(field_id=6), ("set", -12)),
])
def test_what_a_cell_asks_for(cell: str, ref: Any, expected: tuple[str, Any] | None) -> None:
    current = {"custom_field:1": "z", "custom_field:2": "EUR1.00", "core:tags": [4]}
    operation = parse(cell, ref, value_document(ref, current.get(ref.key)))
    if expected is None:
        assert operation is None
    else:
        assert operation.operation == expected[0]
        attribute = "value" if expected[0] == "set" else "state"
        assert getattr(operation, attribute) == expected[1]


@pytest.mark.parametrize("cell,ref,code", [
    ("<nul>", CustomFieldRef(field_id=1), "CSV_UNKNOWN_MARKER"),
    ("<empty>", CustomFieldRef(field_id=2), "CSV_UNKNOWN_MARKER"),
    ("<null>", TITLE, "CSV_UNKNOWN_MARKER"),
    ("Urgent", TAGS, "CSV_AMBIGUOUS_REFERENCE"),
    ("Inconnu", TAGS, "CSV_UNKNOWN_REFERENCE"),
    ("[#77]", TAGS, "CSV_UNKNOWN_REFERENCE"),
    ("Orange [#5]", CORRESPONDENT, "CSV_REFERENCE_MISMATCH"),
    ("[#1]; [#1]", TAGS, "INVALID_VALUE"),
    ("05/01/2026", CustomFieldRef(field_id=4), "CSV_INVALID_DATE"),
    ("2026-02-30", CustomFieldRef(field_id=4), "CSV_INVALID_DATE"),
    ("1", CustomFieldRef(field_id=3), "INVALID_VALUE"),
    ("1.5", CustomFieldRef(field_id=6), "INVALID_VALUE"),
    ("\uff11\uff12", CustomFieldRef(field_id=6), "INVALID_VALUE"),
])
def test_unclear_cells_are_refused(cell: str, ref: Any, code: str) -> None:
    with pytest.raises(CellError) as refused:
        parse(cell, ref, Document(id=1, title="t"))
    assert refused.value.code == code


def test_local_dates_need_an_explicit_choice() -> None:
    ref, document = CustomFieldRef(field_id=4), Document(id=1, title="t")
    assert parse("05/01/2026", ref, document, "dmy").value == "2026-01-05"
    assert parse("05/01/2026", ref, document, "mdy").value == "2026-05-01"
    assert parse("2026-01-05", ref, document, "dmy").value == "2026-01-05"


# ------------------------------------------------------------- whole file

Edit = Callable[[list[list[str]]], None]


async def exported(harness: Harness, *columns: Any, **request: Any) -> list[list[str]]:  # noqa: F811
    _, content = await service.export(
        ExportRequest.model_validate({
            "targets": {"source": "dataset", "query": {}},
            "columns": list(columns) or [core("title")], **request,
        }),
        harness.client, harness.registry, OWNER,
    )
    assert content.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(
        io.StringIO(content.decode("utf-8-sig"), newline=""),
        delimiter=request.get("delimiter", ","),
    ))


def as_file(rows: list[list[str]], delimiter: str = ",") -> bytes:
    output = io.StringIO(newline="")
    csv.writer(output, delimiter=delimiter).writerows(rows)
    return output.getvalue().encode()


async def imported(
    harness: Harness, data: bytes | list[list[str]], owner: int = OWNER,  # noqa: F811
    dates: DateFormat = "iso",
) -> ImportReport:
    content = data if isinstance(data, bytes) else as_file(data)
    return await service.read_import(
        content, dates, harness.client, harness.registry, harness.previews, owner
    )


def confirmation(report: ImportReport) -> dict[str, Any]:
    preview = report.preview
    assert preview is not None
    return {
        "preview_id": preview.id, "preview_token": preview.preview_token,
        "target_fingerprint": preview.target_fingerprint,
        "result_fingerprint": preview.result_fingerprint, "version": 1,
        "acknowledge": True, "acknowledge_external_race": True,
    }


def patches(harness: Harness) -> int:  # noqa: F811
    return sum(request.method == "PATCH" for request in harness.requests)


async def test_export_correct_apply_and_roll_back(harness: Harness) -> None:  # noqa: F811
    harness.documents.update({
        1: doc(1, title="Été, \"un\"; deux", custom_fields=[
            {"field": 2, "value": "EUR10.00"}, {"field": 99, "value": "neighbour"},
        ]),
        2: doc(2, title="=2+2", custom_fields=[{"field": 1, "value": "ligne\nsuite"}]),
        3: doc(3),
    })
    rows = await exported(harness, core("title"), custom(1), custom(2), delimiter=";")
    assert rows[0][3:] == [
        "core:title | title", "custom_field:1 | Période concernée", "custom_field:2 | Montant",
    ]
    assert [row[3] for row in rows[1:]] == ['Été, "un"; deux', "'=2+2", "Ancien"]
    # What came out changes nothing when it comes straight back.
    untouched = await imported(harness, as_file(rows, ";"))
    assert (untouched.unchanged, untouched.changed, untouched.preview) == (3, 0, None)
    assert not untouched.issues

    rows[0].append("My notes")
    rows[1] += ["to check"]
    rows[2] += [""]
    rows[3] += [""]
    rows[1][5] = "EUR12.50"
    rows[2][3:5] = ["'=3+3", "<absent>"]
    rows.append([""] * 7)
    report = await imported(harness, rows)
    assert (report.rows, report.changed, report.unchanged) == (3, 2, 1), report
    assert report.ignored_columns == ["My notes"] and report.preview is not None
    assert report.preview.requires_external_race_ack and report.preview.evaluated == 2
    assert patches(harness) == 0

    with pytest.raises(PaperWrenchError):
        service.create_import_job(
            ApplyImport(**{**confirmation(report), "acknowledge_external_race": False}), OWNER
        )
    with pytest.raises(PaperWrenchError):
        service.create_import_job(ApplyImport(**confirmation(report)), OWNER + 1)
    job_id = service.create_import_job(ApplyImport(**confirmation(report)), OWNER)
    with pytest.raises(PaperWrenchError):
        service.create_import_job(ApplyImport(**confirmation(report)), OWNER)
    harness.worker.bind(job_id, OWNER, harness.client, harness.registry)
    await harness.run()
    view = job_view(job_id, OWNER)
    assert (view.status, view.source_kind, view.total) == (JobStatus.COMPLETED, "csv", 2)
    assert patches(harness) == 2
    assert harness.documents[1]["custom_fields"] == [
        {"field": 2, "value": "EUR12.50"}, {"field": 99, "value": "neighbour"},
    ]
    assert harness.documents[2]["title"] == "=3+3"
    assert harness.documents[2]["custom_fields"] == []

    preview = await harness.previews.create(
        None, harness.client, harness.registry, rollback_of_job_id=job_id, owner_id=OWNER
    )
    rollback_id = create_rollback(job_id, CreateRollback(
        preview_id=preview.id, preview_token=preview.preview_token,
        target_fingerprint=preview.target_fingerprint,
        result_fingerprint=preview.result_fingerprint, version=1, acknowledge=True,
        acknowledge_external_race=True,
    ), OWNER)
    harness.worker.bind(rollback_id, OWNER, harness.client, harness.registry)
    await harness.run()
    assert harness.documents[2]["title"] == "=2+2"
    assert harness.documents[2]["custom_fields"] == [{"field": 1, "value": "ligne\nsuite"}]


def set_cell(row: int, column: int, value: str) -> Edit:
    def apply(rows: list[list[str]]) -> None:
        rows[row][column] = value
    return apply


@pytest.mark.parametrize("edit,code,row", [
    (set_cell(1, 1, "999"), "CSV_UNKNOWN_DOCUMENT", 2),
    (set_cell(1, 1, "abc"), "CSV_UNKNOWN_DOCUMENT", 2),
    (set_cell(2, 1, "1"), "CSV_DUPLICATE_DOCUMENT", 3),
    (set_cell(1, 2, "r0000000000000000"), "CSV_REVISION_MISMATCH", 2),
    (set_cell(2, 0, "v1:" + "0" * 32), "CSV_EXPORT_MISMATCH", 3),
    (set_cell(1, 0, "v1:" + "0" * 32), "CSV_EXPORT_UNKNOWN", None),
    (set_cell(1, 0, "v2:whatever"), "CSV_FILE_FORMAT", None),
    (set_cell(0, 1, "id"), "CSV_FILE_FORMAT", None),
    (set_cell(0, 2, "rev"), "CSV_MISSING_COLUMN", None),
    (set_cell(0, 3, "notes"), "CSV_MISSING_COLUMN", None),
    (set_cell(0, 3, "core:created"), "CSV_UNKNOWN_COLUMN", None),
    (set_cell(0, 3, "revision"), "CSV_DUPLICATE_COLUMN", None),
    (set_cell(1, 3, "x" * 129), "INVALID_VALUE", 2),
    (lambda rows: rows[2].append("extra"), "CSV_ROW_SHAPE", 3),
])
async def test_a_tampered_file_never_gets_a_preview(
    harness: Harness, edit: Edit, code: str, row: int | None,  # noqa: F811
) -> None:
    rows = await exported(harness)
    rows[2][3] = "A valid change"
    edit(rows)
    report = await imported(harness, rows)
    assert (report.issues[0].code, report.issues[0].row) == (code, row), report
    assert report.preview is None and patches(harness) == 0
    with session_scope() as session:
        assert session.scalar(select(func.count()).select_from(Preview)) == 0


async def test_changes_since_the_export_are_reported(harness: Harness) -> None:  # noqa: F811
    harness.documents[3] = doc(3)
    rows = await exported(harness)
    for row in rows[1:]:
        row[3] = "Corrected"
    harness.documents[1]["title"] = "Changed elsewhere"
    harness.documents[2]["user_can_change"] = False
    del harness.documents[3]
    report = await imported(harness, rows)
    assert [issue.code for issue in report.issues] == [
        "CSV_DOCUMENT_CHANGED", "CSV_DOCUMENT_CHANGED", "DOCUMENT_UNAVAILABLE",
    ]
    assert report.issue_count == 3 and patches(harness) == 0


async def test_document_changed_between_preview_and_apply_is_a_conflict(
    harness: Harness,  # noqa: F811
) -> None:
    rows = await exported(harness)
    rows[1][3] = "Corrected"
    report = await imported(harness, rows)
    job_id = service.create_import_job(ApplyImport(**confirmation(report)), OWNER)
    harness.worker.bind(job_id, OWNER, harness.client, harness.registry)
    harness.documents[1]["title"] = "Changed elsewhere"
    await harness.run()
    assert job_view(job_id).counts["conflict"] == 1 and patches(harness) == 0


async def test_an_export_belongs_to_one_account_and_expires(harness: Harness) -> None:  # noqa: F811
    rows = await exported(harness)
    rows[1][3] = "Corrected"
    assert (await imported(harness, rows, owner=OWNER + 1)).issues[0].code == "CSV_EXPORT_UNKNOWN"
    assert service.exports(OWNER + 1) == []
    export_id = service.exports(OWNER)[0].id
    with pytest.raises(PaperWrenchError):
        service.forget(export_id, OWNER + 1)
    with session_scope() as session:
        row = session.get(CsvExport, export_id)
        assert row is not None
        row.expires_at = utcnow() - timedelta(seconds=1)
    assert (await imported(harness, rows)).issues[0].code == "CSV_EXPORT_UNKNOWN"
    service.cleanup()
    with session_scope() as session:
        assert session.scalar(select(func.count()).select_from(CsvExportDocument)) == 0


async def test_a_field_whose_type_changed_is_refused(
    harness: Harness, monkeypatch: pytest.MonkeyPatch,  # noqa: F811
) -> None:
    rows = await exported(harness, custom(6))
    rows[1][3] = "4"
    with session_scope() as session:
        row = session.scalars(select(CsvExport)).one()
        row.columns_json = row.columns_json.replace("integer", "string")
    report = await imported(harness, rows)
    assert [(issue.code, issue.column) for issue in report.issues] == [
        ("CSV_FIELD_CHANGED", "custom_field:6")
    ]


async def test_limits(harness: Harness, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    rows = await exported(harness)
    monkeypatch.setattr("paperwrench.corrections.table.MAX_ROWS", 1)
    assert (await imported(harness, rows)).issues[0].code == "CSV_TOO_MANY_ROWS"
    for name, value, code in (
        ("MAX_ROWS", 1, "CSV_TOO_LARGE"), ("MAX_BYTES", 10, "CSV_TOO_LARGE"),
        ("MAX_EXPORTS", 1, "CSV_EXPORT_LIMIT"),
    ):
        with monkeypatch.context() as patch:
            patch.setattr(service, name, value)
            with pytest.raises(PaperWrenchError) as refused:
                await exported(harness)
            assert refused.value.code == code
    harness.documents.clear()
    with pytest.raises(PaperWrenchError) as empty:
        await exported(harness)
    assert empty.value.code == "CSV_EMPTY_SELECTION"


async def test_unreadable_files(harness: Harness) -> None:  # noqa: F811
    for data, code in (
        ("é".encode("latin-1"), "CSV_FILE_ENCODING"), (b"", "CSV_FILE_FORMAT"),
        (b"document_id,paperwrench_export,revision\n", "CSV_FILE_FORMAT"),
        (b'document_id,paperwrench_export,revision\n1,"open', "CSV_FILE_FORMAT"),
    ):
        assert (await imported(harness, data)).issues[0].code == code


async def test_an_import_preview_cannot_be_applied_as_a_transformation(
    harness: Harness,  # noqa: F811
) -> None:
    rows = await exported(harness)
    rows[1][3] = "Corrected"
    report = await imported(harness, rows)
    with pytest.raises(PaperWrenchError):
        create_job(CreateJob(
            **confirmation(report), transformation=Transformation.model_validate(spec())
        ), OWNER)
    transformation = Transformation.model_validate(spec())
    ordinary = await harness.previews.create(
        transformation, harness.client, harness.registry, owner_id=OWNER
    )
    with pytest.raises(PaperWrenchError):
        service.create_import_job(
            ApplyImport(**confirmation(ImportReport(preview=ordinary))), OWNER
        )
    with session_scope() as session:
        assert session.scalar(select(func.count()).select_from(Job)) == 0


def test_the_upload_is_bounded_while_it_is_read(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("paperwrench.api.v1.corrections.MAX_BYTES", 100)
    response = client.post("/api/v1/corrections/imports", content=b"x" * 101)
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "CSV_TOO_LARGE"
    assert client.get("/api/v1/corrections/exports").json() == []
    assert client.delete("/api/v1/corrections/exports/nope").status_code == 404


async def test_one_import_at_a_time_builds_a_preview(harness: Harness) -> None:  # noqa: F811
    rows = await exported(harness)
    rows[1][3] = "Corrected"
    results = await asyncio.gather(
        imported(harness, rows), imported(harness, rows), return_exceptions=True
    )
    assert sum(isinstance(result, ImportReport) for result in results) == 1
