"""The CSV file itself: its fixed columns, its delimiter and its rows."""

from __future__ import annotations

import csv
import io
from collections.abc import Iterable
from dataclasses import dataclass

from paperwrench.corrections.model import MAX_ROWS
from paperwrench.corrections.model import ImportIssue
from paperwrench.corrections.model import IssueCode

EXPORT_COLUMN = "paperwrench_export"
DOCUMENT_COLUMN = "document_id"
REVISION_COLUMN = "revision"
FIXED_COLUMNS = (EXPORT_COLUMN, DOCUMENT_COLUMN, REVISION_COLUMN)
FORMAT = "v1"
_DELIMITERS = ",;\t"


@dataclass
class Row:
    number: int
    cells: dict[str, str]


@dataclass
class Table:
    #: Column identities in file order. A field column is known by its key alone.
    columns: list[str]
    rows: list[Row]
    issues: list[ImportIssue]


class FileRejected(Exception):
    def __init__(self, code: IssueCode, column: str | None = None) -> None:
        super().__init__(code)
        self.issue = ImportIssue(code=code, column=column)


def short_revision(revision: str) -> str:
    # The letter keeps a spreadsheet from reading 12e45... as a number.
    return f"r{revision[:16]}"


def header(key: str, label: str) -> str:
    return f"{key} | {' '.join(label.split())}"


def write(columns: list[str], rows: Iterable[list[str]], delimiter: str) -> bytes:
    output = io.StringIO(newline="")
    writer = csv.writer(output, delimiter=delimiter, lineterminator="\r\n")
    writer.writerow([*FIXED_COLUMNS, *columns])
    writer.writerows(rows)
    # The mark makes spreadsheets read accents correctly.
    return ("\ufeff" + output.getvalue()).encode("utf-8")


def read(data: bytes) -> Table:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise FileRejected(IssueCode.FILE_ENCODING) from exc
    first = text.split("\n", 1)[0]
    delimiter = next(
        (item for item in _DELIMITERS if DOCUMENT_COLUMN in first.replace('"', "").split(item)),
        None,
    )
    if delimiter is None:
        raise FileRejected(IssueCode.FILE_FORMAT)
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    try:
        # What follows the bar is a label for people.
        columns = [cell.split("|", 1)[0].strip() for cell in next(reader)]
        for column in FIXED_COLUMNS:
            if column not in columns:
                raise FileRejected(IssueCode.MISSING_COLUMN, column)
        named = [column for column in columns if column]
        for column in named:
            if named.count(column) > 1:
                raise FileRejected(IssueCode.DUPLICATE_COLUMN, column)
        rows: list[Row] = []
        issues: list[ImportIssue] = []
        for number, cells in enumerate(reader, start=2):
            if not any(cell.strip() for cell in cells):
                continue
            if len(rows) + len(issues) >= MAX_ROWS:
                raise FileRejected(IssueCode.TOO_MANY_ROWS)
            if len(cells) != len(columns):
                issues.append(ImportIssue(code=IssueCode.ROW_SHAPE, row=number))
                continue
            rows.append(Row(number, dict(zip(columns, cells, strict=True))))
    except csv.Error as exc:
        raise FileRejected(IssueCode.FILE_FORMAT) from exc
    return Table(named, rows, issues)
