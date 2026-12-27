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

from paperwrench.db.models import QualityScanEntry as Row
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.expectations.engine import period_key
from paperwrench.expectations.engine import periods
from paperwrench.expectations.model import MAX_PERIODS
from paperwrench.expectations.model import ExpectationDefinition
from paperwrench.expectations.model import GroupValue
from paperwrench.expectations.model import PeriodView
from paperwrench.filters import build_catalog
from paperwrench.filters.catalog import FieldCatalog
from paperwrench.filters.catalog import FieldType
from paperwrench.filters.catalog import UnknownFieldError
from paperwrench.filters.model import DatasetQuery
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.scans.model import Entry
from paperwrench.scans.service import digest
from paperwrench.schemas.service import read_cell
from paperwrench.schemas.service import resolve_date

#: Key of a document whose period field holds no readable date.
UNDATED = "?"
UNGROUPED = "ungrouped"
OTHER = "other"

_GROUP_TYPES = frozenset({
    FieldType.TEXT, FieldType.SELECT, FieldType.REFERENCE, FieldType.INTEGER,
})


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


def validate_definition(definition: ExpectationDefinition, catalog: FieldCatalog) -> None:
    resolve_date(definition.period_field, catalog)
    group_type(definition, catalog)
    # Bound the range by its dates first: a year 1 start must not build a list.
    last = definition.end or today_in(definition)
    if last.year - definition.start.year > MAX_PERIODS or (
        len(expected_periods(definition, today_in(definition))) > MAX_PERIODS
    ):
        raise _invalid(f"An expectation covers at most {MAX_PERIODS} periods.")


class CoverageHandler:
    def __init__(
        self, definition: ExpectationDefinition, kind: FieldType | None,
        definitions: dict[int, CustomField],
    ) -> None:
        self.definition = definition
        self.kind = kind
        self.definitions = definitions
        self.indexes = {value: i for i, value in enumerate(definition.expected_groups)}

    @classmethod
    async def build(cls, definition: str, registry: MetadataRegistry) -> CoverageHandler:
        parsed = ExpectationDefinition.model_validate_json(definition)
        catalog = await build_catalog(registry)
        validate_definition(parsed, catalog)
        fields = {field.id: field for field in await registry.all_custom_fields()}
        return cls(parsed, group_type(parsed, catalog), fields)

    @property
    def query(self) -> DatasetQuery:
        return self.definition.applies_when

    def stage(self, document: Document) -> list[Entry]:
        dated = read_cell(
            self.definition.period_field, FieldType.DATE, document, self.definitions
        )
        key = (
            period_key(dated.value, self.definition.frequency)
            if isinstance(dated.value, date) else UNDATED
        )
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
