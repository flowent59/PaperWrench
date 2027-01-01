"""What a chart is asked to show, and the figures it gets back.

A saved chart holds the question only. No value and no title is ever stored.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import model_validator

from paperwrench.expectations.model import Frequency
from paperwrench.filters.model import CoreField
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import DatasetQuery
from paperwrench.filters.model import FieldRef

MAX_SOURCES = 4


class Calculation(StrEnum):
    SUM = "sum"
    AVERAGE = "average"
    MINIMUM = "minimum"
    MAXIMUM = "maximum"
    LAST = "last"
    COUNT = "count"


#: What can be added up again: the parts of a whole, or a running total.
ADDITIVE = frozenset({Calculation.SUM, Calculation.COUNT})


class Display(StrEnum):
    LINE = "line"
    BARS = "bars"
    NUMBER = "number"
    #: The part of each correspondent or type in one total.
    SHARE = "share"


class Split(StrEnum):
    CORRESPONDENT = "correspondent"
    DOCUMENT_TYPE = "document_type"


class RangeKind(StrEnum):
    LAST_12_MONTHS = "last_12_months"
    THIS_YEAR = "this_year"
    YEAR = "year"
    BETWEEN = "between"
    ALL = "all"


class ChartRange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: RangeKind = RangeKind.LAST_12_MONTHS
    year: int | None = Field(default=None, ge=1900, le=2100)
    #: Both days are included.
    start: date | None = None
    end: date | None = None

    @model_validator(mode="after")
    def complete(self) -> ChartRange:
        if self.kind is RangeKind.YEAR and self.year is None:
            raise ValueError("Choose a year.")
        if self.kind is RangeKind.BETWEEN and (
            self.start is None or self.end is None or self.end < self.start
        ):
            raise ValueError("Choose two dates in order.")
        return self


class ChartSource(BaseModel):
    """Documents, the field read on each of them, and what tells their period."""

    model_config = ConfigDict(extra="forbid")

    applies_when: DatasetQuery = Field(default_factory=DatasetQuery)
    #: Nothing to read when documents are only counted.
    field: CustomFieldRef | None = None
    divided_by: CustomFieldRef | None = None
    #: A date, or a text, title or select option such as "Avril 2026".
    period_field: FieldRef = Field(default_factory=lambda: CoreFieldRef(name=CoreField.CREATED))

    @model_validator(mode="after")
    def consistent(self) -> ChartSource:
        if self.divided_by is not None and (
            self.field is None or self.field.field_id == self.divided_by.field_id
        ):
            raise ValueError("Divide one field by another.")
        return self


class Target(BaseModel):
    """A level to compare with, such as a yearly budget."""

    model_config = ConfigDict(extra="forbid")

    value: Decimal = Field(allow_inf_nan=False, max_digits=18, decimal_places=6)
    #: Only drawn with amounts in this currency. Empty for plain numbers.
    currency: str | None = Field(default=None, max_length=10)


class ChartDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    sources: list[ChartSource] = Field(min_length=1, max_length=MAX_SOURCES)
    calculation: Calculation = Calculation.SUM
    display: Display = Display.BARS
    group_by: Frequency = Frequency.MONTHLY
    range: ChartRange = Field(default_factory=ChartRange)
    split_by: Split | None = None
    #: One line per year, month by month.
    compare_years: bool = False
    #: Running total since the start of each year.
    cumulative: bool = False
    target: Target | None = None
    #: How to read "05/04/2026" in a text. Unknown leaves the document aside.
    day_first: bool | None = None

    @model_validator(mode="after")
    def consistent(self) -> ChartDefinition:
        counting = self.calculation is Calculation.COUNT
        if any((source.field is None) != counting for source in self.sources):
            raise ValueError("A calculation needs a field, and a count has none.")
        if self.split_by is not None and len(self.sources) > 1:
            raise ValueError("Only one field can be split.")
        drawn = self.display in {Display.LINE, Display.BARS}
        divided = any(source.divided_by is not None for source in self.sources)
        if self.display is Display.SHARE and (
            self.split_by is None or self.calculation not in ADDITIVE or divided
        ):
            raise ValueError("Parts of a total need a sum and something to split by.")
        if self.display is Display.NUMBER and self.split_by is not None:
            raise ValueError("A single figure cannot be split.")
        if self.compare_years and (
            not drawn or self.group_by is Frequency.YEARLY
            or self.split_by is not None or len(self.sources) > 1
        ):
            raise ValueError("Years are compared month by month, for one field.")
        if self.cumulative and (
            not drawn or self.group_by is Frequency.YEARLY
            or self.calculation not in ADDITIVE or divided
        ):
            raise ValueError("A running total needs a sum, by month or quarter.")
        return self


class UnitKind(StrEnum):
    MONEY = "money"
    NUMBER = "number"
    #: One amount divided by another in the same currency: 0.78 is 78 %.
    RATIO = "ratio"
    DOCUMENTS = "documents"


class Unit(BaseModel):
    """Figures with different units never share an axis, a total or a comparison."""

    model_config = ConfigDict(frozen=True)

    kind: UnitKind
    currency: str | None = None


class Change(BaseModel):
    value: Decimal
    #: ``None`` when the earlier value is zero.
    percent: float | None


class Point(BaseModel):
    """``value`` is ``None`` when nothing was counted, which is not zero."""

    period: str
    value: Decimal | None
    count: int
    #: Against the period just before, or the same period a year before.
    change: Change | None = None


class Excluded(StrEnum):
    """Why a document of the selection is not in the figures."""

    NO_PERIOD = "no_period"
    OUT_OF_RANGE = "out_of_range"
    NO_VALUE = "no_value"
    INVALID_VALUE = "invalid_value"
    NO_DIVISOR = "no_divisor"


class Series(BaseModel):
    #: Identity inside one result, sent back to list the documents.
    key: str
    source: int
    #: Name of the field, correspondent, type or year. ``None``: there is none.
    label: str | None
    #: The smaller parts together.
    others: bool = False
    unit: Unit
    points: list[Point]
    #: The same calculation over the whole range.
    total: Decimal
    count: int
    #: Part of the total of its unit, in percent. Unknown with negative values.
    share: float | None = None
    previous: Decimal | None = None
    change: Change | None = None


class Slot(BaseModel):
    """One position on the axis: a real period, or a month of any year."""

    key: str
    start: date
    end: date
    #: Not over yet.
    current: bool


class Gap(BaseModel):
    """First series minus the second one."""

    value: Decimal | None
    #: Source that stands alone at this period.
    only: int | None = None


class GapRow(BaseModel):
    unit: Unit
    values: list[Gap]


class ChartResult(BaseModel):
    start: date | None
    end: date | None
    previous_start: date | None = None
    previous_end: date | None = None
    slots: list[Slot]
    series: list[Series]
    gaps: list[GapRow] = Field(default_factory=list)
    matched: int
    counted: int
    excluded: dict[Excluded, int]


class ChartDocumentsRequest(BaseModel):
    """One figure of a chart, or one reason for leaving documents aside."""

    model_config = ConfigDict(extra="forbid")

    definition: ChartDefinition
    series: str | None = Field(default=None, max_length=100)
    period: str | None = Field(default=None, max_length=10)
    excluded: Excluded | None = None


class CountedDocument(BaseModel):
    document_id: int
    title: str
    correspondent: str | None
    #: What gave the period, as written in Paperless.
    dated: str | None
    series: str | None
    period: str | None
    value: Decimal | None
    unit: Unit | None


class NumericField(BaseModel):
    field: CustomFieldRef
    data_type: str
    filled: int


class SourceFieldsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    applies_when: DatasetQuery = Field(default_factory=DatasetQuery)


class SourceFields(BaseModel):
    """What these documents can show: only fields that at least one of them fills."""

    documents: int
    fields: list[NumericField]
