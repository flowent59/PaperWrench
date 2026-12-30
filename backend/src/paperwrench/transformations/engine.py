"""Deterministic per-document proposals. No I/O, clock, client or registry."""

from __future__ import annotations

import re
from collections.abc import Mapping
from datetime import date
from typing import Any

from paperwrench.extraction import check_pattern
from paperwrench.extraction import extract
from paperwrench.extraction.model import ExtractionStatus
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import FieldRef
from paperwrench.paperless.errors import PaperlessValidationError
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import CustomFieldValue
from paperwrench.paperless.models import CustomFieldValueKind as Kind
from paperwrench.paperless.models import Document
from paperwrench.paperless.models import TypedCustomFieldValue
from paperwrench.paperless.mutations import core_payload
from paperwrench.paperless.value_validation import EDITABLE_CUSTOM_TYPES
from paperwrench.paperless.value_validation import validate_custom_present
from paperwrench.transformations.model import REFERENCE_FIELDS
from paperwrench.transformations.model import ClearOperation
from paperwrench.transformations.model import CopyOperation
from paperwrench.transformations.model import CoreValue
from paperwrench.transformations.model import DateFormat
from paperwrench.transformations.model import EvaluationResult
from paperwrench.transformations.model import ExtractOperation
from paperwrench.transformations.model import FieldValue
from paperwrench.transformations.model import FillOperation
from paperwrench.transformations.model import MissingState
from paperwrench.transformations.model import NormalizeOperation
from paperwrench.transformations.model import Operation
from paperwrench.transformations.model import ProposedChange
from paperwrench.transformations.model import ReplaceOperation
from paperwrench.transformations.model import ResultStatus
from paperwrench.transformations.model import SetOperation
from paperwrench.transformations.model import SourceOptions
from paperwrench.transformations.model import TagOperation
from paperwrench.transformations.model import TemplateOperation
from paperwrench.transformations.model import Transformation
from paperwrench.transformations.model import TransformationIssue

_TOKEN = re.compile(r"\{([^{}]+)\}")
_TEXT_CUSTOM_TYPES = frozenset({"string", "longtext"})
_CORE_WRITABLE = frozenset(
    {
        "title",
        "correspondent",
        "document_type",
        "storage_path",
        "tags",
        "created",
        "archive_serial_number",
    }
)
_CORE_DATES = frozenset({"created", "added", "modified"})
_CORE_TEMPLATE = _CORE_DATES | REFERENCE_FIELDS | {"title", "archive_serial_number"}

#: Names by ID, for each reference field a template quotes.
ReferenceNames = Mapping[str, Mapping[int, str]]
_NO_NAMES: ReferenceNames = {}
_NO_OPTIONS = SourceOptions()


# Paperless stores short text fields in 128 characters and refuses longer values.
_MAX_SHORT_TEXT = 128


