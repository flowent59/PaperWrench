"""Amounts that stand out, amounts that come back, and dates that are coming.

Plain rules, written on the screen that shows them. They say "to check", never
that something is wrong. A missing document is reported by the expectations.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from datetime import timedelta
from decimal import Decimal
from enum import StrEnum
from itertools import pairwise
from statistics import median

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field

from paperwrench.analytics.chart_model import Excluded
from paperwrench.analytics.chart_model import Unit
from paperwrench.analytics.charts import Library
from paperwrench.analytics.charts import read_amount
from paperwrench.filters.model import CustomFieldRef
from paperwrench.paperless.models import Document
from paperwrench.scans.service import digest

#: Earlier amounts an amount is compared with.
COMPARED = 12
#: Fewer say nothing about what is usual.
MIN_COMPARED = 5
HIGH = Decimal("1.5")
APART = Decimal("1.2")
#: Amounts that change every time, such as shop receipts, have nothing usual about them.
MAX_UNSETTLED = 1
#: Only recent documents are worth a look.
RECENT_DAYS = 366
#: A payment that stopped longer ago is not news.
STOPPED_DAYS = 730
#: Two amounts closer than this are the same price.
SAME_PRICE = Decimal("0.01")


class Rhythm(StrEnum):
    MONTHLY = "monthly"
    QUARTERLY = "quarterly"
    YEARLY = "yearly"


@dataclass(frozen=True)
class _Pace:
    shortest: int
    longest: int
    documents: int
    #: Days after the latest document before it seems to have stopped.
    silence: int


_PACES = {
    Rhythm.MONTHLY: _Pace(24, 38, 4, 65),
    Rhythm.QUARTERLY: _Pace(80, 102, 4, 140),
    Rhythm.YEARLY: _Pace(335, 395, 3, 430),
}


class WatchSettings(BaseModel):
    """What one person wants to be told about. Empty amounts: every amount field."""

    model_config = ConfigDict(extra="forbid")

    amount_fields: list[int] = Field(default_factory=list, max_length=20)
    date_fields: list[int] = Field(default_factory=list, max_length=20)


class Evidence(BaseModel):
    document_id: int
    day: date
    value: Decimal


class Signal(BaseModel):
    #: Changes with what it reports, so a dismissed signal returns with new values.
    id: str
    dismissed: bool = False
    field_name: str
    correspondent: str | None
    document_type: str | None


class UnusualAmount(Signal):
    document_id: int
    title: str
    day: date
    value: Decimal
    unit: Unit
    #: The middle one of the earlier amounts.
    usual: Decimal
    compared: list[Evidence]


class PriceChange(BaseModel):
    before: Decimal
    after: Decimal
    percent: float
    document_id: int
    day: date


class RegularAmount(Signal):
    rhythm: Rhythm
    unit: Unit
    latest: Evidence
    #: All that was counted in the twelve months up to the latest document.
    yearly_total: Decimal
    change: PriceChange | None
    stopped: bool
    document_ids: list[int]


class ComingDate(Signal):
    document_id: int
    title: str
    day: date


class WatchChoice(BaseModel):
    field_id: int
    name: str


class WatchResult(BaseModel):
    settings: WatchSettings
    amount_choices: list[WatchChoice]
    date_choices: list[WatchChoice]
    today: date
    unusual: list[UnusualAmount]
    regular: list[RegularAmount]
    coming: list[ComingDate]


@dataclass(frozen=True)
class _Entry:
    document: Document
    day: date
    value: Decimal


@dataclass(frozen=True)
class Payee:
    """Amounts are only compared when all of this is the same."""

    field_id: int
    unit: Unit
    correspondent: int
    document_type: int | None

    @property
    def identity(self) -> list[object]:
        return [self.field_id, self.unit.currency, self.correspondent, self.document_type]


def _day(document: Document) -> date | None:
    try:
        return date.fromisoformat((document.created or "")[:10])
    except ValueError:
        return None


def payees(
    documents: Iterable[Document], fields: list[CustomFieldRef], library: Library
) -> dict[Payee, list[_Entry]]:
    found: dict[Payee, list[_Entry]] = {}
    for document in documents:
        day = _day(document)
        if day is None or document.correspondent is None:
            continue
        for field in fields:
            amount = read_amount(field, document, library)
            # A credit note is neither a price nor something to compare one with.
            if isinstance(amount, Excluded) or amount.value <= 0:
                continue
            found.setdefault(
                Payee(field.field_id, amount.unit, document.correspondent, document.document_type),
                [],
            ).append(_Entry(document, day, amount.value))
    for entries in found.values():
        entries.sort(key=lambda entry: (entry.day, entry.document.id))
    return found


def _names(payee: Payee, library: Library) -> dict[str, str | None]:
    return {
        "field_name": library.definitions[payee.field_id].name,
        "correspondent": library.correspondents.get(payee.correspondent),
        "document_type": library.document_types.get(payee.document_type or 0),
    }


def unusual_amounts(
    found: dict[Payee, list[_Entry]], library: Library, today: date
) -> list[UnusualAmount]:
    """Half as much again as usual and a fifth above every earlier amount, or the opposite.

    The second condition keeps the first winter bill, or a second one at the new
    price, from being reported.
    """
    signals: list[UnusualAmount] = []
    for payee, entries in found.items():
        for index, entry in enumerate(entries):
            before = entries[max(0, index - COMPARED):index]
            if len(before) < MIN_COMPARED or (today - entry.day).days > RECENT_DAYS:
                continue
            values = [item.value for item in before]
            usual = median(values)
            unsettled = sum(not usual / 2 <= value <= usual * HIGH for value in values)
            if unsettled > MAX_UNSETTLED:
                continue
            if not (
                (entry.value > usual * HIGH and entry.value > max(values) * APART)
                or (entry.value < usual / 2 and entry.value < min(values) / APART)
            ):
                continue
            signals.append(UnusualAmount(
                id=digest(["unusual", *payee.identity, entry.document.id, str(entry.value)]),
                document_id=entry.document.id, title=entry.document.title, day=entry.day,
                value=entry.value, unit=payee.unit, usual=usual,
                compared=[_evidence(item) for item in before],
                **_names(payee, library),
            ))
    return sorted(signals, key=lambda item: (item.day, item.document_id), reverse=True)


def _evidence(entry: _Entry) -> Evidence:
    return Evidence(document_id=entry.document.id, day=entry.day, value=entry.value)


def _rhythm(entries: list[_Entry]) -> Rhythm | None:
    days = sorted({entry.day for entry in entries})[-COMPARED - 1:]
    gaps = [(later - earlier).days for earlier, later in pairwise(days)]
    for rhythm, pace in _PACES.items():
        inside = sum(pace.shortest <= gap <= pace.longest for gap in gaps)
        if len(days) >= pace.documents and inside * 4 >= len(gaps) * 3:
            return rhythm
    return None


def _same(one: Decimal, other: Decimal) -> bool:
    return abs(one - other) <= abs(other) * SAME_PRICE


def _price_change(entries: list[_Entry], rhythm: Rhythm) -> PriceChange | None:
    """Latest change, where amounts are a price: a heating bill moves every month."""
    recent = entries[-COMPARED - 1:]
    pairs = list(pairwise(recent))
    steady = sum(_same(later.value, earlier.value) for earlier, later in pairs)
    if rhythm is not Rhythm.YEARLY and steady * 2 < len(pairs):
        return None
    for earlier, later in reversed(pairs):
        if not _same(later.value, earlier.value):
            return PriceChange(
                before=earlier.value, after=later.value, day=later.day,
                document_id=later.document.id,
                percent=float((later.value - earlier.value) / earlier.value * 100),
            )
    return None


def regular_amounts(
    found: dict[Payee, list[_Entry]], library: Library, today: date, expected: set[Payee]
) -> list[RegularAmount]:
    """``expected`` payees have their missing documents reported elsewhere."""
    signals: list[RegularAmount] = []
    for payee, entries in found.items():
        rhythm = _rhythm(entries)
        latest = entries[-1]
        silence = (today - latest.day).days
        if rhythm is None or silence > STOPPED_DAYS:
            continue
        change = _price_change(entries, rhythm)
        stopped = payee not in expected and silence > _PACES[rhythm].silence
        year = [item for item in entries if item.day > latest.day - timedelta(days=360)]
        signals.append(RegularAmount(
            id=digest([
                "regular", *payee.identity, rhythm.value, stopped,
                change and [change.document_id, str(change.after)],
            ]),
            rhythm=rhythm, unit=payee.unit, latest=_evidence(latest),
            yearly_total=sum((item.value for item in year), Decimal(0)),
            change=change, stopped=stopped,
            document_ids=[item.document.id for item in reversed(entries)][:100],
            **_names(payee, library),
        ))
    return sorted(signals, key=lambda item: (item.unit.currency or "", -item.yearly_total, item.id))


def coming_dates(
    documents: Iterable[Document], fields: list[CustomFieldRef], library: Library, today: date
) -> list[ComingDate]:
    signals: list[ComingDate] = []
    for document in documents:
        for field in fields:
            raw = document.custom_field_map.get(field.field_id)
            try:
                day = date.fromisoformat(str(raw)[:10])
            except ValueError:
                continue
            if day < today:
                continue
            signals.append(ComingDate(
                id=digest(["coming", field.field_id, document.id, day.isoformat()]),
                document_id=document.id, title=document.title, day=day,
                field_name=library.definitions[field.field_id].name,
                correspondent=library.correspondents.get(document.correspondent or 0),
                document_type=library.document_types.get(document.document_type or 0),
            ))
    return sorted(signals, key=lambda item: (item.day, item.document_id))
