"""Schema validation and pure read-only rule evaluation."""

from __future__ import annotations

from contextlib import suppress
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from decimal import InvalidOperation
from functools import lru_cache
from operator import eq
from operator import ge
from operator import gt
from operator import le
from operator import lt
from operator import ne
from typing import Any

import re2

from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.filters.catalog import FieldCatalog
from paperwrench.filters.catalog import FieldType
from paperwrench.filters.catalog import ResolvedField
from paperwrench.filters.catalog import UnknownFieldError
from paperwrench.filters.model import CoreField
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import FieldRef
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import CustomFieldValueKind as Kind
from paperwrench.paperless.models import Document
from paperwrench.schemas.model import CompareOperator
from paperwrench.schemas.model import CompareRule
from paperwrench.schemas.model import DocumentSchemaResult
from paperwrench.schemas.model import EqualsRule
from paperwrench.schemas.model import PatternRule
from paperwrench.schemas.model import RangeRule
from paperwrench.schemas.model import RequiredRule
from paperwrench.schemas.model import RequiredWhenRule
from paperwrench.schemas.model import RuleResult
from paperwrench.schemas.model import RuleStatus
from paperwrench.schemas.model import SchemaDefinition
from paperwrench.schemas.model import SchemaRule
from paperwrench.schemas.model import UniqueRule


def _invalid(message: str, *, field: str | None = None) -> PaperWrenchError:
    return PaperWrenchError(
        message,
        status_code=422,
        code=ErrorCode.VALIDATION_ERROR,
        details={"field": field} if field else None,
    )


TEXT_TYPES = frozenset({FieldType.TEXT, FieldType.LONG_TEXT, FieldType.URL})
DATE_TYPES = frozenset({FieldType.DATE, FieldType.DATETIME})
ORDERED_TYPES = DATE_TYPES | {FieldType.MONETARY, FieldType.INTEGER, FieldType.FLOAT}
UNSUPPORTED_SCALARS = frozenset({FieldType.TAG_SET, FieldType.DOCUMENT_LINK})


def _literal(value: Any, resolved: ResolvedField, field: FieldRef) -> Any:
    """Validate a rule literal without coercion; money stays Decimal."""
    kind = resolved.field_type
    if kind in TEXT_TYPES:
        if isinstance(value, str):
            return value
    elif kind is FieldType.MONETARY:
        if isinstance(value, str):
            try:
                amount = Decimal(value)
                if amount.is_finite():
                    return amount
            except InvalidOperation:
                pass
    elif kind is FieldType.BOOLEAN:
        if type(value) is bool:
            return value
    elif kind in {FieldType.INTEGER, FieldType.REFERENCE}:
        if type(value) is int:
            return value
    elif kind is FieldType.FLOAT:
        if type(value) in {int, float}:
            return float(value)
    elif kind in DATE_TYPES:
        if isinstance(value, str):
            try:
                return date.fromisoformat(value)
            except ValueError:
                pass
    elif (
        kind is FieldType.SELECT
        and isinstance(value, str)
        and value in resolved.select_option_ids
    ):
        return value
    raise _invalid(f"Invalid value for {field.key} ({kind.value}).", field=field.key)


def _family(kind: FieldType) -> str:
    if kind in DATE_TYPES:
        return "date"
    if kind in TEXT_TYPES:
        return "text"
    return "number" if kind in {FieldType.INTEGER, FieldType.FLOAT} else kind.value


def resolve(field: FieldRef, field_type: FieldType, catalog: FieldCatalog) -> ResolvedField:
    try:
        resolved = catalog.resolve(field)
    except UnknownFieldError as exc:
        raise _invalid(f"Field {field.key} no longer exists.", field=field.key) from exc
    if resolved.field_type is not field_type:
        raise _invalid(
            f"Field {field.key} changed type from {field_type.value} "
            f"to {resolved.field_type.value}.",
            field=field.key,
        )
    return resolved


def resolve_date(field: FieldRef, catalog: FieldCatalog) -> FieldType:
    """A core or custom date field, whichever of the two date types it has."""
    timestamps = {CoreField.ADDED, CoreField.MODIFIED}
    is_timestamp = isinstance(field, CoreFieldRef) and field.name in timestamps
    field_type = FieldType.DATETIME if is_timestamp else FieldType.DATE
    resolve(field, field_type, catalog)
    return field_type