class _EvaluationError(Exception):
    def __init__(self, code: str, message: str, field_key: str | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.field_key = field_key


class _Skipped(Exception):
    """An extraction that leaves its field alone, with the reason to show."""

    def __init__(self, code: str, message: str, field_key: str) -> None:
        super().__init__(message)
        self.code = code
        self.field_key = field_key


def _definition(field: FieldRef, definitions: dict[int, CustomField]) -> CustomField | None:
    if isinstance(field, CustomFieldRef):
        definition = definitions.get(field.field_id)
        if definition is None:
            raise _EvaluationError(
                "UNKNOWN_FIELD", "Custom-field definition is unavailable", field.key
            )
        if definition.data_type not in EDITABLE_CUSTOM_TYPES:
            raise _EvaluationError(
                "UNSUPPORTED_FIELD_TYPE", "Custom-field type is unsupported", field.key
            )
        return definition
    return None


def _read(field: FieldRef, document: Document, definition: CustomField | None) -> FieldValue:
    if isinstance(field, CoreFieldRef):
        raw = getattr(document, field.name.value)
        return CoreValue(kind=Kind.NULL if raw is None else Kind.PRESENT, raw=raw)
    entries = [entry for entry in document.custom_fields if entry.field == field.field_id]
    if len(entries) > 1:
        raise _EvaluationError(
            "DUPLICATE_FIELD", "Document has duplicate custom-field instances", field.key
        )
    entry = entries[0] if entries else None
    if definition is None:
        if entry is None:
            return CoreValue(kind=Kind.ABSENT)
        return CoreValue(
            kind=Kind.NULL if entry.value is None else Kind.PRESENT, raw=entry.value
        )
    return definition.typed_value(entry)


def _state(
    field: FieldRef, definition: CustomField | None, kind: Kind, raw: Any = None
) -> FieldValue:
    if isinstance(field, CoreFieldRef):
        return CoreValue(kind=kind, raw=raw)
    assert definition is not None
    entry = None if kind is Kind.ABSENT else CustomFieldValue(field=field.field_id, value=raw)
    return definition.typed_value(entry)


def _validate_present(field: FieldRef, value: Any, definition: CustomField | None) -> None:
    if value is None:
        raise _EvaluationError("INVALID_VALUE", "SET requires a non-null value", field.key)
    if isinstance(field, CoreFieldRef):
        if field.name.value not in _CORE_WRITABLE:
            raise _EvaluationError(
                "UNSUPPORTED_FIELD", "Core field cannot be transformed", field.key
            )
        try:
            core_payload({field.name.value: value})
        except PaperlessValidationError as exc:
            raise _EvaluationError("INVALID_VALUE", str(exc), field.key) from exc
    else:
        assert definition is not None
        try:
            validate_custom_present(value, definition)
        except PaperlessValidationError as exc:
            raise _EvaluationError("INVALID_VALUE", str(exc), field.key) from exc


def _unresolved(message: str, field: FieldRef) -> _EvaluationError:
    return _EvaluationError("TEMPLATE_UNRESOLVED", message, field.key)


def _is_date(field: FieldRef, definition: CustomField | None) -> bool:
    if definition is not None:
        return definition.data_type == "date"
    return isinstance(field, CoreFieldRef) and field.name.value in _CORE_DATES


def _format_date(raw: Any, wanted: DateFormat | None, field: FieldRef) -> str:
    if not isinstance(raw, str):
        raise _unresolved("Date value is invalid", field)
    core = isinstance(field, CoreFieldRef)
    if core and wanted is None:
        return raw
    # Core dates may carry a time, in the time zone Paperless writes them in.
    day = raw[:10] if core else raw
    try:
        parsed = date.fromisoformat(day)
        if parsed.isoformat() != day:
            raise ValueError
    except ValueError as exc:
        raise _unresolved("Date value is invalid", field) from exc
    text: str = wanted or "YYYY-MM-DD"
    for token, part in (
        ("YYYY", f"{parsed.year:04d}"), ("MM", f"{parsed.month:02d}"), ("DD", f"{parsed.day:02d}"),
    ):
        text = text.replace(token, part)
    return text


def _render_value(
    field: FieldRef, document: Document, definitions: dict[int, CustomField],
    names: ReferenceNames, options: SourceOptions,
) -> str:
    definition = _definition(field, definitions)
    if isinstance(field, CoreFieldRef) and field.name.value not in _CORE_TEMPLATE:
        raise _EvaluationError(
            "UNSUPPORTED_FIELD", "Core field is not a template source", field.key
        )
    value = _read(field, document, definition)
    if value.kind is not Kind.PRESENT or value.raw == "":
        # Only a missing value is replaced. One that cannot be read stays an error.
        if options.fallback is not None:
            return options.fallback
        raise _unresolved("Template source is absent, null or empty", field)
    if _is_date(field, definition):
        return _format_date(value.raw, options.date_format, field)
    if isinstance(field, CoreFieldRef) and field.name.value in REFERENCE_FIELDS:
        name = names.get(field.name.value, {}).get(value.raw)
        if not name:
            raise _unresolved("The name is not visible to this credential", field)
        return name
    if definition is not None:
        assert isinstance(value, TypedCustomFieldValue)
        if definition.data_type == "select":
            if value.select_option_id is None:
                raise _unresolved("Select option ID is invalid", field)
            if value.select_label is None:
                raise _unresolved("Select option no longer exists", field)
            return value.select_label
        if definition.data_type == "monetary":
            if value.monetary is None:
                raise _unresolved("Monetary value is invalid", field)
            return str(value.monetary)
    if isinstance(value.raw, bool):
        return "true" if value.raw else "false"
    if not isinstance(value.raw, (str, int)):
        raise _unresolved("Template source has no stable text form", field)
    return str(value.raw)


def _template(
    operation: TemplateOperation, document: Document, definitions: dict[int, CustomField],
    names: ReferenceNames,
) -> str:
    used = _validate_template_shape(operation)
    rendered = {
        name: _render_value(
            operation.bindings[name], document, definitions, names,
            operation.options.get(name, _NO_OPTIONS),
        )
        for name in sorted(used)
    }
    return _TOKEN.sub(lambda match: rendered[match.group(1)], operation.template)


def _validate_text_target(field: FieldRef, definition: CustomField | None) -> None:
    if (isinstance(field, CoreFieldRef) and field.name.value == "title") or (
        definition is not None and definition.data_type in _TEXT_CUSTOM_TYPES
    ):
        return
    raise _EvaluationError("INVALID_OPERATION", "Operation requires a text target", field.key)


def _validate_template_shape(operation: TemplateOperation) -> set[str]:
    tokens = _TOKEN.findall(operation.template)
    if "{" in _TOKEN.sub("", operation.template) or "}" in _TOKEN.sub("", operation.template):
        raise _EvaluationError("INVALID_TEMPLATE", "Unbalanced or nested template braces")
    used = set(tokens)
    if used != set(operation.bindings):
        raise _EvaluationError("INVALID_TEMPLATE", "Bindings must match placeholders exactly")
    if not used.issuperset(operation.options):
        raise _EvaluationError("INVALID_TEMPLATE", "Options must name a placeholder")
    return used


def _copy_type(field: FieldRef, definition: CustomField | None) -> str:
    if definition is not None:
        return "text" if definition.data_type in _TEXT_CUSTOM_TYPES else str(definition.data_type)
    assert isinstance(field, CoreFieldRef)
    return {
        "title": "text", "created": "date", "archive_serial_number": "integer",
    }.get(field.name.value, field.key)


def _missing_states(field: FieldRef, definition: CustomField | None) -> set[MissingState]:
    if definition is not None:
        return {"absent", "null", "empty_text"} if definition.data_type in _TEXT_CUSTOM_TYPES else {
            "absent", "null",
        }
    assert isinstance(field, CoreFieldRef)
    if field.name.value == "tags":
        return {"no_tags"}
    if field.name.value in {
        "correspondent", "document_type", "storage_path", "archive_serial_number",
    }:
        return {"null"}
    return set()


def _is_unfilled(before: FieldValue, when: list[MissingState]) -> bool:
    if before.kind is Kind.ABSENT:
        return "absent" in when
    if before.kind is Kind.NULL:
        return "null" in when
    return (before.raw == "" and "empty_text" in when) or (before.raw == [] and "no_tags" in when)


def _validate_static(
    operation: Operation, definitions: dict[int, CustomField]
) -> None:
    field = operation.field
    definition = _definition(field, definitions)
    if isinstance(operation, SetOperation):
        _validate_present(field, operation.value, definition)
    elif isinstance(operation, ClearOperation):
        if isinstance(field, CustomFieldRef):
            if operation.state is None:
                raise _EvaluationError(
                    "INVALID_CLEAR", "Custom clear requires absent or null", field.key
                )
        elif operation.state is not None or field.name.value not in {
            "correspondent", "document_type", "storage_path", "archive_serial_number", "tags"
        }:
            raise _EvaluationError(
                "INVALID_CLEAR", "Core field cannot be cleared this way", field.key
            )
    elif isinstance(operation, ReplaceOperation | NormalizeOperation):
        _validate_text_target(field, definition)
    elif isinstance(operation, TagOperation):
        if not isinstance(field, CoreFieldRef) or field.name.value != "tags":
            raise _EvaluationError(
                "INVALID_OPERATION", "Tag changes require the tags field", field.key,
            )
    elif isinstance(operation, FillOperation):
        _validate_present(field, operation.value, definition)
        if not set(operation.when).issubset(_missing_states(field, definition)):
            raise _EvaluationError(
                "INVALID_OPERATION", "Missing states do not apply to this field", field.key,
            )
    elif isinstance(operation, ExtractOperation):
        if problem := check_pattern(operation.pattern):
            raise _EvaluationError("INVALID_PATTERN", problem, field.key)
        if _copy_type(field, definition) != operation.pattern.conversion.kind:
            raise _EvaluationError(
                "INVALID_OPERATION", "The conversion does not match the field type", field.key
            )
    elif isinstance(operation, CopyOperation):
        source = operation.source_field
        source_type = _copy_type(source, _definition(source, definitions))
        if source.key == field.key or source_type != _copy_type(field, definition):
            raise _EvaluationError(
                "INVALID_OPERATION", "Choose a compatible source field", field.key,
            )
        if not set(operation.when).issubset(_missing_states(field, definition)):
            raise _EvaluationError(
                "INVALID_OPERATION", "Missing states do not apply to this field", field.key,
            )
    else:
        _validate_text_target(field, definition)
        for name in sorted(_validate_template_shape(operation)):
            source = operation.bindings[name]
            source_definition = _definition(source, definitions)
            if isinstance(source, CoreFieldRef) and source.name.value not in _CORE_TEMPLATE:
                raise _EvaluationError(
                    "UNSUPPORTED_FIELD", "Core field is not a template source", source.key
                )
            options = operation.options.get(name, _NO_OPTIONS)
            if options.date_format is not None and not _is_date(source, source_definition):
                raise _EvaluationError(
                    "INVALID_TEMPLATE", "A date format needs a date source", source.key
                )


def validate(
    transformation: Transformation, definitions: dict[int, CustomField]
) -> list[TransformationIssue]:
    """Validate metadata-dependent operation rules without a document or I/O."""
    issues: list[TransformationIssue] = []
    for operation in transformation.operations:
        try:
            _validate_static(operation, definitions)
        except _EvaluationError as exc:
            issues.append(TransformationIssue(
                code=exc.code, message=str(exc), field_key=exc.field_key or operation.field.key
            ))
    return issues


def _extract(
    operation: ExtractOperation,
    before: FieldValue,
    definition: CustomField | None,
    document: Document,
) -> FieldValue:
    """The extracted value, or :class:`_Skipped` when nothing should be written."""
    field = operation.field
    if not operation.overwrite and not _is_unfilled(
        before, list(_missing_states(field, definition))
    ):
        raise _Skipped("EXTRACTION_ALREADY_FILLED", "The field already has a value", field.key)
    text = document.title if operation.source == "title" else document.content
    if not text or not text.strip():
        raise _Skipped("EXTRACTION_NO_TEXT", "The document has no text to read", field.key)
    outcome = extract(text, operation.pattern)
    if outcome.status is ExtractionStatus.NONE:
        raise _Skipped("EXTRACTION_NO_MATCH", "The pattern was not found", field.key)
    if outcome.status is ExtractionStatus.MULTIPLE:
        raise _Skipped("EXTRACTION_AMBIGUOUS", "Several values were found", field.key)
    if outcome.status is ExtractionStatus.ERROR:
        raise _Skipped(f"EXTRACTION_{outcome.error}", "The text found is not usable", field.key)
    value = outcome.value
    too_long = (
        definition is not None
        and definition.data_type == "string"
        and len(str(value)) > _MAX_SHORT_TEXT
    )
    try:
        _validate_present(field, value, definition)
    except _EvaluationError as exc:
        raise _Skipped("EXTRACTION_INVALID_VALUE", str(exc), field.key) from exc
    if too_long:
        raise _Skipped("EXTRACTION_INVALID_VALUE", "The value is too long", field.key)
    return _state(field, definition, Kind.PRESENT, value)


def _intended(
    operation: Operation,
    before: FieldValue,
    definition: CustomField | None,
    document: Document,
    definitions: dict[int, CustomField],
    names: ReferenceNames,
) -> FieldValue:
    field = operation.field
    if isinstance(operation, SetOperation):
        _validate_present(field, operation.value, definition)
        return _state(field, definition, Kind.PRESENT, operation.value)
    if isinstance(operation, ClearOperation):
        if isinstance(field, CustomFieldRef):
            if operation.state is None:
                raise _EvaluationError(
                    "INVALID_CLEAR", "Custom clear requires absent or null", field.key
                )
            return _state(field, definition, Kind(operation.state))
        if operation.state is not None:
            raise _EvaluationError("INVALID_CLEAR", "Core clear does not take a state", field.key)
        if field.name.value in {
            "correspondent",
            "document_type",
            "storage_path",
            "archive_serial_number",
        }:
            return _state(field, definition, Kind.NULL)
        if field.name.value == "tags":
            return _state(field, definition, Kind.PRESENT, [])
        raise _EvaluationError("INVALID_CLEAR", "Core field cannot be cleared", field.key)
    if isinstance(operation, FillOperation):
        _validate_static(operation, definitions)
        if not _is_unfilled(before, operation.when):
            return before
        return _state(field, definition, Kind.PRESENT, operation.value)
    if isinstance(operation, ExtractOperation):
        _validate_static(operation, definitions)
        return _extract(operation, before, definition, document)
    if isinstance(operation, TagOperation):
        _validate_static(operation, definitions)
        current = list(dict.fromkeys(document.tags))
        remove = set(operation.remove)
        tags = list(dict.fromkeys([tag for tag in current if tag not in remove] + operation.add))
        return _state(field, definition, Kind.PRESENT, tags)
    if isinstance(operation, CopyOperation):
        _validate_static(operation, definitions)
        if operation.when and not _is_unfilled(before, operation.when):
            return before
        source = operation.source_field
        source_value = _read(source, document, _definition(source, definitions))
        if source_value.kind is not Kind.PRESENT:
            raise _EvaluationError("INVALID_VALUE", "Source field has no value to copy", source.key)
        _validate_present(field, source_value.raw, definition)
        return _state(field, definition, Kind.PRESENT, source_value.raw)
    if isinstance(operation, NormalizeOperation):
        _validate_text_target(field, definition)
        if before.kind is not Kind.PRESENT:
            return before
        if not isinstance(before.raw, str):
            raise _EvaluationError("INVALID_VALUE", "Expected text to normalize", field.key)
        normalize = {
            "trim": str.strip, "spaces": lambda text: " ".join(text.split()),
            "lower": str.lower, "upper": str.upper, "casefold": str.casefold,
        }[operation.mode]
        value = normalize(before.raw)
        _validate_present(field, value, definition)
        return _state(field, definition, Kind.PRESENT, value)
    if isinstance(operation, ReplaceOperation):
        _validate_text_target(field, definition)
        if before.kind is not Kind.PRESENT or not isinstance(before.raw, str):
            raise _EvaluationError(
                "INVALID_OPERATION", "Replace requires a present text value", field.key
            )
        value = before.raw.replace(operation.find, operation.replacement)
        _validate_present(field, value, definition)
        return _state(field, definition, Kind.PRESENT, value)
    _validate_text_target(field, definition)
    value = _template(operation, document, definitions, names)
    _validate_present(field, value, definition)
    return _state(field, definition, Kind.PRESENT, value)


def evaluate(
    document: Document, transformation: Transformation, definitions: dict[int, CustomField],
    names: ReferenceNames = _NO_NAMES,
) -> EvaluationResult:
    """Evaluate every operation against the same unmodified document snapshot.

    ``names`` holds what templates quote (see ``reference_names``). A name left
    out is an error on the documents that need it, never an ID or a blank.
    """
    changes: list[ProposedChange] = []
    for operation in transformation.operations:
        before: FieldValue = CoreValue(kind=Kind.ABSENT)
        try:
            definition = (
                definitions.get(operation.field.field_id)
                if isinstance(operation.field, CustomFieldRef)
                else None
            )
            before = _read(operation.field, document, definition)
            _definition(operation.field, definitions)
            intended = _intended(operation, before, definition, document, definitions, names)
            status = ResultStatus.UNCHANGED if before == intended else ResultStatus.CHANGE
            changes.append(
                ProposedChange(
                    field=operation.field,
                    operation=operation.operation,
                    status=status,
                    before=before,
                    intended=intended,
                )
            )
        except _Skipped as skipped:
            changes.append(
                ProposedChange(
                    field=operation.field,
                    operation=operation.operation,
                    status=ResultStatus.UNCHANGED,
                    before=before,
                    intended=before,
                    issue=TransformationIssue(
                        code=skipped.code, message=str(skipped), field_key=skipped.field_key
                    ),
                )
            )
        except _EvaluationError as exc:
            changes.append(
                ProposedChange(
                    field=operation.field,
                    operation=operation.operation,
                    status=ResultStatus.ERROR,
                    before=before,
                    issue=TransformationIssue(
                        code=exc.code,
                        message=str(exc),
                        field_key=exc.field_key,
                    ),
                )
            )
    return EvaluationResult(document_id=document.id, changes=changes)
