"""Coverage staging and the grid computed from it.

The scan stores which period and group each document belongs to. Deadlines and
exceptions are applied when the grid is read, so they need no new scan.
"""

from __future__ import annotations

import json
from datetime import UTC
from datetime import date
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy.orm import Session

from paperwrench.db.models import ExpectationException
from paperwrench.db.models import QualityScanEntry as Row
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.expectations.engine import Evidence
from paperwrench.expectations.engine import cell_state
from paperwrench.expectations.engine import period_key
from paperwrench.expectations.engine import periods
from paperwrench.expectations.model import MAX_PERIODS
from paperwrench.expectations.model import CoverageCell
from paperwrench.expectations.model import ExpectationDefinition
from paperwrench.expectations.model import Frequency
from paperwrench.expectations.model import GroupValue
from paperwrench.expectations.model import PeriodField
from paperwrench.expectations.model import PeriodReading
from paperwrench.expectations.model import PeriodView
from paperwrench.expectations.reading import read_period
from paperwrench.filters import build_catalog
from paperwrench.filters.catalog import FieldCatalog
from paperwrench.filters.catalog import FieldType
from paperwrench.filters.catalog import UnknownFieldError
from paperwrench.filters.model import CoreField
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import DatasetQuery
from paperwrench.filters.model import FieldRef
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.scans.model import Entry
from paperwrench.scans.service import digest
from paperwrench.schemas.service import read_cell
from paperwrench.schemas.service import resolve_date

#: Key of a document whose period field holds no readable period.
UNDATED = "?"
UNGROUPED = "ungrouped"
OTHER = "other"

_GROUP_TYPES = frozenset({
    FieldType.TEXT, FieldType.SELECT, FieldType.REFERENCE, FieldType.INTEGER,
})


#: Text a person may have written a period in.
_WRITTEN_TYPES = frozenset({FieldType.TEXT, FieldType.LONG_TEXT, FieldType.SELECT})
#: Unread values shown for each field that could give the period.
_EXAMPLES = 3


def group_bucket(index: int) -> str:
    return f"group:{index}"


def group_key(value: GroupValue | None) -> str:
    """Stable identity that keeps the number 1 and the text "1" apart."""
    return "" if value is None else json.dumps(value, ensure_ascii=False)


def groups_of(definition: ExpectationDefinition) -> list[GroupValue | None]:
    """Expected groups, or the single unnamed one."""
    return [*definition.expected_groups] or [None]


def today_in(definition: ExpectationDefinition) -> date:
    return datetime.now(UTC).astimezone(ZoneInfo(definition.timezone)).date()


def expected_periods(definition: ExpectationDefinition, today: date) -> list[PeriodView]:
    return periods(
        definition.start, definition.end, definition.frequency, definition.grace_days, today
    )


def _invalid(message: str) -> PaperWrenchError:
    return PaperWrenchError(message, status_code=422, code=ErrorCode.VALIDATION_ERROR)


def group_type(definition: ExpectationDefinition, catalog: FieldCatalog) -> FieldType | None:
    if definition.group_by is None:
        return None
    try:
        resolved = catalog.resolve(definition.group_by)
    except UnknownFieldError as exc:
        raise _invalid(f"Field {definition.group_by.key} no longer exists.") from exc
    kind = resolved.field_type
    if kind not in _GROUP_TYPES:
        raise _invalid(f"Documents cannot be grouped by {definition.group_by.key}.")
    wanted = int if kind in {FieldType.REFERENCE, FieldType.INTEGER} else str
    for value in definition.expected_groups:
        if type(value) is not wanted or (
            kind is FieldType.SELECT and value not in resolved.select_option_ids
        ):
            raise _invalid(f"An expected group is not a value of {definition.group_by.key}.")
    return kind


def period_type(field: FieldRef, catalog: FieldCatalog) -> FieldType:
    """The type of a field that can give a period."""
    try:
        kind = catalog.resolve(field).field_type
    except UnknownFieldError as exc:
        raise _invalid(f"Field {field.key} no longer exists.") from exc
    return kind if kind in _WRITTEN_TYPES else resolve_date(field, catalog)