def _validate_rule(rule: SchemaRule, catalog: FieldCatalog) -> None:
    resolved = resolve(rule.field, rule.field_type, catalog)
    key = rule.field.key
    if isinstance(rule, EqualsRule):
        if rule.field_type in UNSUPPORTED_SCALARS:
            raise _invalid(f"Equals is unsupported for {key}.", field=key)
        _literal(rule.value, resolved, rule.field)
    elif isinstance(rule, PatternRule):
        if rule.field_type not in TEXT_TYPES:
            raise _invalid(f"A format needs a text field, not {key}.", field=key)
        try:
            _pattern(rule)
        except re2.error as exc:
            raise _invalid(f"The format of {key} is not a valid pattern.", field=key) from exc
    elif isinstance(rule, RangeRule):
        if rule.field_type not in ORDERED_TYPES:
            raise _invalid(f"Bounds are unsupported for {key}.", field=key)
        bounds = [
            _literal(bound, resolved, rule.field)
            for bound in (rule.minimum, rule.maximum)
            if bound is not None
        ]
        if not bounds or (len(bounds) == 2 and bounds[0] > bounds[1]):
            raise _invalid(f"Set a minimum or maximum, in order, for {key}.", field=key)
    elif isinstance(rule, CompareRule):
        resolve(rule.other_field, rule.other_type, catalog)
        equality = rule.operator in {CompareOperator.EQUALS, CompareOperator.NOT_EQUALS}
        if (
            rule.other_field.key == key
            or _family(rule.field_type) != _family(rule.other_type)
            or rule.field_type in UNSUPPORTED_SCALARS
            or (rule.field_type is FieldType.REFERENCE)
            or (rule.field_type is FieldType.SELECT)
            or not (equality or rule.field_type in ORDERED_TYPES)
        ):
            raise _invalid(f"{key} cannot be compared with {rule.other_field.key}.", field=key)
    elif isinstance(rule, RequiredWhenRule):
        condition = rule.condition
        tested = resolve(condition.field, condition.field_type, catalog)
        if condition.field.key == key:
            raise _invalid(f"{key} cannot be its own condition.", field=key)
        if condition.operator == "equals":
            if condition.field_type in UNSUPPORTED_SCALARS:
                raise _invalid(
                    f"Equals is unsupported for {condition.field.key}.", field=condition.field.key
                )
            _literal(condition.value, tested, condition.field)
        elif condition.value is not None:
            raise _invalid("A presence condition takes no value.", field=condition.field.key)
    elif isinstance(rule, UniqueRule):
        keys = [key]
        for item in rule.with_fields:
            resolve(item.field, item.field_type, catalog)
            keys.append(item.field.key)
        types = {rule.field_type, *(item.field_type for item in rule.with_fields)}
        if len(set(keys)) != len(keys) or types & UNSUPPORTED_SCALARS:
            raise _invalid("Uniqueness needs different, single-value fields.", field=key)


def validate_rules(rules: list[SchemaRule], catalog: FieldCatalog) -> None:
    for rule in rules:
        _validate_rule(rule, catalog)


def validate_definition(schema: SchemaDefinition, catalog: FieldCatalog) -> None:
    if not schema.name.strip():
        raise _invalid("Schema name cannot be blank.")
    validate_rules(schema.rules, catalog)


@lru_cache(maxsize=256)
def _compiled(pattern: str, ignore_case: bool) -> Any:
    options = re2.Options()
    options.log_errors = False
    options.case_sensitive = not ignore_case
    return re2.compile(pattern, options)


def _pattern(rule: PatternRule) -> Any:
    return _compiled(rule.pattern, rule.ignore_case)


def matches_format(rule: PatternRule, value: Any) -> bool:
    return isinstance(value, str) and _pattern(rule).fullmatch(value) is not None


@dataclass(frozen=True)
class Cell:
    """One observed value. ``actual`` is what is shown, ``value`` what is compared."""

    kind: Kind
    actual: Any = None
    #: Typed for comparison, or ``None`` when Paperless holds a malformed value.
    value: Any = None
    currency: str | None = None

    @property
    def filled(self) -> bool:
        return self.kind is Kind.PRESENT and self.actual != "" and self.actual != []


def read_cell(
    field: FieldRef,
    field_type: FieldType,
    document: Document,
    definitions: dict[int, CustomField],
) -> Cell:
    currency: str | None = None
    if isinstance(field, CoreFieldRef):
        actual = getattr(document, field.name.value)
        kind = Kind.NULL if actual is None else Kind.PRESENT
    else:
        entries = [entry for entry in document.custom_fields if entry.field == field.field_id]
        if len(entries) > 1:
            raise _invalid(f"Duplicate values for {field.key}.", field=field.key)
        typed = definitions[field.field_id].typed_value(entries[0] if entries else None)
        kind, actual = typed.kind, typed.raw
        if field_type is FieldType.MONETARY and typed.monetary:
            actual, currency = typed.monetary.amount, typed.monetary.currency.upper()
        elif field_type is FieldType.SELECT and typed.select_option_id:
            actual = typed.select_option_id
    if kind is not Kind.PRESENT:
        return Cell(kind)
    value: Any = actual
    if field_type in DATE_TYPES:
        value = None
        if isinstance(actual, str):
            with suppress(ValueError):
                value = date.fromisoformat(actual[:10])
    elif field_type is FieldType.MONETARY:
        value = actual if isinstance(actual, Decimal) else None
    elif field_type is FieldType.FLOAT:
        value = float(actual) if type(actual) in {int, float} else None
    elif field_type is FieldType.INTEGER:
        value = actual if type(actual) is int else None
    return Cell(kind, actual, value, currency)


