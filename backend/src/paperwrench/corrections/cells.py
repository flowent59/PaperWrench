"""How one value is written in a cell and read back. Pure, no I/O.

* An empty cell changes nothing. Clearing a value takes an explicit marker.
* A leading apostrophe marks literal text. It is added to text a spreadsheet
  would run as a formula or turn into a number or a date, and removed once.
* References are written ``Name [#id]``. The ID decides; a name that no longer
  matches it is refused instead of guessed.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import date
from typing import Any

from paperwrench.corrections.model import DateFormat
from paperwrench.corrections.model import IssueCode
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import FieldRef
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.transformations.model import ClearOperation
from paperwrench.transformations.model import SetOperation

ABSENT = "<absent>"
NULL = "<null>"
EMPTY = "<empty>"
#: Written instead of a text no spreadsheet cell can hold. Reads as "unchanged".
TOO_LONG = "<too_long>"
MAX_CELL = 32_000

REFERENCES = ("correspondent", "document_type", "storage_path")
EDITABLE_CORE = ("title", "created", "archive_serial_number", "tags", *REFERENCES)

#: Also the full-width forms, which some spreadsheets run too.
_TRIGGERS = "=+-@\t\r\n\uff1d\uff0b\uff0d\uff20"
_TRUE = {"true", "vrai", "yes", "oui"}
_FALSE = {"false", "faux", "no", "non"}
#: Text a spreadsheet silently rewrites: 0012, 1-2, 1E5, "mars 2024", "5 mai", TRUE.
_REINTERPRETED = re.compile(
    r"[\d\s.,:/+\-eE%€$£()]*\d[\d\s.,:/+\-eE%€$£()]*"
    r"|[^\W\d]+\.?[ \-/]?\d{1,4}"
    r"|\d{1,2}[ \-/]?[^\W\d]+\.?([ \-/]?\d{1,4})?"
    r"|true|false|vrai|faux",
    re.IGNORECASE,
)
_REFERENCE = re.compile(r"(?P<name>.*?)\s*\[#(?P<id>[^\[\]]+)\]", re.DOTALL)
_DATES: dict[str, re.Pattern[str]] = {
    "iso": re.compile(r"(?P<y>\d{4})-(?P<m>\d{2})-(?P<d>\d{2})"),
    "dmy": re.compile(r"(?P<d>\d{1,2})/(?P<m>\d{1,2})/(?P<y>\d{4})"),
    "mdy": re.compile(r"(?P<m>\d{1,2})/(?P<d>\d{1,2})/(?P<y>\d{4})"),
}


class CellError(Exception):
    def __init__(self, code: IssueCode) -> None:
        super().__init__(code)
        self.code = code


@dataclass
class Names:
    """Current names by field name ("tags", "correspondent"...), then by ID."""

    by_field: dict[str, dict[Any, str]] = dataclass_field(default_factory=dict)

    def of(self, ref: FieldRef, definition: CustomField | None) -> dict[Any, str]:
        if isinstance(ref, CoreFieldRef):
            return self.by_field.get(ref.name.value, {})
        options = definition.select_options if definition else []
        return {option.get("id"): str(option.get("label", "")) for option in options}


def protect(text: str) -> str:
    """Make a spreadsheet keep this text as it is."""
    first = text.lstrip(" ")[:1]
    if text[:1] in ("'", "<") or (first and first in _TRIGGERS) or _REINTERPRETED.fullmatch(
        text.strip()
    ):
        return f"'{text}"
    return text


def _same_text(left: str, right: str) -> bool:
    """Spreadsheets rewrite the line breaks inside a cell."""
    return left.replace("\r\n", "\n").replace("\r", "\n") == right.replace(
        "\r\n", "\n"
    ).replace("\r", "\n")


def _reference(identifier: Any, names: dict[Any, str]) -> str:
    name = names.get(identifier)
    if not name or name != name.strip() or any(char in name for char in ";[]\r\n"):
        return f"[#{identifier}]"
    return f"{name} [#{identifier}]"


def _type(ref: FieldRef, definition: CustomField | None) -> str:
    if isinstance(ref, CustomFieldRef):
        kind = str(definition.data_type) if definition else ""
        return "text" if kind in ("string", "longtext") else kind
    name = ref.name.value
    if name in REFERENCES:
        return "reference"
    return {"title": "text", "created": "date", "archive_serial_number": "integer"}.get(name, name)


def _raw(ref: FieldRef, document: Document) -> tuple[bool, Any]:
    """Whether the field is there at all, and its value."""
    if isinstance(ref, CoreFieldRef):
        return True, getattr(document, ref.name.value)
    for entry in document.custom_fields:
        if entry.field == ref.field_id:
            return True, entry.value
    return False, None


def render(
    ref: FieldRef, document: Document, definition: CustomField | None, names: Names
) -> str:
    """The cell for a current value. Empty when there is no value to show."""
    exists, value = _raw(ref, document)
    if not exists:
        return ""
    if value is None:
        return NULL if isinstance(ref, CustomFieldRef) else ""
    kind = _type(ref, definition)
    if kind == "tags":
        known = names.of(ref, definition)
        text = protect("; ".join(_reference(tag, known) for tag in value))
    elif kind in ("reference", "select"):
        text = protect(_reference(value, names.of(ref, definition)))
    elif kind == "text":
        text = EMPTY if value == "" else protect(str(value))
    elif kind == "boolean":
        text = "true" if value is True else "false"
    elif kind == "date":
        text = str(value)[:10]
    elif kind == "integer":
        text = str(value)
    else:
        # A formula cannot hide in an amount, but a malformed one could be anything.
        text = str(value)
        text = protect(text) if text[:1] and text[:1] in _TRIGGERS + "'<" else text
    return TOO_LONG if len(text) > MAX_CELL else text


def _resolve(text: str, names: dict[Any, str]) -> Any:
    match = _REFERENCE.fullmatch(text)
    if match is None:
        found = [identifier for identifier, name in names.items() if name == text]
        if len(found) > 1:
            raise CellError(IssueCode.AMBIGUOUS_REFERENCE)
        if not found:
            raise CellError(IssueCode.UNKNOWN_REFERENCE)
        return found[0]
    wanted = match["id"].strip()
    for identifier, name in names.items():
        if str(identifier) == wanted:
            if match["name"].strip() not in ("", name.strip()):
                raise CellError(IssueCode.REFERENCE_MISMATCH)
            return identifier
    raise CellError(IssueCode.UNKNOWN_REFERENCE)


def _date(text: str, date_format: DateFormat) -> str:
    for accepted in dict.fromkeys(("iso", date_format)):
        if match := _DATES[accepted].fullmatch(text):
            try:
                return date(int(match["y"]), int(match["m"]), int(match["d"])).isoformat()
            except ValueError:
                break
    raise CellError(IssueCode.INVALID_DATE)


def _marker(text: str, ref: FieldRef, kind: str) -> SetOperation | ClearOperation:
    if isinstance(ref, CustomFieldRef):
        if text == ABSENT:
            return ClearOperation(field=ref, state="absent")
        if text == NULL:
            return ClearOperation(field=ref, state="null")
        if text == EMPTY and kind == "text":
            return SetOperation(field=ref, value="")
    elif (text == NULL and (kind == "reference" or ref.name == "archive_serial_number")) or (
        text == EMPTY and kind == "tags"
    ):
        return ClearOperation(field=ref)
    raise CellError(IssueCode.UNKNOWN_MARKER)


def parse(
    cell: str,
    ref: FieldRef,
    document: Document,
    definition: CustomField | None,
    names: Names,
    date_format: DateFormat,
) -> SetOperation | ClearOperation | None:
    """What a cell asks for, or ``None`` when it asks for nothing."""
    if not cell.strip() or _same_text(cell, render(ref, document, definition, names)):
        return None
    kind = _type(ref, definition)
    literal = cell.startswith("'")
    text = cell[1:] if literal else cell
    if kind == "text":
        if not literal and text.startswith("<"):
            return _marker(text.strip(), ref, kind)
        _, current = _raw(ref, document)
        # The apostrophe was removed, but the text is the current one.
        if isinstance(current, str) and _same_text(text, current):
            return None
        return SetOperation(field=ref, value=text)
    text = text.strip()
    if not literal and text.startswith("<"):
        return _marker(text, ref, kind)
    if kind == "tags":
        parts = [part.strip() for part in text.split(";") if part.strip()]
        tags = [_resolve(part, names.of(ref, definition)) for part in parts]
        if not tags or len(set(tags)) != len(tags):
            raise CellError(IssueCode.INVALID_VALUE)
        if set(tags) == set(document.tags):
            return None
        return SetOperation(field=ref, value=tags)
    if kind in ("reference", "select"):
        return SetOperation(field=ref, value=_resolve(text, names.of(ref, definition)))
    if kind == "date":
        return SetOperation(field=ref, value=_date(text, date_format))
    if kind == "boolean":
        lowered = text.casefold()
        if lowered not in _TRUE | _FALSE:
            raise CellError(IssueCode.INVALID_VALUE)
        return SetOperation(field=ref, value=lowered in _TRUE)
    if kind == "integer":
        if not re.fullmatch(r"-?[0-9]{1,18}", text):
            raise CellError(IssueCode.INVALID_VALUE)
        return SetOperation(field=ref, value=int(text))
    return SetOperation(field=ref, value=text)