def period_value(
    field: FieldRef, kind: FieldType, document: Document, definitions: dict[int, CustomField]
) -> Any:
    """What the document holds, as a person reads it: a select option has its name."""
    actual = read_cell(field, kind, document, definitions).actual
    if kind is FieldType.SELECT and isinstance(field, CustomFieldRef) and isinstance(actual, str):
        return definitions[field.field_id].option_label(actual) or actual
    return actual


def document_period(
    field: FieldRef, kind: FieldType, document: Document, definitions: dict[int, CustomField],
    frequency: Frequency, day_first: bool | None,
) -> str | None:
    """Period of one document, or ``None`` when it cannot be read for sure."""
    if kind in _WRITTEN_TYPES:
        written = period_value(field, kind, document, definitions)
        return read_period(written, frequency, day_first) if isinstance(written, str) else None
    dated = read_cell(field, FieldType.DATE, document, definitions).value
    return period_key(dated, frequency) if isinstance(dated, date) else None


def period_fields(
    documents: list[Document], definitions: dict[int, CustomField], catalog: FieldCatalog,
    frequency: Frequency, day_first: bool | None,
) -> list[PeriodField]:
    """Fields that give a period for at least one of these documents, best first."""
    candidates: list[FieldRef] = [
        CoreFieldRef(name=CoreField.CREATED), CoreFieldRef(name=CoreField.TITLE),
        *(CustomFieldRef(field_id=key, display_name=item.name)
          for key, item in definitions.items()),
    ]
    found: list[PeriodField] = []
    for field in candidates:
        kind = catalog.resolve(field).field_type
        if kind not in _WRITTEN_TYPES | {FieldType.DATE, FieldType.DATETIME}:
            continue
        readings: list[PeriodReading] = []
        for document in documents:
            value = period_value(field, kind, document, definitions)
            if isinstance(value, str) and value.strip():
                readings.append(PeriodReading(
                    title=document.title, value=value[:200], period=document_period(
                        field, kind, document, definitions, frequency, day_first
                    ),
                ))
        read = sum(item.period is not None for item in readings)
        if not read:
            continue
        distinct: dict[str, PeriodReading] = {}
        for item in readings:
            distinct.setdefault(item.value, item)
        found.append(PeriodField(
            field=field, read=read, unread=len(readings) - read,
            examples=[
                *[item for item in distinct.values() if item.period is None][:_EXAMPLES],
                next(item for item in distinct.values() if item.period is not None),
            ],
        ))
    # Python sorts are stable: the document date stays ahead of an equal field.
    return sorted(found, key=lambda item: -item.read)


def validate_definition(definition: ExpectationDefinition, catalog: FieldCatalog) -> None:
    period_type(definition.period_field, catalog)
    group_type(definition, catalog)
    # Bound the range by its dates first: a year 1 start must not build a list.
    last = definition.end or today_in(definition)
    if last.year - definition.start.year > MAX_PERIODS or (
        len(expected_periods(definition, today_in(definition))) > MAX_PERIODS
    ):
        raise _invalid(f"An expectation covers at most {MAX_PERIODS} periods.")


