"""Closed transformation language; no Paperless transport or execution state."""

from __future__ import annotations

from collections.abc import Iterable
from enum import StrEnum
from typing import Annotated
from typing import Any
from typing import Literal
from typing import Union

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import SerializerFunctionWrapHandler
from pydantic import model_serializer
from pydantic import model_validator

from paperwrench.extraction.model import ExtractionPattern
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import DatasetQuery
from paperwrench.filters.model import FieldRef
from paperwrench.paperless.models import CustomFieldValueKind
from paperwrench.paperless.models import TypedCustomFieldValue


class ExplicitTargets(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    source: Literal["ids"] = "ids"
    document_ids: list[int] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_ids(self) -> ExplicitTargets:
        if any(type(item) is not int or item <= 0 for item in self.document_ids):
            raise ValueError("Document IDs must be positive integers")
        if len(set(self.document_ids)) != len(self.document_ids):
            raise ValueError("Document IDs must be unique")
        return self


class DatasetTargets(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: Literal["dataset"] = "dataset"
    query: DatasetQuery


Targets = Annotated[Union[ExplicitTargets, DatasetTargets], Field(discriminator="source")]  # noqa: UP007


class SetOperation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["set"] = "set"
    field: FieldRef
    value: Any


class ClearOperation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["clear"] = "clear"
    field: FieldRef
    # Custom fields require an explicit state. Core fields use their one
    # supported clear value (None for optional scalars, [] for tags).
    state: Literal["absent", "null"] | None = None


class ReplaceOperation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["replace"] = "replace"
    field: FieldRef
    find: str = Field(min_length=1)
    replacement: str


DateFormat = Literal[
    "YYYY-MM-DD", "YYYY-MM", "YYYY", "YYYYMMDD",
    "DD/MM/YYYY", "MM/YYYY", "DD-MM-YYYY", "DD.MM.YYYY",
]


class SourceOptions(BaseModel):
    """How one placeholder is written."""

    model_config = ConfigDict(extra="forbid", strict=True)

    date_format: DateFormat | None = None
    #: Written when the source is absent, null or empty. An empty text drops it.
    fallback: str | None = Field(default=None, max_length=255)


class TemplateOperation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["template"] = "template"
    field: FieldRef
    template: str
    bindings: dict[str, FieldRef]
    #: By placeholder. Those left out use the ISO date and accept no missing value.
    options: dict[str, SourceOptions] = Field(default_factory=dict)

    @model_serializer(mode="wrap")
    def _omit_unused_options(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        # Approved schedules compare the exact text of an operation. One written
        # before options existed must still read the same.
        data: dict[str, Any] = handler(self)
        if not self.options:
            data.pop("options", None)
        return data


TagId = Annotated[int, Field(gt=0)]
MissingState = Literal["absent", "null", "empty_text", "no_tags"]
Normalization = Literal["trim", "spaces", "lower", "upper", "casefold"]


class TagOperation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["tags_delta"]
    field: FieldRef
    add: list[TagId] = Field(default_factory=list, max_length=1000)
    remove: list[TagId] = Field(default_factory=list, max_length=1000)

    @model_validator(mode="after")
    def validate_delta(self) -> TagOperation:
        if not (self.add or self.remove) or set(self.add) & set(self.remove):
            raise ValueError("Supply tags to add or remove, with no overlap.")
        return self


class NormalizeOperation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["normalize"]
    field: FieldRef
    mode: Normalization


class CopyOperation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["copy"]
    field: FieldRef
    source_field: FieldRef
    #: Only write over these states. Empty: always write.
    when: list[MissingState] = Field(default_factory=list, max_length=4)

    @model_serializer(mode="wrap")
    def _omit_unused_when(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        # Same reason as TemplateOperation: approved text must not change.
        data: dict[str, Any] = handler(self)
        if not self.when:
            data.pop("when", None)
        return data


class FillOperation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["fill"]
    field: FieldRef
    value: Any
    when: list[MissingState] = Field(min_length=1, max_length=4)


class TemplateOrigin(BaseModel):
    """The saved extraction template, at an exact revision, behind an operation."""

    model_config = ConfigDict(extra="forbid", strict=True)

    template_id: int = Field(gt=0)
    revision: int = Field(gt=0)
    name: str = Field(min_length=1, max_length=255)


class ExtractOperation(BaseModel):
    """Read one typed value out of the title or OCR text.

    Without exactly one usable value the document is left unchanged, with an
    issue saying why. It never fails the rest of the selection.
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    operation: Literal["extract"]
    field: FieldRef
    source: Literal["title", "content"]
    pattern: ExtractionPattern
    overwrite: bool = False
    origin: TemplateOrigin | None = None


Operation = Annotated[
    SetOperation | ClearOperation | ReplaceOperation | TemplateOperation
    | TagOperation | NormalizeOperation | CopyOperation | FillOperation | ExtractOperation,
    Field(discriminator="operation"),
]


#: Core fields that hold an ID, quoted by name.
REFERENCE_FIELDS = frozenset({"correspondent", "document_type", "storage_path"})


def quoted_references(operations: Iterable[Operation]) -> set[str]:
    """Reference fields whose names some template needs."""
    return {
        source.name.value
        for operation in operations if isinstance(operation, TemplateOperation)
        for source in operation.bindings.values()
        if isinstance(source, CoreFieldRef) and source.name.value in REFERENCE_FIELDS
    }


class Transformation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    targets: Targets
    operations: list[Operation] = Field(min_length=1, max_length=100)

    @property
    def reads_text(self) -> bool:
        """An operation needs the extracted text, which lists leave out by default."""
        return any(
            isinstance(operation, ExtractOperation) and operation.source == "content"
            for operation in self.operations
        )

    @model_validator(mode="after")
    def unique_fields(self) -> Transformation:
        keys = [operation.field.key for operation in self.operations]
        if len(set(keys)) != len(keys):
            raise ValueError("Each target field may appear only once")
        return self


class ResultStatus(StrEnum):
    CHANGE = "change"
    UNCHANGED = "unchanged"
    ERROR = "error"


class TransformationIssue(BaseModel):
    code: str
    message: str
    field_key: str | None = None


class CoreValue(BaseModel):
    """A core value; custom fields use the existing TypedCustomFieldValue."""

    kind: CustomFieldValueKind
    raw: Any = None


FieldValue = TypedCustomFieldValue | CoreValue


class ProposedChange(BaseModel):
    field: FieldRef
    operation: str
    status: ResultStatus
    before: FieldValue
    intended: FieldValue | None = None
    issue: TransformationIssue | None = None


class EvaluationResult(BaseModel):
    document_id: int
    changes: list[ProposedChange]
