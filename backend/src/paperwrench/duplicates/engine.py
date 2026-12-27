"""Pure normalization and grouping. Cost grows with documents, not with pairs."""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from collections.abc import Iterable
from typing import Any

from paperwrench.duplicates.model import Criterion
from paperwrench.duplicates.model import DuplicateCriteria
from paperwrench.filters.catalog import FieldType
from paperwrench.filters.model import FieldRef
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.schemas.service import read_cell

#: Part of the criteria identity: a change here reopens past decisions.
NORMALIZATION_VERSION = 1

_EXTENSION = re.compile(r"\.(?:pdf|png|jpe?g|tiff?|docx?|odt|eml)$")
_COPY_MARK = re.compile(r"(?:\s*\(\d{1,2}\)|[\s_-]+(?:copie|copy))$")


def _plain(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    return "".join(char for char in decomposed if not unicodedata.combining(char)).strip()


def normalize_title(title: str) -> str:
    """Ignore case, accents, punctuation, a file extension and copy marks."""
    text = _plain(title)
    previous = None
    while text != previous:
        previous = text
        text = _COPY_MARK.sub("", _EXTENSION.sub("", text)).strip()
    return " ".join(re.findall(r"[^\W_]+", text))


def normalize_reference(reference: str) -> str:
    """``FA-2026/001`` and ``fa 2026 001`` are the same reference."""
    return "".join(re.findall(r"[^\W_]+", _plain(reference)))


def observed_values(
    document: Document, criteria: DuplicateCriteria, definitions: dict[int, CustomField]
) -> dict[Criterion, tuple[Any, str | None]]:
    """Each criterion's shown value and its normalized form, ``None`` when unusable."""

    def cell(field: FieldRef, field_type: FieldType) -> tuple[Any, str | None]:
        found = read_cell(field, field_type, document, definitions)
        if not found.filled or found.value is None:
            return found.actual, None
        if found.currency is not None:
            return f"{found.currency}{found.value}", f"{found.currency}{found.value}"
        return found.actual, str(found.value)

    correspondent = None if document.correspondent is None else str(document.correspondent)
    values: dict[Criterion, tuple[Any, str | None]] = {
        Criterion.CORRESPONDENT: (document.correspondent, correspondent),
        Criterion.TITLE: (document.title, normalize_title(document.title) or None),
        Criterion.DATE: cell(criteria.date_field, FieldType.DATE),
    }
    if criteria.amount_field is not None:
        values[Criterion.AMOUNT] = cell(criteria.amount_field, FieldType.MONETARY)
    if criteria.reference_field is not None:
        shown, text = cell(criteria.reference_field, FieldType.TEXT)
        values[Criterion.REFERENCE] = (shown, normalize_reference(text or "") or None)
    return values


def group(blocks: Iterable[list[int]]) -> list[list[int]]:
    """Join documents linked directly or through others. Sorted, two or more each."""
    parent: dict[int, int] = {}

    def root(item: int) -> int:
        parent.setdefault(item, item)
        while parent[item] != item:
            parent[item] = parent[parent[item]]
            item = parent[item]
        return item

    for block in blocks:
        first = root(block[0])
        for item in block[1:]:
            parent[root(item)] = first
    groups: dict[int, list[int]] = defaultdict(list)
    for item in parent:
        groups[root(item)].append(item)
    return sorted(sorted(members) for members in groups.values() if len(members) > 1)