class CoverageHandler:
    def __init__(
        self, definition: ExpectationDefinition, period_kind: FieldType, kind: FieldType | None,
        definitions: dict[int, CustomField],
    ) -> None:
        self.definition = definition
        self.period_kind = period_kind
        self.kind = kind
        self.definitions = definitions
        self.indexes = {value: i for i, value in enumerate(definition.expected_groups)}

    @classmethod
    async def build(cls, definition: str, registry: MetadataRegistry) -> CoverageHandler:
        parsed = ExpectationDefinition.model_validate_json(definition)
        catalog = await build_catalog(registry)
        validate_definition(parsed, catalog)
        fields = {field.id: field for field in await registry.all_custom_fields()}
        return cls(
            parsed, period_type(parsed.period_field, catalog), group_type(parsed, catalog), fields
        )

    @property
    def query(self) -> DatasetQuery:
        return self.definition.applies_when

    def stage(self, document: Document) -> list[Entry]:
        key = document_period(
            self.definition.period_field, self.period_kind, document, self.definitions,
            self.definition.frequency, self.definition.day_first,
        ) or UNDATED
        if self.definition.group_by is None or self.kind is None:
            return [Entry(group_bucket(0), document.id, key)]
        cell = read_cell(self.definition.group_by, self.kind, document, self.definitions)
        value = cell.value.strip() if isinstance(cell.value, str) else cell.value
        if not cell.filled or value is None or value == "":
            return [Entry(UNGROUPED, document.id, key)]
        if value in self.indexes:
            return [Entry(group_bucket(self.indexes[value]), document.id, key)]
        return [Entry(
            OTHER, document.id, key, tag=digest(value),
            payload=json.dumps(value[:200] if isinstance(value, str) else value),
        )]

    def finish(self, session: Session, scan_id: str) -> dict[str, Any]:
        return {}


def entry_counts(session: Session, scan_id: str) -> dict[str, dict[str, int]]:
    """Documents per bucket, then per period key."""
    counts: dict[str, dict[str, int]] = {}
    for bucket, key, count in session.execute(
        select(Row.bucket, Row.key, func.count())
        .where(Row.scan_id == scan_id)
        .group_by(Row.bucket, Row.key)
    ):
        counts.setdefault(bucket, {})[key] = count
    return counts


def other_groups(session: Session, scan_id: str, limit: int = 50) -> list[tuple[Any, int]]:
    """Groups found in the documents but not listed as expected, largest first."""
    rows = session.execute(
        select(func.min(Row.payload_json), func.count())
        .where(Row.scan_id == scan_id, Row.bucket == OTHER)
        .group_by(Row.tag)
        .order_by(func.count().desc(), Row.tag)
        .limit(limit)
    )
    return [(json.loads(payload or "null"), count) for payload, count in rows]


def coverage_grid(
    definition: ExpectationDefinition, counts: dict[str, dict[str, int]], today: date,
    excused: dict[tuple[str, str], str],
) -> list[list[CoverageCell]]:
    """One row of cells per expected group, with today's deadlines and exceptions."""
    expected = expected_periods(definition, today)
    unplaced = counts.get(UNGROUPED, {})
    rows: list[list[CoverageCell]] = []
    for index, value in enumerate(groups_of(definition)):
        dated = counts.get(group_bucket(index), {})
        # A document without a readable period or group may be the absent one.
        always_uncertain = bool(dated.get(UNDATED) or unplaced.get(UNDATED))
        identity = group_key(value)
        cells: list[CoverageCell] = []
        for period in expected:
            evidence = Evidence(
                count=dated.get(period.key, 0),
                excused=(identity, period.key) in excused,
                uncertain=always_uncertain or period.key in unplaced,
            )
            cells.append(CoverageCell(
                period=period.key, state=cell_state(period, evidence, today),
                count=evidence.count, reason=excused.get((identity, period.key)),
            ))
        rows.append(cells)
    return rows


def excused_periods(session: Session, expectation_id: int) -> dict[tuple[str, str], str]:
    return {
        (item.group_key, item.period): item.reason
        for item in session.scalars(select(ExpectationException).where(
            ExpectationException.expectation_id == expectation_id
        ))
    }


async def group_labels(
    definition: ExpectationDefinition, registry: MetadataRegistry
) -> dict[Any, str]:
    """Current names of group values. An object this user cannot see has none."""
    field = definition.group_by
    if isinstance(field, CoreFieldRef):
        listings: dict[str, Any] = {
            "correspondent": registry.all_correspondents,
            "document_type": registry.all_document_types,
            "storage_path": registry.all_storage_paths,
        }
        if field.name.value in listings:
            return {item.id: item.name for item in await listings[field.name.value]()}
    if isinstance(field, CustomFieldRef):
        for item in await registry.all_custom_fields():
            if item.id == field.field_id:
                return {
                    option["id"]: str(option.get("label")) for option in item.select_options
                }
    return {}
