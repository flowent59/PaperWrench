"""Moving periods: what "this year" means on the day a filter runs."""

from __future__ import annotations

from calendar import monthrange
from datetime import date
from datetime import timedelta

from paperwrench.filters.model import Period


def _months_before(day: date, months: int) -> date:
    index = day.year * 12 + day.month - 1 - months
    year, month = index // 12, index % 12 + 1
    return date(year, month, min(day.day, monthrange(year, month)[1]))


def period_bounds(period: Period, today: date) -> tuple[date, date]:
    """First and last day, both included."""
    month_start = today.replace(day=1)
    match period:
        case Period.LAST_7_DAYS:
            return today - timedelta(days=6), today
        case Period.LAST_30_DAYS:
            return today - timedelta(days=29), today
        case Period.THIS_MONTH:
            return month_start, today.replace(day=monthrange(today.year, today.month)[1])
        case Period.LAST_MONTH:
            end = month_start - timedelta(days=1)
            return end.replace(day=1), end
        case Period.LAST_3_MONTHS:
            return _months_before(today, 3) + timedelta(days=1), today
        case Period.THIS_YEAR:
            return date(today.year, 1, 1), date(today.year, 12, 31)
        case Period.LAST_YEAR:
            return date(today.year - 1, 1, 1), date(today.year - 1, 12, 31)
