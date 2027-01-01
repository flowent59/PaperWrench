"""Turn documents into the figures of a chart. Pure: the current day is an argument.

Each document is counted once or set aside for one stated reason, so that
``matched == counted + sum(excluded)`` always holds. The list behind a figure is
built by the same code as the figure.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from datetime import timedelta
from decimal import Decimal
from decimal import InvalidOperation

from paperwrench.analytics.chart_model import ADDITIVE
from paperwrench.analytics.chart_model import Calculation
from paperwrench.analytics.chart_model import Change
from paperwrench.analytics.chart_model import ChartDefinition
from paperwrench.analytics.chart_model import ChartRange
from paperwrench.analytics.chart_model import ChartResult
from paperwrench.analytics.chart_model import ChartSource
from paperwrench.analytics.chart_model import CountedDocument
from paperwrench.analytics.chart_model import Display
from paperwrench.analytics.chart_model import Excluded
from paperwrench.analytics.chart_model import Gap
from paperwrench.analytics.chart_model import GapRow
from paperwrench.analytics.chart_model import Point
from paperwrench.analytics.chart_model import RangeKind
from paperwrench.analytics.chart_model import Series
from paperwrench.analytics.chart_model import Slot
from paperwrench.analytics.chart_model import Split
from paperwrench.analytics.chart_model import Unit
from paperwrench.analytics.chart_model import UnitKind
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.expectations.engine import period_key
from paperwrench.expectations.engine import periods
from paperwrench.expectations.model import Frequency
from paperwrench.expectations.service import document_period
from paperwrench.expectations.service import period_type
from paperwrench.expectations.service import period_value
from paperwrench.filters.catalog import FieldCatalog
from paperwrench.filters.catalog import FieldType
from paperwrench.filters.catalog import UnknownFieldError
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import FieldRef
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.schemas.service import read_cell

#: Fifty years of months. Beyond, a date is almost certainly a typing mistake.
MAX_SLOTS = 600
#: Years that can still be told apart on one chart. The latest ones are kept.
MAX_YEARS = 8
#: Correspondents or types with a colour of their own. The others are added together.
MAX_PARTS = 7

NUMERIC_TYPES = frozenset({FieldType.INTEGER, FieldType.FLOAT, FieldType.MONETARY})
_DATE_TYPES = frozenset({FieldType.DATE, FieldType.DATETIME})
#: Finest first: "2026" only says the year.
_FREQUENCIES = (Frequency.MONTHLY, Frequency.QUARTERLY, Frequency.YEARLY)
_BARE_AMOUNT = re.compile(r"-?\d{1,16}(?:\.\d{1,2})?")

DOCUMENTS = Unit(kind=UnitKind.DOCUMENTS)
NUMBER = Unit(kind=UnitKind.NUMBER)

Names = dict[int, str]


def _gone(field: FieldRef) -> PaperWrenchError:
    return PaperWrenchError(
        f"Field {field.key} no longer exists or changed type.",
        status_code=422, code=ErrorCode.ANALYSIS_FIELD_GONE,
    )


@dataclass(frozen=True)
class Library:
    """What is needed to read values: the definitions and names this user can see."""

    catalog: FieldCatalog
    definitions: dict[int, CustomField]
    correspondents: Names
    document_types: Names

    def numeric(self, field: CustomFieldRef) -> FieldType:
        try:
            kind = self.catalog.resolve(field).field_type
        except UnknownFieldError as exc:
            raise _gone(field) from exc
        if kind not in NUMERIC_TYPES:
            raise _gone(field)
        return kind

    def period(self, field: FieldRef) -> FieldType:
        try:
            return period_type(field, self.catalog)
        except PaperWrenchError as exc:
            raise _gone(field) from exc

    def check(self, source: ChartSource) -> None:
        self.period(source.period_field)
        for field in (source.field, source.divided_by):
            if field is not None:
                self.numeric(field)


@dataclass(frozen=True)
class Amount:
    value: Decimal
    unit: Unit


@dataclass(frozen=True)
class Fact:
    """One document that counts, or the reason why it does not."""

    document: Document
    source: int
    #: First and last day it may stand for. One day, or a whole written month.
    span: tuple[date, date] | None
    value: Decimal = Decimal(0)
    divisor: Decimal | None = None
    unit: Unit = DOCUMENTS
    excluded: Excluded | None = None

    @property
    def order(self) -> tuple[date, str, int]:
        first = self.span[0] if self.span else date.min
        return first, self.document.added or "", self.document.id


def read_amount(
    field: CustomFieldRef, document: Document, library: Library
) -> Amount | Excluded:
    kind = library.numeric(field)
    cell = read_cell(field, kind, document, library.definitions)
    if not cell.filled:
        return Excluded.NO_VALUE
    if kind is FieldType.MONETARY:
        if isinstance(cell.value, Decimal):
            return Amount(cell.value, Unit(kind=UnitKind.MONEY, currency=cell.currency))
        # Amounts typed before Paperless asked for a currency.
        if isinstance(cell.actual, str) and _BARE_AMOUNT.fullmatch(cell.actual):
            default = (library.definitions[field.field_id].extra_data or {}).get("default_currency")
            currency = default.upper() if isinstance(default, str) and default else None
            return Amount(Decimal(cell.actual), Unit(kind=UnitKind.MONEY, currency=currency))
        return Excluded.INVALID_VALUE
    try:
        value = Decimal(str(cell.value))
    except InvalidOperation:
        return Excluded.INVALID_VALUE
    return Amount(value, NUMBER) if value.is_finite() else Excluded.INVALID_VALUE


def _span_of(key: str, frequency: Frequency) -> tuple[date, date]:
    year = int(key[:4])
    month = 1
    if frequency is Frequency.QUARTERLY:
        month = int(key[-1]) * 3 - 2
    elif frequency is Frequency.MONTHLY:
        month = int(key[5:7])
    found = periods(date(year, month, 1), date(year, month, 1), frequency, 0, date(year, month, 1))
    return found[0].start, found[0].end


def document_span(
    source: ChartSource, document: Document, library: Library,
    frequencies: Iterable[Frequency], day_first: bool | None,
) -> tuple[date, date] | None:
    kind = library.period(source.period_field)
    if kind in _DATE_TYPES:
        day = read_cell(source.period_field, kind, document, library.definitions).value
        return (day, day) if isinstance(day, date) else None
    for frequency in frequencies:
        key = document_period(
            source.period_field, kind, document, library.definitions, frequency, day_first
        )
        if key is not None:
            return _span_of(key, frequency)
    return None


def _quotient(top: Amount, bottom: Amount) -> Unit | None:
    """Unit of a division, or ``None`` when it has no meaning."""
    if top.unit.kind is not UnitKind.MONEY:
        return NUMBER
    if bottom.unit.kind is not UnitKind.MONEY:
        return top.unit
    return Unit(kind=UnitKind.RATIO) if top.unit == bottom.unit else None


def _fact(
    index: int, source: ChartSource, document: Document, library: Library,
    span: tuple[date, date] | None, within: tuple[date, date] | None,
) -> Fact:
    def aside(reason: Excluded) -> Fact:
        return Fact(document, index, span, excluded=reason)

    if span is None:
        return aside(Excluded.NO_PERIOD)
    if within is not None and (span[1] < within[0] or span[0] > within[1]):
        return aside(Excluded.OUT_OF_RANGE)
    if source.field is None:
        return Fact(document, index, span, value=Decimal(1))
    amount = read_amount(source.field, document, library)
    if isinstance(amount, Excluded):
        return aside(amount)
    if source.divided_by is None:
        return Fact(document, index, span, value=amount.value, unit=amount.unit)
    bottom = read_amount(source.divided_by, document, library)
    if isinstance(bottom, Excluded) or bottom.value == 0:
        return aside(Excluded.NO_DIVISOR)
    unit = _quotient(amount, bottom)
    if unit is None:
        return aside(Excluded.NO_DIVISOR)
    return Fact(document, index, span, amount.value, bottom.value, unit)


def _calculate(calculation: Calculation, facts: list[Fact]) -> Decimal | None:
    if not facts:
        return Decimal(0) if calculation is Calculation.COUNT else None
    divisors = [fact.divisor for fact in facts if fact.divisor is not None]
    if divisors and calculation in {Calculation.SUM, Calculation.AVERAGE}:
        # The price of a kWh is all that was paid over all that was used.
        bottom = sum(divisors, Decimal(0))
        return sum((fact.value for fact in facts), Decimal(0)) / bottom if bottom else None
    values = [
        fact.value if fact.divisor is None else fact.value / fact.divisor for fact in facts
    ]
    if calculation in ADDITIVE:
        return sum(values, Decimal(0))
    if calculation is Calculation.AVERAGE:
        return sum(values, Decimal(0)) / len(values)
    if calculation is Calculation.MINIMUM:
        return min(values)
    if calculation is Calculation.MAXIMUM:
        return max(values)
    latest = max(range(len(facts)), key=lambda index: facts[index].order)
    return values[latest]


def _change(value: Decimal | None, before: Decimal | None) -> Change | None:
    if value is None or before is None:
        return None
    gap = value - before
    return Change(value=gap, percent=float(gap / abs(before) * 100) if before else None)


def _year_before(day: date, years: int = 1) -> date:
    try:
        return day.replace(year=day.year - years)
    except ValueError:  # 29 February
        return day.replace(year=day.year - years, day=28)


def range_bounds(
    wanted: ChartRange, frequency: Frequency, today: date
) -> tuple[tuple[date, date] | None, tuple[date, date] | None]:
    """First and last day, and those of the comparable range before. Whole periods only."""
    if wanted.kind is RangeKind.ALL:
        return None, None
    if wanted.kind is RangeKind.BETWEEN:
        assert wanted.start is not None and wanted.end is not None
        length = wanted.end - wanted.start
        before = wanted.start - timedelta(days=1)
        try:
            return (wanted.start, wanted.end), (before - length, before)
        except OverflowError:
            return (wanted.start, wanted.end), None
    if wanted.kind is RangeKind.LAST_12_MONTHS:
        index = today.year * 12 + today.month - 1 - 11
        first = date(index // 12, index % 12 + 1, 1)
        first = periods(first, first, frequency, 0, today)[0].start
        last = _span_of(period_key(today, Frequency.MONTHLY), Frequency.MONTHLY)[1]
        return (first, last), (_year_before(first), first - timedelta(days=1))
    year = wanted.year if wanted.kind is RangeKind.YEAR and wanted.year else today.year
    whole = date(year, 1, 1), date(year, 12, 31)
    # A year under way is compared with the same days of the year before.
    end = _year_before(today) if year == today.year else date(year - 1, 12, 31)
    return whole, (date(year - 1, 1, 1), end)


@dataclass(frozen=True)
class _Line:
    """A future series: the documents it holds, before any calculation."""

    key: str
    source: int
    label: str | None
    others: bool
    unit: Unit
    facts: list[Fact]


class Chart:
    """The figures of one definition over documents already read, one list per source."""

    def __init__(
        self, definition: ChartDefinition, documents: list[list[Document]], library: Library,
        today: date,
    ) -> None:
        self.definition = definition
        self.library = library
        self.today = today
        for source in definition.sources:
            library.check(source)
        drawn = definition.display in {Display.LINE, Display.BARS}
        self.frequency = definition.group_by if drawn else Frequency.MONTHLY
        self.within, self.before = range_bounds(definition.range, self.frequency, today)
        precisions = (definition.group_by,) if drawn else _FREQUENCIES
        spans = [
            [(document, document_span(source, document, library, precisions, definition.day_first))
             for document in documents[index]]
            for index, source in enumerate(definition.sources)
        ]

        if definition.compare_years:
            self._keep_latest_years([span for found in spans for _, span in found if span])

        def facts(within: tuple[date, date] | None) -> list[Fact]:
            return [
                _fact(index, source, document, library, span, within)
                for index, source in enumerate(definition.sources)
                for document, span in spans[index]
            ]

        self.facts = facts(self.within)
        self.counted = [fact for fact in self.facts if fact.excluded is None]
        self.earlier = [
            fact for fact in facts(self.before) if fact.excluded is None
        ] if definition.display is Display.NUMBER and self.before else []
        self.slots = self._slots() if drawn else []
        self.lines = self._lines(self.counted)

    def _keep_latest_years(self, spans: list[tuple[date, date]]) -> None:
        years = [
            first.year for first, last in spans
            if self.within is None or (last >= self.within[0] and first <= self.within[1])
        ]
        if years and max(years) - min(years) >= MAX_YEARS:
            first = date(max(years) - MAX_YEARS + 1, 1, 1)
            last = self.within[1] if self.within else date(max(years), 12, 31)
            self.within = max(first, self.within[0]) if self.within else first, last

    # ------------------------------------------------------------- the axis
    def _slots(self) -> list[Slot]:
        within = self.within
        if within is None:
            days = [fact.span[0] for fact in self.counted if fact.span]
            if not days:
                return []
            within = min(days), max(days)
        if self.definition.compare_years:
            # Any year does: only the place inside the year matters.
            within = date(self.today.year, 1, 1), date(self.today.year, 12, 31)
        size = {Frequency.MONTHLY: 12, Frequency.QUARTERLY: 4, Frequency.YEARLY: 1}[self.frequency]
        if (within[1].year - within[0].year + 1) * size > MAX_SLOTS + 2 * size:
            raise PaperWrenchError(
                "This chart would cover too many periods.",
                status_code=422, code=ErrorCode.ANALYSIS_TOO_MANY_PERIODS,
            )
        return [
            Slot(key=item.key, start=item.start, end=item.end,
                 current=item.start <= self.today <= item.end)
            for item in periods(within[0], within[1], self.frequency, 0, self.today)
        ]

    def _period(self, fact: Fact) -> str:
        assert fact.span is not None
        return period_key(fact.span[0], self.frequency)

    # ----------------------------------------------------------- the series
    def _group(self, document: Document) -> int | None:
        if self.definition.split_by is Split.CORRESPONDENT:
            return document.correspondent
        return document.document_type

    def _source_label(self, index: int) -> str | None:
        field = self.definition.sources[index].field
        return self.library.definitions[field.field_id].name if field else None

    def _lines(self, facts: list[Fact]) -> list[_Line]:
        by_unit: dict[tuple[int, Unit], list[Fact]] = {}
        for fact in facts:
            by_unit.setdefault((fact.source, fact.unit), []).append(fact)
        lines: list[_Line] = []
        for (source, unit), found in sorted(
            by_unit.items(),
            key=lambda item: (item[0][0], item[0][1].currency or "", item[0][1].kind),
        ):
            prefix = f"{source}:{unit.kind.value}:{unit.currency or ''}"
            if self.definition.compare_years:
                for year in sorted({fact.span[0].year for fact in found if fact.span}):
                    lines.append(_Line(f"{prefix}:{year}", source, str(year), False, unit, [
                        fact for fact in found if fact.span and fact.span[0].year == year
                    ]))
            elif self.definition.split_by is None:
                lines.append(_Line(prefix, source, self._source_label(source), False, unit, found))
            else:
                lines.extend(self._parts(prefix, source, unit, found))
        return lines

    def _parts(self, prefix: str, source: int, unit: Unit, facts: list[Fact]) -> list[_Line]:
        parts: dict[int | None, list[Fact]] = {}
        for fact in facts:
            parts.setdefault(self._group(fact.document), []).append(fact)
        names = (
            self.library.correspondents if self.definition.split_by is Split.CORRESPONDENT
            else self.library.document_types
        )

        def size(group: int | None) -> tuple[Decimal, int]:
            found = parts[group]
            total = _calculate(self.definition.calculation, found) or Decimal(0)
            weight = abs(total) if self.definition.calculation in ADDITIVE else Decimal(len(found))
            return -weight, group or 0

        ranked = sorted(parts, key=size)
        # Never a group called "others" that stands for a single one.
        kept = ranked if len(ranked) <= MAX_PARTS + 1 else ranked[:MAX_PARTS]
        rest = [fact for group in ranked[len(kept):] for fact in parts[group]]
        if self.definition.display is not Display.SHARE:
            # By name, so that a colour does not move when the amounts do.
            kept.sort(key=lambda group: (group is None, names.get(group or 0, "").casefold()))
        lines = [
            _Line(f"{prefix}:{'none' if group is None else group}", source,
                  None if group is None else names.get(group, f"#{group}"),
                  False, unit, parts[group])
            for group in kept
        ]
        if rest:
            lines.append(_Line(f"{prefix}:others", source, None, True, unit, rest))
        return lines

    def _points(self, line: _Line) -> list[Point]:
        calculation = self.definition.calculation
        by_period: dict[str, list[Fact]] = {}
        for fact in line.facts:
            by_period.setdefault(self._period(fact), []).append(fact)
        year = line.key.rsplit(":", 1)[1] if self.definition.compare_years else None
        keys = [slot.key if year is None else f"{year}{slot.key[4:]}" for slot in self.slots]
        values = [_calculate(calculation, by_period.get(key, [])) for key in keys]
        if self.definition.cumulative:
            last = max((i for i, key in enumerate(keys) if key in by_period), default=-1)
            running: Decimal | None = None
            for index, key in enumerate(keys):
                if index and keys[index - 1][:4] != key[:4]:
                    running = None
                added = values[index]
                if added is not None and key in by_period:
                    running = (running or Decimal(0)) + added
                values[index] = running if index <= last else None
        return [
            Point(
                period=key, value=value, count=len(by_period.get(key, [])),
                change=None if year or self.definition.cumulative or index == 0
                else _change(value, values[index - 1]),
            )
            for index, (key, value) in enumerate(zip(keys, values, strict=True))
        ]

    def _series(self) -> list[Series]:
        calculation = self.definition.calculation
        earlier = {line.key: line for line in self._lines(self.earlier)}
        found: list[Series] = []
        for line in self.lines:
            total = _calculate(calculation, line.facts)
            if total is None:  # The divisors cancel each other out.
                continue
            before = earlier.get(line.key)
            previous = _calculate(calculation, before.facts) if before else None
            found.append(Series(
                key=line.key, source=line.source, label=line.label, others=line.others,
                unit=line.unit, points=self._points(line), total=total, count=len(line.facts),
                previous=previous, change=_change(total, previous),
            ))
        if self.definition.compare_years:
            _compare_with_last_year(found)
        if self.definition.display is Display.SHARE:
            for unit in {item.unit for item in found}:
                parts = [item for item in found if item.unit == unit]
                whole = sum((item.total for item in parts), Decimal(0))
                if whole > 0 and all(item.total >= 0 for item in parts):
                    for item in parts:
                        item.share = float(item.total / whole * 100)
        return found

    def _gaps(self, series: list[Series]) -> list[GapRow]:
        """Only between two sources: there is then one way to subtract."""
        if len(self.definition.sources) != 2:
            return []
        rows: list[GapRow] = []
        for first in (item for item in series if item.source == 0):
            for second in (item for item in series if item.source == 1 and item.unit == first.unit):
                rows.append(GapRow(unit=first.unit, values=[
                    Gap(
                        value=None if a.value is None or b.value is None else a.value - b.value,
                        only=None if (a.value is None) == (b.value is None)
                        else int(a.value is None),
                    )
                    for a, b in zip(first.points, second.points, strict=True)
                ]))
        return rows

    def result(self) -> ChartResult:
        series = self._series()
        bounds = self.within or (
            (self.slots[0].start, self.slots[-1].end) if self.slots and not (
                self.definition.compare_years
            ) else None
        )
        if bounds is None:
            days = [day for fact in self.counted if fact.span for day in fact.span]
            bounds = (min(days), max(days)) if days else None
        return ChartResult(
            start=bounds[0] if bounds else None, end=bounds[1] if bounds else None,
            previous_start=self.before[0] if self.before else None,
            previous_end=self.before[1] if self.before else None,
            slots=self.slots, series=series, gaps=self._gaps(series),
            matched=len(self.facts), counted=len(self.counted),
            excluded={
                reason: sum(fact.excluded is reason for fact in self.facts) for reason in Excluded
            },
        )

    # ---------------------------------------------- the documents of a figure
    def documents(
        self, series: str | None = None, period: str | None = None,
        excluded: Excluded | None = None,
    ) -> list[CountedDocument]:
        """Documents behind one figure, oldest first. Everything counted by default."""
        if excluded is not None:
            return [self._row(fact, None) for fact in sorted(
                (fact for fact in self.facts if fact.excluded is excluded),
                key=lambda fact: fact.order,
            )]
        return [
            self._row(fact, line)
            for line in self.lines if series is None or line.key == series
            for fact in sorted(line.facts, key=lambda fact: fact.order)
            if period is None or self._counts_in(fact, period)
        ]

    def _counts_in(self, fact: Fact, period: str) -> bool:
        own = self._period(fact)
        if self.definition.cumulative:
            return own[:4] == period[:4] and own <= period
        return own == period

    def _row(self, fact: Fact, line: _Line | None) -> CountedDocument:
        source = self.definition.sources[fact.source]
        kind = self.library.period(source.period_field)
        dated = period_value(source.period_field, kind, fact.document, self.library.definitions)
        value = fact.value if fact.divisor is None else fact.value / fact.divisor
        return CountedDocument(
            document_id=fact.document.id, title=fact.document.title,
            correspondent=self.library.correspondents.get(fact.document.correspondent or 0),
            dated=dated[:200] if isinstance(dated, str) else None,
            series=line.key if line else None,
            period=self._period(fact) if line and self.slots else None,
            value=value if line else None, unit=fact.unit if line else None,
        )


def _compare_with_last_year(series: list[Series]) -> None:
    """Each month against the same month of the year before, when that year is there."""
    known = {item.key: item for item in series}
    for item in series:
        prefix, year = item.key.rsplit(":", 1)
        before = known.get(f"{prefix}:{int(year) - 1}")
        if before is not None:
            for point, earlier in zip(item.points, before.points, strict=True):
                point.change = _change(point.value, earlier.value)
