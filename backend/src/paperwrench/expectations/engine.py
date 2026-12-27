"""Pure calendar rules. The current day is always an argument."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from datetime import timedelta

from paperwrench.expectations.model import CellState
from paperwrench.expectations.model import Frequency
from paperwrench.expectations.model import PeriodView

_MONTHS = {Frequency.MONTHLY: 1, Frequency.QUARTERLY: 3, Frequency.YEARLY: 12}


def _start(day: date, frequency: Frequency) -> date:
    size = _MONTHS[frequency]
    return date(day.year, (day.month - 1) // size * size + 1, 1)


def _next(start: date, frequency: Frequency) -> date:
    month = start.month - 1 + _MONTHS[frequency]
    return date(start.year + month // 12, month % 12 + 1, 1)


def period_key(day: date, frequency: Frequency) -> str:
    if frequency is Frequency.YEARLY:
        return f"{day.year:04d}"
    if frequency is Frequency.QUARTERLY:
        return f"{day.year:04d}-Q{(day.month + 2) // 3}"
    return f"{day.year:04d}-{day.month:02d}"


def periods(
    start: date, end: date | None, frequency: Frequency, grace_days: int, today: date
) -> list[PeriodView]:
    """Expected periods. Without an end, stop at the one that contains today."""
    last = end if end is not None else today
    found: list[PeriodView] = []
    current = _start(start, frequency)
    while current <= last:
        following = _next(current, frequency)
        closes = following - timedelta(days=1)
        found.append(PeriodView(
            key=period_key(current, frequency), start=current, end=closes,
            due=closes + timedelta(days=grace_days),
        ))
        current = following
    return found


@dataclass(frozen=True)
class Evidence:
    count: int
    excused: bool
    #: Some document could belong here but has no readable period or group.
    uncertain: bool


def cell_state(period: PeriodView, evidence: Evidence, today: date) -> CellState:
    if evidence.count:
        return CellState.COVERED
    if evidence.excused:
        return CellState.EXCUSED
    if today <= period.due:
        return CellState.UPCOMING
    return CellState.UNDETERMINED if evidence.uncertain else CellState.MISSING
