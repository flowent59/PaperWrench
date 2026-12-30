"""Periods follow the calendar, so a saved search never goes stale."""

import json
from datetime import date

import pytest

from paperwrench.filters import CoreField
from paperwrench.filters import CoreFieldRef
from paperwrench.filters import CustomFieldRef
from paperwrench.filters import FilterCondition
from paperwrench.filters import FilterGroup
from paperwrench.filters import FilterOperator
from paperwrench.filters import FilterSet
from paperwrench.filters import Period
from paperwrench.filters import compile_filterset
from paperwrench.filters import validate_filterset
from paperwrench.filters.periods import period_bounds
from tests.backend.unit.filter_fixtures import REGLEMENT
from tests.backend.unit.filter_fixtures import catalog


@pytest.mark.parametrize(
    ("period", "today", "first", "last"),
    [
        (Period.LAST_7_DAYS, "2026-01-03", "2025-12-28", "2026-01-03"),
        (Period.LAST_30_DAYS, "2026-03-01", "2026-01-31", "2026-03-01"),
        (Period.THIS_MONTH, "2028-02-10", "2028-02-01", "2028-02-29"),
        (Period.LAST_MONTH, "2026-01-31", "2025-12-01", "2025-12-31"),
        (Period.LAST_3_MONTHS, "2026-05-31", "2026-03-01", "2026-05-31"),
        (Period.LAST_3_MONTHS, "2026-02-10", "2025-11-11", "2026-02-10"),
        (Period.THIS_YEAR, "2026-12-30", "2026-01-01", "2026-12-31"),
        (Period.LAST_YEAR, "2026-12-30", "2025-01-01", "2025-12-31"),
    ],
)
def test_bounds(period: Period, today: str, first: str, last: str) -> None:
    bounds = period_bounds(period, date.fromisoformat(today))
    assert bounds == (date.fromisoformat(first), date.fromisoformat(last))


def _filters(ref: CoreFieldRef | CustomFieldRef, value: object) -> FilterSet:
    return FilterSet(root=FilterGroup(children=[
        FilterCondition(field=ref, operator=FilterOperator.IN_PERIOD, value=value),
    ]))


def test_compiled_for_each_kind_of_date() -> None:
    year = date.today().year
    fields = catalog()

    def params(ref: CoreFieldRef | CustomFieldRef) -> dict[str, str]:
        filters = _filters(ref, "last_year")
        assert validate_filterset(filters, fields) == []
        return compile_filterset(filters, fields).params

    first, last = f"{year - 1}-01-01", f"{year - 1}-12-31"
    assert params(CoreFieldRef(name=CoreField.CREATED)) == {
        "created__gte": first, "created__lte": last,
    }
    assert params(CoreFieldRef(name=CoreField.ADDED)) == {
        "added__date__gte": first, "added__date__lte": last,
    }
    custom = params(CustomFieldRef(field_id=REGLEMENT))
    assert json.loads(custom["custom_field_query"]) == [
        "AND", [[REGLEMENT, "gte", first], [REGLEMENT, "lte", last]],
    ]


@pytest.mark.parametrize("value", ["someday", 2026, ["this_year"], None])
def test_unknown_period_is_refused(value: object) -> None:
    filters = _filters(CoreFieldRef(name=CoreField.CREATED), value)
    assert validate_filterset(filters, catalog())
