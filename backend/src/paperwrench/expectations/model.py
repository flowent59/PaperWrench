"""Expectation definitions and coverage results."""

from __future__ import annotations

from datetime import date
from enum import StrEnum
from typing import Annotated
from typing import Any
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import StringConstraints
from pydantic import field_validator
from pydantic import model_validator

from paperwrench.filters.model import DatasetQuery
from paperwrench.filters.model import FieldRef
from paperwrench.scans.model import ScanView

#: Twenty years of months.
MAX_PERIODS = 240
MAX_GROUPS = 200


class Frequency(StrEnum):
    MONTHLY = "monthly"
    QUARTERLY = "quarterly"
    YEARLY = "yearly"


GroupValue = Annotated[int, Field(strict=True)] | Annotated[
    str, StringConstraints(strict=True, min_length=1, max_length=200)
]


class ExpectationDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    applies_when: DatasetQuery = Field(default_factory=DatasetQuery)
    frequency: Frequency
    #: Any day of the first and last expected periods. Both are included.
    start: date
    end: date | None = None
    #: A date, or a text, title or select option such as "Avril 2026".
    period_field: FieldRef
    #: How to read "05/04/2026" in a text. Unknown leaves the document to check.
    day_first: bool | None = None
    #: Days after the end of a period before its document counts as missing.
    grace_days: int = Field(default=0, ge=0, le=366)
    #: Whose calendar day decides that a deadline has passed.
    timezone: str = "Europe/Paris"
    group_by: FieldRef | None = None
    #: Listed by hand, so that a group without any document is still reported.
    expected_groups: list[GroupValue] = Field(default_factory=list, max_length=MAX_GROUPS)

    @field_validator("timezone")
    @classmethod
    def known_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (KeyError, ValueError, OSError) as exc:
            raise ValueError("Unknown time zone.") from exc
        return value

    @model_validator(mode="after")
    def consistent(self) -> ExpectationDefinition:
        if self.end is not None and self.end < self.start:
            raise ValueError("The end is before the start.")
        if (self.group_by is None) != (not self.expected_groups):
            raise ValueError("Grouping and expected groups go together.")
        if len(set(self.expected_groups)) != len(self.expected_groups):
            raise ValueError("Expected groups must be different.")
        return self


class ExpectationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
    definition: ExpectationDefinition


class ExpectationView(ExpectationInput):
    id: int


class CellState(StrEnum):
    COVERED = "covered"
    MISSING = "missing"
    #: Not over, or still within its grace period.
    UPCOMING = "upcoming"
    EXCUSED = "excused"
    #: A document that cannot be placed might be the missing one.
    UNDETERMINED = "undetermined"


class PeriodView(BaseModel):
    key: str
    start: date
    end: date
    #: Last day before the document is reported as missing.
    due: date


class CoverageCell(BaseModel):
    period: str
    state: CellState
    count: int
    reason: str | None = None


class CoverageRow(BaseModel):
    #: Position in the expected groups, used to list the documents of a cell.
    index: int
    value: GroupValue | None
    label: str | None
    #: Documents of this group whose period could not be read.
    undated: int
    cells: list[CoverageCell]


class OtherGroup(BaseModel):
    value: Any
    label: str | None
    count: int


class CoveragePage(BaseModel):
    scan: ScanView
    #: The expectation was edited after the scan that produced this grid.
    outdated: bool
    today: date
    periods: list[PeriodView]
    rows: list[CoverageRow]
    totals: dict[CellState, int]
    ungrouped: int
    undated: int
    out_of_range: int
    other_groups: list[OtherGroup]
    page: int
    page_size: int
    page_count: int


class CoverageDocument(BaseModel):
    document_id: int
    available: bool
    title: str | None = None
    #: Observed value of the period field, with the name of a select option.
    period_value: Any = None


class CoverageDocuments(BaseModel):
    items: list[CoverageDocument]
    total: int


class PeriodFieldsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    applies_when: DatasetQuery = Field(default_factory=DatasetQuery)
    frequency: Frequency
    day_first: bool | None = None


class PeriodReading(BaseModel):
    title: str
    #: What the document holds, shortened.
    value: str
    #: ``None`` when it could not be read.
    period: str | None


class PeriodField(BaseModel):
    """How well one field gives the period of the sampled documents."""

    field: FieldRef
    #: Sampled documents whose period was read, then those with another value.
    read: int
    unread: int
    #: A few distinct values that could not be read, then one that was.
    examples: list[PeriodReading]


class PeriodFields(BaseModel):
    sampled: int
    fields: list[PeriodField]


class ExceptionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    group: GroupValue | None = None
    period: str = Field(min_length=4, max_length=10)
    reason: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""
