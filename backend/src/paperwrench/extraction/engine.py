"""Pure extraction. No I/O, clock, locale guess or logging of document text.

RE2 matches in time linear to the text, so a user-written pattern cannot cause
catastrophic backtracking. It has no backreferences or look-around.
"""

from __future__ import annotations

import re
from datetime import date
from decimal import Decimal
from itertools import islice
from typing import Any

import re2

from paperwrench.extraction.model import MAX_CAPTURE_LENGTH
from paperwrench.extraction.model import MAX_MATCHES
from paperwrench.extraction.model import MAX_TEXT_LENGTH
from paperwrench.extraction.model import Conversion
from paperwrench.extraction.model import DateConversion
from paperwrench.extraction.model import ExtractionErrorCode
from paperwrench.extraction.model import ExtractionMatch
from paperwrench.extraction.model import ExtractionOutcome
from paperwrench.extraction.model import ExtractionPattern
from paperwrench.extraction.model import ExtractionStatus
from paperwrench.extraction.model import IntegerConversion
from paperwrench.extraction.model import MonetaryConversion
from paperwrench.extraction.model import MonthNames
from paperwrench.extraction.model import ThousandsSeparator
from paperwrench.paperless.models import MonetaryAmount

# French typography separates thousands with a no-break or narrow no-break space.
_THOUSANDS: dict[ThousandsSeparator, str] = {
    "none": "",
    "space": " \u00a0\u202f",
    "dot": ".",
    "comma": ",",
    "apostrophe": "'\u2019",
}
_DECIMAL = {"comma": ",", "dot": "."}
_DATE_SEPARATOR = re.compile(r"\s*[/.\-]\s*|\s+")
MONTH_SPELLINGS: dict[MonthNames, tuple[tuple[str, ...], ...]] = {
    "fr": (
        ("janvier", "janv"), ("février", "fevrier", "févr", "fevr"), ("mars",),
        ("avril", "avr"), ("mai",), ("juin",), ("juillet", "juil"), ("août", "aout"),
        ("septembre", "sept"), ("octobre", "oct"), ("novembre", "nov"),
        ("décembre", "decembre", "déc", "dec"),
    ),
    "en": (
        ("january", "jan"), ("february", "feb"), ("march", "mar"), ("april", "apr"),
        ("may",), ("june", "jun"), ("july", "jul"), ("august", "aug"),
        ("september", "sept", "sep"), ("october", "oct"), ("november", "nov"),
        ("december", "dec"),
    ),
}


class _InvalidPattern(ValueError):
    pass


def _compile(spec: ExtractionPattern) -> Any:
    options = re2.Options()
    options.log_errors = False
    options.case_sensitive = not spec.ignore_case
    try:
        compiled = re2.compile(spec.pattern, options)
    except re2.error as exc:
        raise _InvalidPattern("The pattern is not valid RE2 syntax.") from exc
    if spec.group > compiled.groups:
        raise _InvalidPattern("The pattern does not have this capture group.")
    return compiled


def check_pattern(spec: ExtractionPattern) -> str | None:
    """Explain why a pattern cannot run, or return ``None``."""
    try:
        _compile(spec)
    except _InvalidPattern as exc:
        return str(exc)
    return None


def _digits(raw: str, thousands: ThousandsSeparator) -> str:
    """Whole digits, with groups of exactly three when a separator is present."""
    if separators := _THOUSANDS[thousands]:
        grouped = rf"[0-9]{{1,3}}(?:([{separators}])[0-9]{{3}}(?:\1[0-9]{{3}})*)?"
        if re.fullmatch(grouped, raw):
            return re.sub(r"[^0-9]", "", raw)
    if not re.fullmatch(r"[0-9]+", raw):
        raise ValueError("unexpected digits or separators")
    return raw


def _sign(raw: str) -> tuple[str, str]:
    return ("-", raw[1:]) if raw.startswith("-") else ("", raw)


def _integer(raw: str, conversion: IntegerConversion) -> int:
    sign, digits = _sign(raw)
    return int(sign + _digits(digits, conversion.thousands))


