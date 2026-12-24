"""Pure extraction: matches, ambiguity, typed conversion and hostile input."""

from __future__ import annotations

import time
from typing import Any

import pytest
from pydantic import ValidationError

from paperwrench.extraction import ExtractionPattern
from paperwrench.extraction import check_pattern
from paperwrench.extraction import extract
from paperwrench.extraction.model import MAX_CAPTURE_LENGTH
from paperwrench.extraction.model import MAX_MATCHES
from paperwrench.extraction.model import MAX_PATTERN_LENGTH
from paperwrench.extraction.model import MAX_TEXT_LENGTH


def spec(pattern: str, conversion: dict[str, Any] | None = None, **extra: Any) -> ExtractionPattern:
    return ExtractionPattern.model_validate(
        {"pattern": pattern, "conversion": conversion or {"kind": "text"}, **extra}
    )


def convert(raw: str, conversion: dict[str, Any]) -> str | int | None:
    outcome = extract(raw, spec(r"(?s)^(.*)$", conversion))
    if outcome.status == "error":
        assert outcome.error == "CONVERSION_FAILED"
        assert outcome.value is None
    return outcome.value


def test_unique_match_reports_value_and_position() -> None:
    text = "Société Élan\nFacture n° FA-2026-014 du 3 mars"
    outcome = extract(text, spec(r"Facture n° (\S+)"))
    assert (outcome.status, outcome.value) == ("unique", "FA-2026-014")
    match = outcome.matches[0]
    assert text[match.start : match.end] == match.text == "FA-2026-014"


def test_absent_text_or_match_is_not_an_error() -> None:
    for text in ("", "Relevé de compte"):
        outcome = extract(text, spec(r"Facture (\S+)"))
        assert (outcome.status, outcome.value, outcome.matches) == ("none", None, [])


def test_several_matches_are_ambiguous_and_never_pick_the_first() -> None:
    money = {"kind": "monetary", "currency": "EUR", "decimal": "comma"}
    outcome = extract("HT 100,00 TTC 120,00", spec(r"(\d+,\d{2})", money))
    assert (outcome.status, outcome.value) == ("multiple", None)
    assert [match.value for match in outcome.matches] == ["EUR100.00", "EUR120.00"]


def test_identical_matches_need_an_explicit_choice() -> None:
    text = "Réf A1 - page 1\nRéf A1 - page 2"
    assert extract(text, spec(r"Réf (\w+)")).status == "multiple"
    accepted = extract(text, spec(r"Réf (\w+)", accept_identical=True))
    assert (accepted.status, accepted.value) == ("unique", "A1")
    assert extract(text + "\nRéf B2", spec(r"Réf (\w+)", accept_identical=True)).value is None


def test_identical_matches_beyond_the_limit_stay_ambiguous() -> None:
    outcome = extract("A1 " * (MAX_MATCHES + 1), spec(r"(A1)", accept_identical=True))
    assert (outcome.status, outcome.truncated) == ("multiple", True)
    assert len(outcome.matches) == MAX_MATCHES


@pytest.mark.parametrize(("pattern", "text"), [(r"Réf:(\w*)", "Réf:"), (r"a(b)?", "a")])
def test_empty_or_unused_capture_is_an_error(pattern: str, text: str) -> None:
    outcome = extract(text, spec(pattern))
    assert (outcome.status, outcome.error, outcome.value) == ("error", "CAPTURE_EMPTY", None)


def test_group_choice_case_and_text_cleanup() -> None:
    assert extract("de X vers Y", spec(r"de (\w) vers (\w)", group=2)).value == "Y"
    assert extract("FACTURE É9", spec(r"facture (é\d)")).status == "none"
    assert extract("FACTURE É9", spec(r"facture (é\d)", ignore_case=True)).value == "É9"
    assert convert("  Jean \n Dupont ", {"kind": "text"}) == "Jean Dupont"


@pytest.mark.parametrize("pattern", ["(", r"(a)\1", r"(?=(a))", r"(a{5000})", "a"])
def test_unsupported_pattern_or_missing_group_is_rejected(pattern: str) -> None:
    assert check_pattern(spec(pattern))
    assert extract("a", spec(pattern)).error == "INVALID_PATTERN"


def test_valid_pattern_has_no_problem() -> None:
    assert check_pattern(spec("(a)")) is None


