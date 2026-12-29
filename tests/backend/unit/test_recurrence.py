from datetime import datetime

import pytest
from pydantic import ValidationError

from paperwrench.schedules.recurrence import Recurrence


def test_daily_dst_gap_and_fold() -> None:
    rule = Recurrence(timezone="Europe/Paris", hour=2, minute=30)
    assert rule.next_after(datetime.fromisoformat("2026-03-28T02:00:00+00:00")) == (
        datetime.fromisoformat("2026-03-30T00:30:00+00:00")
    )
    assert rule.next_after(datetime.fromisoformat("2026-10-24T02:00:00+00:00")) == (
        datetime.fromisoformat("2026-10-25T00:30:00+00:00")
    )
    # Never run again during the second 02:30 on the same local day.
    assert rule.next_after(datetime.fromisoformat("2026-10-25T00:30:00+00:00")) == (
        datetime.fromisoformat("2026-10-26T01:30:00+00:00")
    )


def test_weekly_and_timezone_validation() -> None:
    rule = Recurrence(timezone="Asia/Kolkata", frequency="weekly", weekday=0, hour=9, minute=0)
    assert rule.next_after(datetime.fromisoformat("2026-09-30T00:00:00+00:00")) == (
        datetime.fromisoformat("2026-10-05T03:30:00+00:00")
    )
    with pytest.raises(ValidationError):
        Recurrence(timezone="invalid", hour=1, minute=0)


def test_monthly_uses_the_last_day_of_a_shorter_month() -> None:
    rule = Recurrence(timezone="Europe/Paris", frequency="monthly", monthday=31, hour=8, minute=0)
    found = []
    after: datetime | None = datetime.fromisoformat("2027-01-31T12:00:00+00:00")
    for _ in range(3):
        assert after is not None
        after = rule.next_after(after)
        found.append(after)
    assert found == [
        datetime.fromisoformat("2027-02-28T07:00:00+00:00"),
        datetime.fromisoformat("2027-03-31T06:00:00+00:00"),
        datetime.fromisoformat("2027-04-30T06:00:00+00:00"),
    ]
    # Nonexistent on 28 March 2027: the whole month is skipped, like a day would be.
    gap = Recurrence(timezone="Europe/Paris", frequency="monthly", monthday=28, hour=2, minute=30)
    assert gap.next_after(datetime.fromisoformat("2027-03-01T00:00:00+00:00")) == (
        datetime.fromisoformat("2027-04-28T00:30:00+00:00")
    )


def test_hourly_follows_real_hours() -> None:
    rule = Recurrence(timezone="Europe/Paris", frequency="hourly", hour=0, minute=15)
    assert rule.next_after(datetime.fromisoformat("2026-10-25T00:15:00+00:00")) == (
        datetime.fromisoformat("2026-10-25T01:15:00+00:00")
    )
    assert rule.next_after(datetime.fromisoformat("2026-10-25T00:14:59+00:00")) == (
        datetime.fromisoformat("2026-10-25T00:15:00+00:00")
    )
    # India is half an hour off.
    india = Recurrence(timezone="Asia/Kolkata", frequency="hourly", hour=0, minute=0)
    assert india.next_after(datetime.fromisoformat("2026-09-30T00:00:00+00:00")) == (
        datetime.fromisoformat("2026-09-30T00:30:00+00:00")
    )


def test_a_rule_on_call_has_no_calendar() -> None:
    rule = Recurrence(timezone="Europe/Paris", frequency="trigger", hour=0, minute=0)
    assert rule.next_after(datetime.fromisoformat("2026-09-30T00:00:00+00:00")) is None
