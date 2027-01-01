"""From the labels of many documents to a short organization.

The model only says which labels mean the same thing. What a proposal stands on is
counted here, and a label the model forgot or invented changes nothing.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from dataclasses import field
from typing import Any

from pydantic import ValidationError

from paperwrench.cleanup.names import close_names
from paperwrench.cleanup.names import words
from paperwrench.organization.model import DetailFormat
from paperwrench.organization.model import ItemKind
from paperwrench.organization.model import PlanItem
from paperwrench.organization.model import Reading
from paperwrench.organization.reading import general
from paperwrench.paperless.models import CustomFieldDataType

#: At most this many of each, most frequent first: a plan nobody can read helps nobody.
LIMITS = {ItemKind.TYPE: 15, ItemKind.TAG: 15, ItemKind.FIELD: 10}
#: From this many readings on, one document alone does not justify an item.
ENOUGH = 10
#: Synonyms are few. A small model that puts everything together is not believed.
MAX_SYNONYMS = 5
#: Names that say nothing: every document has a type and a date.
EMPTY_NAMES = {"document", "documents", "type", "date", "type de document", "document type"}


@dataclass
class Group:
    name: str
    documents: set[int] = field(default_factory=set)
    labels: Counter[str] = field(default_factory=Counter)
    formats: Counter[DetailFormat] = field(default_factory=Counter)

    def absorb(self, other: Group) -> None:
        self.documents |= other.documents
        self.labels += other.labels
        self.formats += other.formats


@dataclass(frozen=True)
class Known:
    """An item Paperless already has."""

    id: int
    name: str
    data_type: CustomFieldDataType | None = None


def same_name(name: str) -> str:
    return " ".join(sorted(words(name)))


def says_nothing(name: str) -> bool:
    return " ".join(name.casefold().split()) in EMPTY_NAMES


def _grouped(found: Iterable[tuple[int, str, DetailFormat | None]]) -> list[Group]:
    """One group per spelling, then per name that differs by an accent or a letter."""
    groups: dict[str, Group] = {}
    for document_id, label, format_ in found:
        group = groups.setdefault(same_name(label), Group(label))
        group.documents.add(document_id)
        group.labels[label] += 1
        if format_ is not None:
            group.formats[format_] += 1
    numbered = dict(enumerate(groups.values()))
    for close in close_names({number: group.name for number, group in numbered.items()}):
        first = numbered[close[0]]
        for number in close[1:]:
            first.absorb(numbered.pop(number))
    for group in numbered.values():
        group.name = group.labels.most_common(1)[0][0]
    return list(numbered.values())


def collect(readings: list[Reading]) -> dict[ItemKind, list[Group]]:
    return {
        ItemKind.TYPE: _grouped(
            (item.document_id, item.kind, None) for item in readings if item.kind
        ),
        ItemKind.TAG: _grouped(
            (item.document_id, item.subject, None) for item in readings if item.subject
        ),
        ItemKind.FIELD: _grouped(
            (item.document_id, detail.name, detail.format)
            for item in readings for detail in item.details
        ),
    }


def merge(groups: list[Group], answer: Any, known: list[Known]) -> list[Group]:
    """Apply the model's groups. Unknown or already used labels are ignored.

    The name is one of the labels or one Paperless has, never a word of the model's own.
    """
    existing = {same_name(item.name) for item in known}
    waiting = {same_name(label): group for group in groups for label in group.labels}
    merged: list[Group] = []
    for entry in answer if isinstance(answer, list) else []:
        if not isinstance(entry, dict) or not isinstance(entry.get("labels"), list):
            continue
        name = general(entry.get("name"))
        members: list[Group] = []
        for label in entry["labels"]:
            group = waiting.get(same_name(label)) if isinstance(label, str) else None
            if group is not None and all(group is not member for member in members):
                members.append(group)
        if not members or len(members) > min(MAX_SYNONYMS, max(2, len(groups) // 2)):
            continue
        # Two names Paperless has are two things: merging them is for the cleanup page.
        if sum(same_name(member.name) in existing for member in members) > 1:
            continue
        keys = {same_name(label) for member in members for label in member.labels}
        if not name or same_name(name) not in keys | existing:
            if len(members) < 2:
                continue
            name = max(members, key=lambda member: len(member.documents)).name
        total = Group(name)
        for member in members:
            total.absorb(member)
        waiting = {
            key: group for key, group in waiting.items()
            if all(group is not member for member in members)
        }
        merged.append(total)
    left = {id(group): group for group in waiting.values()}
    # Two answers of the model can carry the same name.
    result: dict[str, Group] = {}
    for group in [*merged, *left.values()]:
        first = result.setdefault(same_name(group.name), group)
        if first is not group:
            first.absorb(group)
    return list(result.values())


def _item(kind: ItemKind, group: Group, known: dict[str, Known]) -> PlanItem | None:
    existing = known.get(same_name(group.name))
    data_type = None
    if kind is ItemKind.FIELD:
        data_type = existing.data_type if existing else (
            group.formats.most_common(1)[0][0].data_type
        )
    name = existing.name if existing else group.name
    try:
        return PlanItem(
            kind=kind, name=name, data_type=data_type,
            existing_id=existing.id if existing else None, documents=len(group.documents),
            seen_as=[
                label for label, _ in group.labels.most_common()
                if same_name(label) != same_name(name)
            ][:5],
        )
    except ValidationError:
        # An existing name longer than a label: it needs no proposal.
        return None


def build(
    groups: dict[ItemKind, list[Group]], known: dict[ItemKind, list[Known]], readings: int
) -> list[PlanItem]:
    items: list[PlanItem] = []
    types: set[str] = set()
    for kind in ItemKind:
        existing = {same_name(item.name): item for item in reversed(known[kind])}
        chosen = []
        for group in sorted(groups[kind], key=lambda item: -len(item.documents)):
            key = same_name(group.name)
            if says_nothing(group.name) and key not in existing:
                continue
            if len(group.documents) < 2 and readings >= ENOUGH and key not in existing:
                continue
            if kind is ItemKind.TAG and key in types:
                # A tag repeating the document type sorts nothing.
                continue
            item = _item(kind, group, existing)
            if item is not None:
                chosen.append(item)
                if kind is ItemKind.TYPE:
                    types.add(key)
        items.extend(chosen[:LIMITS[kind]])
    return items