def _monetary(raw: str, conversion: MonetaryConversion) -> str:
    sign, amount = _sign(raw)
    whole, separator, cents = amount.partition(_DECIMAL[conversion.decimal])
    if separator and not re.fullmatch(r"[0-9]{1,2}", cents):
        raise ValueError("expected one or two decimals")
    number = Decimal(f"{sign}{_digits(whole, conversion.thousands)}.{cents or '0'}")
    rendered = str(MonetaryAmount(currency=conversion.currency, amount=number))
    MonetaryAmount.parse(rendered)
    return rendered


def _month(raw: str, names: MonthNames | None) -> int:
    if re.fullmatch(r"[0-9]{1,2}", raw):
        return int(raw)
    if names is not None:
        for number, spellings in enumerate(MONTH_SPELLINGS[names], start=1):
            if raw.casefold() in spellings:
                return number
    raise ValueError("unknown month")


def _date(raw: str, conversion: DateConversion) -> str:
    text = raw
    if conversion.month_names is not None:
        # "1er janvier", "January 1st, 2026" and "janv. 2026".
        text = re.sub(r"\b([0-9]{1,2})(?:er|st|nd|rd|th)\b", r"\1", text, flags=re.IGNORECASE)
        text = re.sub(r"(?<=\w)[.,](?=\s)", "", text)
    parts = _DATE_SEPARATOR.split(text)
    if len(parts) != len(conversion.order):
        raise ValueError("unexpected number of date parts")
    named = dict(zip(conversion.order, parts, strict=True))
    # A two-digit year would need a guessed century.
    if not re.fullmatch(r"[0-9]{4}", named["y"]):
        raise ValueError("expected a four-digit year")
    day = named.get("d", "1")
    if not re.fullmatch(r"[0-9]{1,2}", day):
        raise ValueError("expected a day number")
    return date(int(named["y"]), _month(named["m"], conversion.month_names), int(day)).isoformat()


def _convert(raw: str, conversion: Conversion) -> str | int:
    if isinstance(conversion, IntegerConversion):
        return _integer(raw, conversion)
    if isinstance(conversion, MonetaryConversion):
        return _monetary(raw, conversion)
    if isinstance(conversion, DateConversion):
        return _date(raw, conversion)
    return " ".join(raw.split())


def _match(found: Any, spec: ExtractionPattern) -> ExtractionMatch:
    captured = found.group(spec.group)
    start, end = found.span(spec.group if captured is not None else 0)
    raw = (captured or "").strip()
    result = ExtractionMatch(start=start, end=end, text=raw[:MAX_CAPTURE_LENGTH])
    if not raw:
        result.error = ExtractionErrorCode.CAPTURE_EMPTY
    elif len(raw) > MAX_CAPTURE_LENGTH:
        result.error = ExtractionErrorCode.CAPTURE_TOO_LONG
    else:
        try:
            result.value = _convert(raw, spec.conversion)
        except ValueError:
            result.error = ExtractionErrorCode.CONVERSION_FAILED
    return result


def extract(text: str, spec: ExtractionPattern) -> ExtractionOutcome:
    """Find the one value ``spec`` describes, or say why there is not one."""
    if len(text) > MAX_TEXT_LENGTH:
        return ExtractionOutcome(
            status=ExtractionStatus.ERROR, error=ExtractionErrorCode.TEXT_TOO_LONG
        )
    try:
        compiled = _compile(spec)
    except _InvalidPattern:
        return ExtractionOutcome(
            status=ExtractionStatus.ERROR, error=ExtractionErrorCode.INVALID_PATTERN
        )
    found = list(islice(compiled.finditer(text), MAX_MATCHES + 1))
    truncated = len(found) > MAX_MATCHES
    matches = [_match(item, spec) for item in found[:MAX_MATCHES]]
    if not matches:
        return ExtractionOutcome(status=ExtractionStatus.NONE)
    first = matches[0]
    identical = (
        spec.accept_identical
        and not truncated
        and all(item.error is None and item.value == first.value for item in matches)
    )
    if len(matches) > 1 and not identical:
        return ExtractionOutcome(
            status=ExtractionStatus.MULTIPLE, matches=matches, truncated=truncated
        )
    if first.error is not None:
        return ExtractionOutcome(
            status=ExtractionStatus.ERROR, matches=matches, error=first.error
        )
    return ExtractionOutcome(status=ExtractionStatus.UNIQUE, value=first.value, matches=matches)
