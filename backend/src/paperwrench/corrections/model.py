"""Contracts of the CSV round trip. See docs/csv-corrections.md."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import model_validator

from paperwrench.filters.model import FieldRef
from paperwrench.jobs.model import CreateRollback
from paperwrench.previews.model import CreatedPreview
from paperwrench.transformations.model import Targets

MAX_ROWS = 5_000
MAX_COLUMNS = 50
MAX_BYTES = 10 * 1024 * 1024
MAX_EXPORTS = 10
MAX_ISSUES = 200
TTL_DAYS = 7

DateFormat = Literal["iso", "dmy", "mdy"]


class ExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    targets: Targets
    columns: list[FieldRef] = Field(min_length=1, max_length=MAX_COLUMNS)
    delimiter: Literal[",", ";"] = ","

    @model_validator(mode="after")
    def unique_columns(self) -> ExportRequest:
        keys = [column.key for column in self.columns]
        if len(set(keys)) != len(keys):
            raise ValueError("Each column may appear only once.")
        return self


class ExportColumn(BaseModel):
    """A column as it was exported. A field whose type changed is refused later."""

    field: FieldRef
    data_type: str | None = None


class ExportView(BaseModel):
    id: str
    created_at: datetime
    expires_at: datetime
    documents: int
    columns: list[ExportColumn]


class IssueCode(StrEnum):
    # The whole file
    FILE_ENCODING = "CSV_FILE_ENCODING"
    FILE_FORMAT = "CSV_FILE_FORMAT"
    TOO_MANY_ROWS = "CSV_TOO_MANY_ROWS"
    EXPORT_UNKNOWN = "CSV_EXPORT_UNKNOWN"
    # A column
    MISSING_COLUMN = "CSV_MISSING_COLUMN"
    DUPLICATE_COLUMN = "CSV_DUPLICATE_COLUMN"
    UNKNOWN_COLUMN = "CSV_UNKNOWN_COLUMN"
    FIELD_CHANGED = "CSV_FIELD_CHANGED"
    # A row
    ROW_SHAPE = "CSV_ROW_SHAPE"
    EXPORT_MISMATCH = "CSV_EXPORT_MISMATCH"
    UNKNOWN_DOCUMENT = "CSV_UNKNOWN_DOCUMENT"
    DUPLICATE_DOCUMENT = "CSV_DUPLICATE_DOCUMENT"
    REVISION_MISMATCH = "CSV_REVISION_MISMATCH"
    DOCUMENT_CHANGED = "CSV_DOCUMENT_CHANGED"
    DOCUMENT_UNAVAILABLE = "DOCUMENT_UNAVAILABLE"
    DOCUMENT_NOT_EDITABLE = "DOCUMENT_NOT_EDITABLE"
    # A cell
    UNKNOWN_MARKER = "CSV_UNKNOWN_MARKER"
    INVALID_DATE = "CSV_INVALID_DATE"
    INVALID_VALUE = "INVALID_VALUE"
    UNKNOWN_REFERENCE = "CSV_UNKNOWN_REFERENCE"
    AMBIGUOUS_REFERENCE = "CSV_AMBIGUOUS_REFERENCE"
    REFERENCE_MISMATCH = "CSV_REFERENCE_MISMATCH"


class ImportIssue(BaseModel):
    code: IssueCode
    #: Row as a spreadsheet numbers it: the header is row 1.
    row: int | None = None
    document_id: int | None = None
    column: str | None = None


class ImportReport(BaseModel):
    """Either every row is usable and there is a preview, or nothing is staged."""

    rows: int = 0
    changed: int = 0
    unchanged: int = 0
    ignored_columns: list[str] = Field(default_factory=list)
    issues: list[ImportIssue] = Field(default_factory=list)
    issue_count: int = 0
    preview: CreatedPreview | None = None


class ApplyImport(CreateRollback):
    """Same confirmation as a rollback: a staged preview, never caller-supplied values."""
