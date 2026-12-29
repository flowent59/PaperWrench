"""Calendar recurrence, with explicit daylight-saving semantics."""

from calendar import monthrange
from datetime import UTC
from datetime import date
from datetime import datetime
from datetime import time
from datetime import timedelta
from typing import Literal
from zoneinfo import ZoneInfo
from zoneinfo import ZoneInfoNotFoundError

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import field_validator


class Recurrence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timezone: str = Field(min_length=1, max_length=100)
    #: ``trigger``: no calendar, only documents received at the secret address.
    frequency: Literal["hourly", "daily", "weekly", "monthly", "trigger"] = "daily"
    #: Ignored when hourly.
    hour: int = Field(ge=0, le=23)
    minute: int = Field(ge=0, le=59)
    weekday: int = Field(default=0, ge=0, le=6)
    #: A shorter month uses its last day.
    monthday: int = Field(default=1, ge=1, le=31)

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError("Unknown IANA timezone") from exc
        return value

    def _matches(self, day: date) -> bool:
        if self.frequency == "weekly":
            return day.weekday() == self.weekday
        if self.frequency == "monthly":
            return day.day == min(self.monthday, monthrange(day.year, day.month)[1])
        return True

    def next_after(self, after: datetime) -> datetime | None:
        """Skip nonexistent times; use the first fold once for repeated times.

        Missed occurrences are never replayed in a catch-up burst. An hourly
        rule follows real hours, so it runs in both passes of a repeated one.
        """
        if self.frequency == "trigger":
            return None
        zone = ZoneInfo(self.timezone)
        if self.frequency == "hourly":
            instant = after.astimezone(UTC).replace(second=0, microsecond=0)
            # Minute by minute, because some time zones are not whole hours apart.
            for _ in range(180):
                instant += timedelta(minutes=1)
                if instant.astimezone(zone).minute == self.minute:
                    return instant
        start = after.astimezone(zone).date()
        for offset in range(100):
            day = start + timedelta(days=offset)
            if not self._matches(day):
                continue
            local = datetime.combine(day, time(self.hour, self.minute), tzinfo=zone)
            candidate = local.astimezone(UTC)
            if candidate.astimezone(zone).replace(tzinfo=None) != local.replace(tzinfo=None):
                continue
            if candidate > after:
                return candidate
        raise ValueError("No upcoming occurrence")
