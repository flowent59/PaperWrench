"""What leaves PaperWrench: a shortened text without the most common identifiers.

Masking is a best effort on recognisable formats. It does not make a document
anonymous: names, addresses and amounts stay readable.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

GAP = "\n[...]\n"
MASK = "[masked]"

_EMAIL = re.compile(r"[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,4}")
_IBAN = re.compile(r"\b[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]{4}){2,7}(?:[ \u00a0]?[A-Z0-9]{1,3})?\b")
# French social security number: sex, year, month, place, order and optional key.
_NIR = re.compile(
    r"(?<!\d)[12] ?\d{2} ?(?:0[1-9]|1[0-2]) ?\d[\dAB] ?\d{3} ?\d{3}(?: ?\d{2})?(?!\d)"
)
_CARD = re.compile(r"(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)")
_PHONE = re.compile(
    r"(?<![\d+])(?:\+\d{1,3}(?:[ .\-\u00a0]?\(?\d{1,4}\)?){3,6}"
    r"|0[1-9](?:[ .\-\u00a0]?\d{2}){4})(?!\d)"
)


@dataclass(frozen=True)
class Excerpt:
    text: str
    shortened: bool
    masked: int


def _luhn(digits: str) -> bool:
    total = 0
    for index, digit in enumerate(reversed(digits)):
        number = int(digit) * (2 if index % 2 else 1)
        total += number - 9 if number > 9 else number
    return total % 10 == 0


def _iban_length(candidate: str) -> int:
    """Characters of the longest valid IBAN at the start, spaces included, or zero.

    The pattern can swallow the word that follows, such as "BIC".
    """
    for end in range(len(candidate), 14, -1):
        compact = re.sub(r"\s", "", candidate[:end])
        moved = compact[4:] + compact[:4]
        if candidate[end - 1].isspace() or len(compact) < 15:
            continue
        if int("".join(str(int(item, 36)) for item in moved)) % 97 == 1:
            return end
    return 0


def mask(text: str) -> tuple[str, int]:
    count = 0

    def hide(_match: re.Match[str]) -> str:
        nonlocal count
        count += 1
        return MASK

    def hide_card(match: re.Match[str]) -> str:
        return hide(match) if _luhn(re.sub(r"\D", "", match[0])) else match[0]

    def hide_iban(match: re.Match[str]) -> str:
        length = _iban_length(match[0])
        return hide(match) + match[0][length:] if length else match[0]

    text = _IBAN.sub(hide_iban, _EMAIL.sub(hide, text))
    text = _NIR.sub(hide, text)
    text = _CARD.sub(hide_card, text)
    return _PHONE.sub(hide, text), count


def excerpt(content: str, limit: int, *, masking: bool) -> Excerpt:
    """Keep the start and the end: totals and references are often on the last lines.

    Masking runs first, so that a cut never leaves half an identifier readable.
    """
    text = content.strip()
    count = 0
    if masking:
        text, count = mask(text)
    if len(text) <= limit:
        return Excerpt(text, False, count)
    head = limit * 3 // 4
    tail = limit - head - len(GAP)
    return Excerpt(text[:head] + GAP + text[-tail:], True, count)
