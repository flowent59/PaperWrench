"""Which names look like the same thing written twice. Suggestions only.

Pure text, no I/O. Two names are close when they are equal once accents, case,
punctuation, word order and legal forms are set aside, or when one character
separates them. Their digits must match: "2025" is not a typo for "2024".
"""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from collections.abc import Iterable
from collections.abc import Mapping

#: Left out of company names, unless nothing else remains.
LEGAL_FORMS = frozenset({
    "sa", "sas", "sasu", "sarl", "eurl", "sci", "snc", "gmbh", "ag", "ltd", "inc", "llc", "plc",
    "bv", "nv", "srl", "spa",
})
#: Below this length one different letter is usually another word.
MIN_TYPO_LENGTH = 5


def words(name: str) -> list[str]:
    folded = unicodedata.normalize("NFKD", name.casefold())
    plain = "".join(char for char in folded if not unicodedata.combining(char))
    # "E.D.F." is "EDF", while "Jean-Paul" is two words.
    plain = re.sub(r"\b(\w)\.(?=\w\b)", r"\1", plain)
    found = re.findall(r"[^\W_]+", plain)
    return [word for word in found if word not in LEGAL_FORMS] or found


def _keys(name: str) -> set[str]:
    """Two names sharing a key are close."""
    found = words(name)
    if not found:
        # Only punctuation or symbols: nothing to compare but the name itself.
        return {f"={name}"}
    keys = {" ".join(sorted(found)), "".join(found)}
    joined = "".join(found)
    letters = re.sub(r"\d", "", joined)
    if len(letters) >= MIN_TYPO_LENGTH:
        digits = " ".join(re.findall(r"\d+", joined))
        # Removing one letter from each side finds a letter added, lost, changed
        # or swapped, without comparing every pair.
        keys.update(
            f"~{digits}~{letters[:index]}{letters[index + 1:]}" for index in range(len(letters))
        )
        keys.add(f"~{digits}~{letters}")
    return keys


def close_names(names: Mapping[int, str]) -> list[list[int]]:
    """Groups of two or more ids, in the order given."""
    parent = {item: item for item in names}

    def root(item: int) -> int:
        while parent[item] != item:
            parent[item] = parent[parent[item]]
            item = parent[item]
        return item

    first: dict[str, int] = {}
    for item, name in names.items():
        for key in _keys(name):
            if key in first:
                parent[root(item)] = root(first[key])
            else:
                first[key] = item
    groups: dict[int, list[int]] = defaultdict(list)
    for item in names:
        groups[root(item)].append(item)
    return _several(groups.values())


def _several(groups: Iterable[list[int]]) -> list[list[int]]:
    return [group for group in groups if len(group) > 1]
