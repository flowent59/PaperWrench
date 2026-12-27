"""Versioned, typed schema rules and the result contract shared with M11."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated
from typing import Any
from typing import Literal
from typing import Union

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import model_validator

from paperwrench.filters.catalog import FieldType
from paperwrench.filters.model import DatasetQuery
from paperwrench.filters.model import FieldRef
from paperwrench.paperless.models import CustomFieldValueKind


class RequiredRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["required"] = "required"
    field: FieldRef
    field_type: FieldType


class EqualsRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["equals"] = "equals"
    field: FieldRef
    field_type: FieldType
    value: Any


class PatternRule(BaseModel):
    """The whole text must match an RE2 pattern."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["pattern"] = "pattern"
    field: FieldRef
    field_type: FieldType
    pattern: str = Field(min_length=1, max_length=500)
    ignore_case: bool = False


class RangeRule(BaseModel):
    """Inclusive bounds. Monetary bounds are decimal strings, without a currency."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["range"] = "range"
    field: FieldRef
    field_type: FieldType
    minimum: Any = None
    maximum: Any = None


class CompareOperator(StrEnum):
    EQUALS = "equals"
    NOT_EQUALS = "not_equals"
    LESS_THAN = "less_than"
    LESS_OR_EQUAL = "less_or_equal"
    GREATER_THAN = "greater_than"
    GREATER_OR_EQUAL = "greater_or_equal"


class CompareRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["compare"] = "compare"
    field: FieldRef
    field_type: FieldType
    operator: CompareOperator
    other_field: FieldRef
    other_type: FieldType


class RuleCondition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field: FieldRef
    field_type: FieldType
    operator: Literal["present", "equals"]
    value: Any = None


class RequiredWhenRule(BaseModel):
    """``field`` is required on documents that meet ``condition``."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["required_when"] = "required_when"
    field: FieldRef
    field_type: FieldType
    condition: RuleCondition


class KeyField(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field: FieldRef
    field_type: FieldType


class UniqueRule(BaseModel):
    """No two documents of the scope share all these values. Needs a full scan."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["unique"] = "unique"
    field: FieldRef
    field_type: FieldType
    with_fields: list[KeyField] = Field(default_factory=list, max_length=4)


SchemaRule = Annotated[
    Union[  # noqa: UP007 - pydantic discriminated union
        RequiredRule, EqualsRule, PatternRule, RangeRule, CompareRule, RequiredWhenRule, UniqueRule,
    ],
    Field(discriminator="kind"),
]

#: Rule kinds a version 1 contract may hold.
V1_KINDS = frozenset({"required", "equals"})


class SchemaDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=255)
    description: str | None = None
    applies_when: DatasetQuery
    rules: list[SchemaRule] = Field(min_length=1, max_length=100)


class StoredScope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    query: DatasetQuery


class StoredRules(BaseModel):
    """Version 2 adds rule kinds. A schema without them stays readable as version 1."""

    model_config = ConfigDict(extra="forbid")

    version: Literal[1, 2] = 1
    items: list[SchemaRule] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def known_to_version(self) -> StoredRules:
        if self.version == 1 and any(rule.kind not in V1_KINDS for rule in self.items):
            raise ValueError("Version 1 only holds required and equals rules.")
        return self

    @classmethod
    def of(cls, rules: list[SchemaRule]) -> StoredRules:
        version: Literal[1, 2] = 1 if all(rule.kind in V1_KINDS for rule in rules) else 2
        return cls(version=version, items=rules)


class SchemaView(SchemaDefinition):
    id: int
    created_at: str
    updated_at: str


class RuleStatus(StrEnum):
    PASS = "pass"  # noqa: S105 - conformance status, not a credential
    FAIL = "fail"
    #: The rule does not apply to this document, or needs a full scan.
    SKIPPED = "skipped"


class RuleResult(BaseModel):
    """Stable per-rule result for document-level consumers, including M11."""

    rule_index: int
    field: FieldRef
    kind: Literal[
        "required", "equals", "pattern", "range", "compare", "required_when", "unique"
    ]
    status: RuleStatus
    value_kind: CustomFieldValueKind
    actual: Any = None
    expected: Any = None
    code: str | None = None


class DocumentSchemaResult(BaseModel):
    document_id: int
    title: str
    status: RuleStatus
    rules: list[RuleResult]


class SchemaEvaluationPage(BaseModel):
    schema_id: int
    items: list[DocumentSchemaResult]
    page: int
    page_size: int
    total: int
    page_count: int
