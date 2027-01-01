"""Which copy to keep, and what would be lost with the others. Reads nothing by itself."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from dataclasses import field
from typing import Any
from typing import Literal

from pydantic import BaseModel

from paperwrench.paperless.errors import PaperlessValidationError
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import CustomFieldValueKind
from paperwrench.paperless.models import Document
from paperwrench.paperless.models import DocumentNote
from paperwrench.paperless.models import TypedCustomFieldValue
from paperwrench.paperless.value_validation import validate_custom_present
from paperwrench.transformations.model import CoreValue
from paperwrench.transformations.model import FieldValue

KeepReason = Literal["chosen", "most_complete", "most_recent"]

#: Single references a copy can give to the document kept.
REFERENCES = ("correspondent", "document_type", "storage_path")
NOTES_KEY = "core:notes"


class Extra(BaseModel):
    """Something a copy holds and the document kept does not."""

    field_key: str
    value: FieldValue
    #: The other value of the document kept, when it has one. It is never replaced.
    kept: FieldValue | None = None
    copyable: bool


class DisposalMember(BaseModel):
    document_id: int
    title: str
    revision: str
    #: Number of things filled in: what makes one copy more complete than another.
    information: int
    #: Belongs to someone else: this account would not see it in the trash.
    shared: bool
    extras: list[Extra]


class DisposalPlan(BaseModel):
    keep: int
    reason: KeepReason
    #: ``False`` only when Paperless says so. It still decides for each document.
    can_delete: bool
    members: list[DisposalMember]


@dataclass
class Additions:
    """What to write on the document kept, gathered from the copies in order."""

    core: dict[str, Any] = field(default_factory=dict)
    custom: dict[int, Any] = field(default_factory=dict)
    notes: list[DocumentNote] = field(default_factory=list)


def _filled(value: Any) -> bool:
    return value is not None and value != "" and value != []


def information(document: Document, inbox: set[int]) -> int:
    singles = (*REFERENCES, "archive_serial_number")
    return (
        sum(getattr(document, name) is not None for name in singles)
        + len(set(document.tags) - inbox)
        + sum(_filled(item.value) for item in document.custom_fields)
        + len(document.notes)
    )


def suggest(documents: Sequence[Document], inbox: set[int]) -> tuple[int, KeepReason]:
    """The most complete copy, or the most recent one when they are equal."""
    scores = {item.id: information(item, inbox) for item in documents}
    best = max(scores.values())
    first = [key for key, score in scores.items() if score == best]
    return max(first), "most_complete" if len(first) < len(scores) else "most_recent"


def _core(raw: Any) -> CoreValue:
    return CoreValue(kind=CustomFieldValueKind.PRESENT, raw=raw)


def _same(left: TypedCustomFieldValue, right: TypedCustomFieldValue) -> bool:
    return left.raw == right.raw or (left.monetary is not None and left.monetary == right.monetary)


def _writable(value: Any, definition: CustomField) -> bool:
    try:
        validate_custom_present(value, definition)
    except PaperlessValidationError:
        return False
    return True


def compare(
    keep: Document, copies: Sequence[Document], definitions: dict[int, CustomField],
    inbox: set[int],
) -> tuple[dict[int, list[Extra]], Additions]:
    """What each copy has alone, and what can be written on the document kept.

    A value of the document kept is never replaced. Between two copies, the first
    one wins and the other value is listed as different.
    """
    editable = keep.user_can_change is True
    added = Additions()
    references = {name: getattr(keep, name) for name in REFERENCES}
    tags = set(keep.tags)
    custom = {item.field: item for item in keep.custom_fields if _filled(item.value)}
    notes = {item.note.strip() for item in keep.notes}
    extras: dict[int, list[Extra]] = {}
    for copy in copies:
        found: list[Extra] = []
        for name in REFERENCES:
            value = getattr(copy, name)
            if value is None or value == references[name]:
                continue
            free = references[name] is None
            found.append(Extra(
                field_key=f"core:{name}", value=_core(value),
                kept=None if free else _core(references[name]), copyable=free and editable,
            ))
            if free and editable:
                references[name] = added.core[name] = value
        if missing := sorted(set(copy.tags) - tags - inbox):
            found.append(Extra(field_key="core:tags", value=_core(missing), copyable=editable))
            if editable:
                tags.update(missing)
                added.core["tags"] = [
                    *keep.tags, *sorted(tags - set(keep.tags)),
                ]
        if copy.archive_serial_number is not None:
            # Unique in Paperless, trash included: it cannot be on both.
            found.append(Extra(
                field_key="core:archive_serial_number", value=_core(copy.archive_serial_number),
                kept=(
                    None if keep.archive_serial_number is None
                    else _core(keep.archive_serial_number)
                ),
                copyable=False,
            ))
        for item in copy.custom_fields:
            definition = definitions.get(item.field)
            if definition is None or not _filled(item.value):
                continue
            typed = definition.typed_value(item)
            held = custom.get(item.field)
            if held is not None:
                current = definition.typed_value(held)
                if not _same(typed, current):
                    found.append(Extra(
                        field_key=f"custom_field:{item.field}", value=typed, kept=current,
                        copyable=False,
                    ))
                continue
            copyable = editable and _writable(item.value, definition)
            found.append(Extra(
                field_key=f"custom_field:{item.field}", value=typed, copyable=copyable
            ))
            if copyable:
                custom[item.field] = item
                added.custom[item.field] = item.value
        for note in copy.notes:
            if not note.note.strip() or note.note.strip() in notes:
                continue
            found.append(Extra(field_key=NOTES_KEY, value=_core(note.note), copyable=editable))
            if editable:
                notes.add(note.note.strip())
                added.notes.append(note)
        extras[copy.id] = found
    return extras, added
