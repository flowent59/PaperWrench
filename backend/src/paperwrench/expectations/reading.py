"""Read a period written by a person: "Avril 2026", "04/2026", "T2 2026".

Never a guess. A text that names several periods, or one wider than the
expected frequency, has no readable period and its document stays to be checked.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from datetime import date

from paperwrench.expectations.engine import period_key
from paperwrench.expectations.model import Frequency
from paperwrench.extraction.engine import MONTH_SPELLINGS

#: Longer values are prose, not a period.
MAX_LENGTH = 500


def _plain(text: str) -> str:
    """Lower case without accents, on one line."""
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    kept = "".join(char for char in decomposed if not unicodedata.combining(char))
    return " ".join(kept.replace("_", " ").split())


_MONTH_NUMBERS = {
    _plain(spelling): number
    for names in MONTH_SPELLINGS.values()
    for number, spellings in enumerate(names, start=1)
    for spelling in spellings
}
_QUARTER_WORDS = {
    "premier": 1, "first": 1, "deuxieme": 2, "second": 2, "troisieme": 3, "third": 3,
    "quatrieme": 4, "fourth": 4,
}

_YEAR = r"(?:19|20)[0-9]{2}"
_MONTH = r"(?<![a-z])(?P<name>" + "|".join(
    sorted(_MONTH_NUMBERS, key=len, reverse=True)
) + r")(?![a-z])"
_QUARTER = (
    r"(?P<quarter>(?<![a-z0-9])[tq] ?[1-4](?![0-9])"
    r"|(?<![a-z0-9])[1-4][tq](?![a-z])"
    r"|(?<![a-z])(?:trimestre|quarter) [1-4](?![0-9])"
    r"|(?<![a-z0-9])(?:[1-4] ?(?:er|e|eme|st|nd|rd|th)?|" + "|".join(_QUARTER_WORDS)
    + r") ?(?:trimestre|trim|quarter)(?![a-z]))"
)
#: Between a month or quarter and its year: "avril 2026", "avril-2026", "trimestre de 2026".
_JOIN = r"[ .,/()\-]*"
_OF = r"(?:(?:de|of) )?"
_YEAR_AFTER = rf"(?P<y>{_YEAR})(?![0-9])"
_YEAR_BEFORE = rf"(?<![0-9])(?P<y>{_YEAR})"
#: A number that is not one part of a longer one, such as 12-2026-001.
_BEFORE = r"(?<![0-9])(?<![0-9][/.\-])"
_AFTER = r"(?![0-9]|[/.\-][0-9])"

_YEAR_FIRST_DATE = re.compile(
    rf"{_BEFORE}(?P<y>{_YEAR})(?P<s>[/.\- ]?)(?P<m>0[1-9]|1[0-2])(?P=s)"
    rf"(?P<d>0[1-9]|[12][0-9]|3[01]){_AFTER}"
)
_YEAR_LAST_DATE = re.compile(
    rf"{_BEFORE}(?P<a>[0-9]{{1,2}})(?P<s>[/.\- ])(?P<b>[0-9]{{1,2}})(?P=s)(?P<y>{_YEAR}){_AFTER}"
)
#: Tried in this order, so that "contrat 2024 avril 2026" is April 2026.
_NAMED_MONTHS = (
    re.compile(rf"{_MONTH}(?:\.? [0-9]{{1,2}}(?:st|nd|rd|th)?,? |{_JOIN}{_OF}){_YEAR_AFTER}"),
    re.compile(rf"{_YEAR_BEFORE}{_JOIN}{_MONTH}"),
)
_NAMED_QUARTERS = (
    re.compile(rf"{_QUARTER}{_JOIN}{_OF}{_YEAR_AFTER}"),
    re.compile(rf"{_YEAR_BEFORE}{_JOIN}{_QUARTER}"),
)
_NUMERIC_MONTHS = (
    re.compile(rf"{_BEFORE}(?P<m>[0-9]{{1,2}})[/.\-](?P<y>{_YEAR}){_AFTER}"),
    re.compile(rf"{_BEFORE}(?P<y>{_YEAR})[/.\-](?P<m>[0-9]{{1,2}}){_AFTER}"),
)
#: Too close to a plain number to be read inside a longer text.
_ONLY_MONTHS = (
    re.compile(rf"(?P<m>[0-9]{{1,2}}) (?P<y>{_YEAR})"),
    re.compile(rf"(?P<y>{_YEAR}) ?(?P<m>[0-9]{{2}})"),
)
_LONE_MONTH = re.compile(_MONTH)
_LONE_QUARTER = re.compile(_QUARTER)
_LONE_YEAR = re.compile(rf"(?<![0-9]){_YEAR}(?![0-9])")


class _Unreadable(ValueError):
    pass


def _day(year: str, month: str, day: str) -> date:
    try:
        return date(int(year), int(month), int(day))
    except ValueError as exc:
        raise _Unreadable from exc


def _either_order(found: re.Match[str], day_first: bool | None) -> set[date]:
    """One date, or the two that "05/04/2026" may stand for."""
    first, second, year = found["a"], found["b"], found["y"]
    if day_first is True or int(first) > 12:
        return {_day(year, second, first)}
    if day_first is False or int(second) > 12:
        return {_day(year, first, second)}
    return {_day(year, second, first), _day(year, first, second)}


def _quarter(found: re.Match[str]) -> int:
    text = found["quarter"]
    for word, number in _QUARTER_WORDS.items():
        if word in text:
            return number
    return next(int(char) for char in text if char in "1234")


def _keys(text: str, frequency: Frequency, day_first: bool | None) -> set[str]:
    left = text

    def take(*patterns: re.Pattern[str]) -> Iterator[re.Match[str]]:
        """Every match, removed from the text so that each piece is read once."""
        nonlocal left
        for pattern in patterns:
            found = list(pattern.finditer(left))
            left = pattern.sub(" | ", left)
            yield from found

    days: set[date] = set()
    quarters: set[date] = set()
    for pattern in _ONLY_MONTHS:
        if only := pattern.fullmatch(text):
            days.add(_day(only["y"], only["m"], "1"))
            left = ""
    for found in take(_YEAR_FIRST_DATE):
        days.add(_day(found["y"], found["m"], found["d"]))
    for found in take(_YEAR_LAST_DATE):
        days |= _either_order(found, day_first)
    for found in take(*_NAMED_MONTHS):
        days.add(date(int(found["y"]), _MONTH_NUMBERS[found["name"]], 1))
    for found in take(*_NAMED_QUARTERS):
        quarters.add(date(int(found["y"]), _quarter(found) * 3 - 2, 1))
    for found in take(*_NUMERIC_MONTHS):
        days.add(_day(found["y"], found["m"], "1"))
    lone_months = [_MONTH_NUMBERS[found["name"]] for found in take(_LONE_MONTH)]
    lone_quarters = [_quarter(found) for found in take(_LONE_QUARTER)]
    dated = {day.year for day in days | quarters}

    if frequency is Frequency.YEARLY:
        return {f"{year:04d}" for year in dated | {int(found[0]) for found in take(_LONE_YEAR)}}
    # "de janvier à mars 2026": the month without a year can only add a doubt.
    for year in dated:
        days |= {date(year, month, 1) for month in lone_months}
        quarters |= {date(year, quarter * 3 - 2, 1) for quarter in lone_quarters}
    if frequency is Frequency.QUARTERLY:
        days |= quarters
    return {period_key(day, frequency) for day in days}


def read_period(text: str, frequency: Frequency, day_first: bool | None = None) -> str | None:
    """Key of the one period ``text`` names, or ``None``.

    ``day_first`` settles "05/04/2026". Without it, such a date is only read
    when both ways of reading it fall in the same period.
    """
    if len(text) > MAX_LENGTH:
        return None
    try:
        found = _keys(_plain(text), frequency, day_first)
    except _Unreadable:
        return None
    return found.pop() if len(found) == 1 else None
