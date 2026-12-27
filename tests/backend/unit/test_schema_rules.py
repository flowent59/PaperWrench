"""Typed matrix of the version 2 schema rules."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import TypeAdapter
from pydantic import ValidationError

from paperwrench.errors import PaperWrenchError
from paperwrench.filters.catalog import FieldCatalog
from paperwrench.filters.model import DatasetQuery
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.schemas.model import SchemaDefinition
from paperwrench.schemas.model import SchemaRule
from paperwrench.schemas.model import StoredRules
from paperwrench.schemas.service import evaluate_document
from paperwrench.schemas.service import validate_rules
from tests.backend.unit.scan_fixtures import FIELDS
from tests.backend.unit.scan_fixtures import core
from tests.backend.unit.scan_fixtures import custom
from tests.backend.unit.scan_fixtures import document

DEFINITIONS = {item["id"]: CustomField.model_validate(item) for item in FIELDS}
CATALOG = FieldCatalog(list(DEFINITIONS.values()))

PATTERN = {"kind": "pattern", "field": custom(1), "field_type": "text", "pattern": r"FA-\d{3}"}
AMOUNT = {"kind": "range", "field": custom(2), "field_type": "monetary"}
QUANTITY = {"kind": "range", "field": custom(4), "field_type": "integer"}
DUE = {"kind": "range", "field": custom(3), "field_type": "date"}
AFTER = {
    "kind": "compare", "field": custom(3), "field_type": "date", "operator": "greater_or_equal",
    "other_field": core("created"), "other_type": "date",
}
NET = {
    "kind": "compare", "field": custom(8), "field_type": "monetary", "operator": "less_or_equal",
    "other_field": custom(2), "other_type": "monetary",
}
WHEN_PAID = {
    "kind": "required_when", "field": custom(3), "field_type": "date",
    "condition": {
        "field": custom(6), "field_type": "boolean", "operator": "equals", "value": False,
    },
}
WHEN_AMOUNT = {
    "kind": "required_when", "field": custom(1), "field_type": "text",
    "condition": {"field": custom(2), "field_type": "monetary", "operator": "present"},
}


def rule(raw: dict[str, Any]) -> SchemaRule:
    parsed: SchemaRule = TypeAdapter(SchemaRule).validate_python(raw)
    return parsed


@pytest.mark.parametrize(("raw", "values", "status", "code"), [
    (PATTERN, {1: "FA-123"}, "pass", None),
    (PATTERN, {1: "FA-1234"}, "fail", "PATTERN_MISMATCH"),
    (PATTERN, {1: "fa-123"}, "fail", "PATTERN_MISMATCH"),
    ({**PATTERN, "ignore_case": True}, {1: "fa-123"}, "pass", None),
    # Empty text is a value; absent and null are not.
    (PATTERN, {1: ""}, "fail", "PATTERN_MISMATCH"),
    (PATTERN, {1: None}, "skipped", None),
    (PATTERN, {}, "skipped", None),
    ({**AMOUNT, "minimum": "0.10"}, {2: "EUR0.10"}, "pass", None),
    ({**AMOUNT, "minimum": "0.10"}, {2: "EUR0.09"}, "fail", "OUT_OF_RANGE"),
    ({**AMOUNT, "minimum": "0"}, {2: "invalid"}, "fail", "MALFORMED_VALUE"),
    ({**QUANTITY, "minimum": 0, "maximum": 5}, {4: 0}, "pass", None),
    ({**QUANTITY, "minimum": 0, "maximum": 5}, {4: 6}, "fail", "OUT_OF_RANGE"),
    ({**DUE, "maximum": "2026-02-28"}, {3: "2026-02-28"}, "pass", None),
    ({**DUE, "maximum": "2026-02-28"}, {3: "2026-03-01"}, "fail", "OUT_OF_RANGE"),
    (AFTER, {3: "2026-01-15"}, "pass", None),
    (AFTER, {3: "2026-01-14"}, "fail", "COMPARISON_FAILED"),
    (AFTER, {}, "skipped", None),
    (NET, {8: "EUR80.00", 2: "EUR100.00"}, "pass", None),
    (NET, {8: "EUR9.00", 2: "EUR10.00"}, "pass", None),
    (NET, {8: "EUR80.00", 2: "USD100.00"}, "fail", "CURRENCY_MISMATCH"),
    (NET, {8: "EUR80.00"}, "skipped", None),
    (WHEN_PAID, {6: False}, "fail", "REQUIRED_WHEN"),
    (WHEN_PAID, {6: False, 3: "2026-01-01"}, "pass", None),
    (WHEN_PAID, {6: True}, "skipped", None),
    (WHEN_PAID, {6: None}, "skipped", None),
    (WHEN_PAID, {}, "skipped", None),
    (WHEN_AMOUNT, {2: "EUR0.00"}, "fail", "REQUIRED_WHEN"),
    (WHEN_AMOUNT, {2: None}, "skipped", None),
    ({"kind": "unique", "field": custom(1), "field_type": "text"}, {1: "A"}, "skipped",
     "NEEDS_FULL_SCAN"),
])
def test_rule_matrix(
    raw: dict[str, Any], values: dict[int, Any], status: str, code: str | None
) -> None:
    parsed = rule(raw)
    validate_rules([parsed], CATALOG)
    schema = SchemaDefinition(name="Test", applies_when=DatasetQuery(), rules=[parsed])
    result = evaluate_document(
        schema, Document.model_validate(document(1, values)), DEFINITIONS
    )
    assert (result.rules[0].status, result.rules[0].code) == (status, code)
    assert result.status == ("fail" if status == "fail" else "pass")


@pytest.mark.parametrize("raw", [
    {**PATTERN, "pattern": "("},
    {**PATTERN, "pattern": r"(a)\1"},
    {**PATTERN, "field": custom(4), "field_type": "integer"},
    AMOUNT,
    {**AMOUNT, "minimum": 1.5},
    {**AMOUNT, "minimum": "2", "maximum": "1"},
    {**QUANTITY, "minimum": True},
    {**DUE, "minimum": "2026-02-30"},
    {**AFTER, "other_field": custom(3)},
    {**AFTER, "other_field": custom(4), "other_type": "integer"},
    {**AFTER, "other_type": "datetime"},
    {"kind": "compare", "field": custom(1), "field_type": "text", "operator": "less_than",
     "other_field": custom(7), "other_type": "text"},
    {**WHEN_PAID, "field": custom(6), "field_type": "boolean"},
    {**WHEN_PAID, "condition": {**WHEN_PAID["condition"], "value": "false"}},  # type: ignore[dict-item]
    {**WHEN_AMOUNT, "condition": {**WHEN_AMOUNT["condition"], "value": "1"}},  # type: ignore[dict-item]
    {"kind": "unique", "field": core("tags"), "field_type": "tag_set"},
    {"kind": "unique", "field": custom(1), "field_type": "text",
     "with_fields": [{"field": custom(1), "field_type": "text"}]},
    {**PATTERN, "field": custom(99)},
])
def test_invalid_rules_are_refused(raw: dict[str, Any]) -> None:
    with pytest.raises(PaperWrenchError):
        validate_rules([rule(raw)], CATALOG)


def test_only_new_rules_change_the_stored_version() -> None:
    old = rule({"kind": "required", "field": custom(1), "field_type": "text"})
    assert StoredRules.of([old]).version == 1
    stored = StoredRules.of([old, rule(PATTERN)])
    assert stored.version == 2
    assert StoredRules.model_validate_json(stored.model_dump_json()) == stored
    with pytest.raises(ValidationError):
        StoredRules.model_validate({"version": 1, "items": [PATTERN]})