@pytest.mark.parametrize(
    ("raw", "thousands", "expected"),
    [
        ("42", "none", 42), ("-7", "none", -7), ("0012", "none", 12),
        ("1 234 567", "space", 1234567), ("1\u202f234", "space", 1234),
        ("1234", "space", 1234), ("1.234", "dot", 1234), ("1'234", "apostrophe", 1234),
        ("1.234", "none", None), ("12 34", "space", None), ("1 234\u00a0567", "space", None),
        ("1,5", "none", None), ("\u0661\u0662", "none", None), ("douze", "none", None),
    ],
)
def test_integer(raw: str, thousands: str, expected: int | None) -> None:
    assert convert(raw, {"kind": "integer", "thousands": thousands}) == expected


@pytest.mark.parametrize(
    ("raw", "decimal", "thousands", "expected"),
    [
        ("1 234,56", "comma", "space", "EUR1234.56"), ("1.234,5", "comma", "dot", "EUR1234.50"),
        ("1,234.56", "dot", "comma", "EUR1234.56"), ("100", "comma", "none", "EUR100.00"),
        ("-12,30", "comma", "none", "EUR-12.30"),
        # The same text under another declared format is refused, not reinterpreted.
        ("1,234", "comma", "none", None), ("1.234,56", "dot", "comma", None),
        ("12,345", "comma", "none", None), ("12,", "comma", "none", None),
        ("12,30 €", "comma", "none", None), (",50", "comma", "none", None),
    ],
)
def test_monetary(raw: str, decimal: str, thousands: str, expected: str | None) -> None:
    conversion = {
        "kind": "monetary", "currency": "EUR", "decimal": decimal, "thousands": thousands,
    }
    assert convert(raw, conversion) == expected


def test_large_amount_keeps_every_digit() -> None:
    money = {"kind": "monetary", "currency": "EUR", "decimal": "comma"}
    assert convert("12345678901234567,89", money) == "EUR12345678901234567.89"


@pytest.mark.parametrize(
    ("raw", "order", "names", "expected"),
    [
        ("03/04/2026", "dmy", None, "2026-04-03"), ("03/04/2026", "mdy", None, "2026-03-04"),
        ("2026-04-03", "ymd", None, "2026-04-03"), ("3.4.2026", "dmy", None, "2026-04-03"),
        ("1er août 2026", "dmy", "fr", "2026-08-01"), ("12 DÉC. 2026", "dmy", "fr", "2026-12-12"),
        ("January 1st, 2026", "mdy", "en", "2026-01-01"),
        ("février 2028", "my", "fr", "2028-02-01"), ("2026/09", "ym", None, "2026-09-01"),
        ("29/02/2028", "dmy", None, "2028-02-29"), ("29/02/2026", "dmy", None, None),
        ("13/13/2026", "dmy", None, None), ("03/04/26", "dmy", None, None),
        ("3 avril 2026", "dmy", None, None), ("3 april 2026", "dmy", "fr", None),
        ("04/2026", "dmy", None, None),
    ],
)
def test_date(raw: str, order: str, names: str | None, expected: str | None) -> None:
    assert convert(raw, {"kind": "date", "order": order, "month_names": names}) == expected


@pytest.mark.parametrize(
    "conversion",
    [
        {"kind": "monetary", "currency": "EUR"},
        {"kind": "monetary", "currency": "€", "decimal": "comma"},
        {"kind": "monetary", "currency": "EUR", "decimal": "comma", "thousands": "comma"},
        {"kind": "date"},
    ],
)
def test_conversion_must_be_declared_without_ambiguity(conversion: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        spec("(a)", conversion)


def test_size_limits() -> None:
    with pytest.raises(ValidationError):
        spec("a" * (MAX_PATTERN_LENGTH + 1))
    assert extract("a" * (MAX_TEXT_LENGTH + 1), spec("(b)")).error == "TEXT_TOO_LONG"
    assert extract("a" * (MAX_CAPTURE_LENGTH + 1), spec("(a+)")).error == "CAPTURE_TOO_LONG"


@pytest.mark.parametrize("pattern", ["(a+)+$", "((a|aa)+)b", "((.*)(.*)(.*)(.*)(.*))x"])
def test_pathological_patterns_stay_linear(pattern: str) -> None:
    started = time.monotonic()
    extract("a" * 200_000 + "!", spec(pattern))
    # Backtracking engines need longer than the age of the universe here.
    assert time.monotonic() - started < 5