def _parsed(value: Any, field_type: FieldType) -> Any:
    """A literal already accepted by ``validate_rules``, ready to compare."""
    if value is None:
        return None
    if field_type is FieldType.MONETARY:
        return Decimal(value)
    if field_type is FieldType.FLOAT:
        return float(value)
    return date.fromisoformat(value) if field_type in DATE_TYPES else value


def _same(cell: Cell, expected: Any) -> bool:
    return (
        cell.kind is Kind.PRESENT
        and type(cell.value) is type(expected)
        and bool(cell.value == expected)
    )


_COMPARISONS = {
    CompareOperator.EQUALS: eq,
    CompareOperator.NOT_EQUALS: ne,
    CompareOperator.LESS_THAN: lt,
    CompareOperator.LESS_OR_EQUAL: le,
    CompareOperator.GREATER_THAN: gt,
    CompareOperator.GREATER_OR_EQUAL: ge,
}


def unique_values(
    rule: UniqueRule, document: Document, definitions: dict[int, CustomField]
) -> list[str] | None:
    """The combination to keep unique, or ``None`` when one value is missing."""
    values: list[str] = []
    for field, field_type in [
        (rule.field, rule.field_type),
        *((item.field, item.field_type) for item in rule.with_fields),
    ]:
        cell = read_cell(field, field_type, document, definitions)
        if not cell.filled or cell.value is None:
            return None
        values.append(f"{cell.currency or ''}{cell.value}")
    return values


def _evaluate(
    rule: SchemaRule, cell: Cell, document: Document, definitions: dict[int, CustomField]
) -> tuple[RuleStatus, str | None, Any]:
    """Status, failure code and expected value of one rule."""
    fail, skipped = RuleStatus.FAIL, RuleStatus.SKIPPED
    if isinstance(rule, RequiredRule):
        return (RuleStatus.PASS, None, None) if cell.filled else (fail, "REQUIRED", None)
    if isinstance(rule, EqualsRule):
        expected = _parsed(rule.value, rule.field_type)
        if _same(cell, expected):
            return RuleStatus.PASS, None, expected
        return fail, "NOT_EQUAL", expected
    if isinstance(rule, RequiredWhenRule):
        condition = rule.condition
        tested = read_cell(condition.field, condition.field_type, document, definitions)
        applies = (
            tested.filled
            if condition.operator == "present"
            else _same(tested, _parsed(condition.value, condition.field_type))
        )
        if not applies:
            return skipped, None, None
        return (RuleStatus.PASS, None, None) if cell.filled else (fail, "REQUIRED_WHEN", None)
    if isinstance(rule, UniqueRule):
        return skipped, "NEEDS_FULL_SCAN", None
    # Formats, bounds and comparisons judge a value. Its absence is what
    # `required` reports, so a missing value never fails twice.
    if cell.kind is not Kind.PRESENT:
        return skipped, None, None
    if isinstance(rule, PatternRule):
        if matches_format(rule, cell.actual):
            return RuleStatus.PASS, None, rule.pattern
        return fail, "PATTERN_MISMATCH", rule.pattern
    if isinstance(rule, RangeRule):
        low = _parsed(rule.minimum, rule.field_type)
        high = _parsed(rule.maximum, rule.field_type)
        bounds = {"minimum": low, "maximum": high}
        if cell.value is None:
            return fail, "MALFORMED_VALUE", bounds
        if (low is not None and cell.value < low) or (high is not None and cell.value > high):
            return fail, "OUT_OF_RANGE", bounds
        return RuleStatus.PASS, None, bounds
    other = read_cell(rule.other_field, rule.other_type, document, definitions)
    if other.kind is not Kind.PRESENT:
        return skipped, None, None
    if cell.value is None or other.value is None:
        return fail, "MALFORMED_VALUE", other.actual
    if cell.currency != other.currency:
        return fail, "CURRENCY_MISMATCH", f"{other.currency}{other.actual}"
    if _COMPARISONS[rule.operator](cell.value, other.value):
        return RuleStatus.PASS, None, other.actual
    return fail, "COMPARISON_FAILED", other.actual


def evaluate_document(
    schema: SchemaDefinition, document: Document, definitions: dict[int, CustomField]
) -> DocumentSchemaResult:
    results: list[RuleResult] = []
    for index, rule in enumerate(schema.rules):
        cell = read_cell(rule.field, rule.field_type, document, definitions)
        status, code, expected = _evaluate(rule, cell, document, definitions)
        results.append(
            RuleResult(
                rule_index=index,
                field=rule.field,
                kind=rule.kind,
                status=status,
                value_kind=cell.kind,
                actual=cell.actual,
                expected=expected,
                code=code,
            )
        )
    return DocumentSchemaResult(
        document_id=document.id,
        title=document.title,
        status=(
            RuleStatus.FAIL
            if any(result.status is RuleStatus.FAIL for result in results)
            else RuleStatus.PASS
        ),
        rules=results,
    )
