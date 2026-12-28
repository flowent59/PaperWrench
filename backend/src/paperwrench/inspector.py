"""Validation of Inspector edits. Execution belongs to the Job engine."""

from __future__ import annotations

import hashlib
import json
from typing import Any
from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field

from paperwrench.filters.model import CoreField
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.paperless.client import PaperlessClient
from paperwrench.paperless.errors import PaperlessConflictError
from paperwrench.paperless.errors import PaperlessValidationError
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import MetadataKind
from paperwrench.paperless.mutations import CorePatch
from paperwrench.paperless.mutations import core_payload
from paperwrench.paperless.registry import MetadataNotFoundError
from paperwrench.paperless.registry import MetadataRegistry
from paperwrench.paperless.value_validation import EDITABLE_CUSTOM_TYPES
from paperwrench.paperless.value_validation import validate_custom_present
from paperwrench.transformations.model import ClearOperation
from paperwrench.transformations.model import ExplicitTargets
from paperwrench.transformations.model import SetOperation
from paperwrench.transformations.model import Transformation


class CustomChange(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    field_id: int = Field(gt=0)
    kind: Literal["absent", "null", "present"]
    value: Any = None


class EditRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    expected_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    catalog_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    core: CorePatch = Field(default_factory=CorePatch)
    custom_changes: list[CustomChange] = Field(default_factory=list, max_length=100)
    acknowledge_external_race: bool = False


def catalog_revision(fields: list[CustomField]) -> str:
    return hashlib.sha256(
        json.dumps(
            [field.model_dump(mode="json") for field in sorted(fields, key=lambda f: f.id)],
            sort_keys=True,
            ensure_ascii=False,
        ).encode()
    ).hexdigest()


def validate_custom_change(change: CustomChange, definition: CustomField) -> None:
    if definition.data_type not in EDITABLE_CUSTOM_TYPES:
        raise PaperlessValidationError("This custom-field type is read-only in M5.")
    value = change.value
    if change.kind != "present":
        if value is not None:
            raise PaperlessValidationError("Absent/null operations cannot carry a value.")
        return
    if "value" not in change.model_fields_set or value is None:
        raise PaperlessValidationError("A present operation requires an explicit non-null value.")
    validate_custom_present(value, definition)


def _core_operation(name: str, value: Any) -> SetOperation | ClearOperation:
    field = CoreFieldRef(name=CoreField(name))
    return ClearOperation(field=field) if value is None else SetOperation(field=field, value=value)


def _custom_operation(change: CustomChange) -> SetOperation | ClearOperation:
    field = CustomFieldRef(field_id=change.field_id)
    if change.kind == "present":
        return SetOperation(field=field, value=change.value)
    return ClearOperation(field=field, state=change.kind)


async def edit_specification(
    document_id: int,
    request: EditRequest,
    client: PaperlessClient,
    registry: MetadataRegistry,
) -> Transformation:
    """Validate an edit and express it as the operations of a one-document Job."""
    core = core_payload(request.core.model_dump(exclude_unset=True))
    if len({change.field_id for change in request.custom_changes}) != len(request.custom_changes):
        raise PaperlessValidationError("A custom field may appear only once per mutation.")
    if not core and not request.custom_changes:
        raise PaperlessValidationError("An empty mutation is not allowed.")
    if len(core) + len(request.custom_changes) > 100:
        raise PaperlessValidationError("An edit can change at most 100 fields.")
    if request.custom_changes:
        client._require_race_ack(request.acknowledge_external_race)
    await registry.refresh(MetadataKind.CUSTOM_FIELD)
    if request.custom_changes:
        definitions = await registry.all_custom_fields()
        if catalog_revision(definitions) != request.catalog_revision:
            raise PaperlessConflictError("Custom-field definitions changed; reload before saving.")
        for change in request.custom_changes:
            try:
                definition = await registry.custom_field_by_id(change.field_id)
            except MetadataNotFoundError as exc:
                raise PaperlessValidationError("Custom field is unavailable.") from exc
            validate_custom_change(change, definition)
    for key, kind, lookup in [
        ("correspondent", MetadataKind.CORRESPONDENT, registry.correspondent_by_id),
        ("document_type", MetadataKind.DOCUMENT_TYPE, registry.document_type_by_id),
        ("storage_path", MetadataKind.STORAGE_PATH, registry.storage_path_by_id),
    ]:
        if core.get(key) is not None:
            await registry.refresh(kind)
            try:
                await lookup(core[key])
            except MetadataNotFoundError as exc:
                raise PaperlessValidationError("Referenced metadata is unavailable.") from exc
    if "tags" in core:
        if len(set(core["tags"])) != len(core["tags"]):
            raise PaperlessValidationError("Tag IDs must be unique.")
        await registry.refresh(MetadataKind.TAG)
        for tag_id in core["tags"]:
            try:
                await registry.tag_by_id(tag_id)
            except MetadataNotFoundError as exc:
                raise PaperlessValidationError("Referenced tag is unavailable.") from exc
    return Transformation(
        targets=ExplicitTargets(document_ids=[document_id]),
        operations=[
            *(_core_operation(name, value) for name, value in core.items()),
            *(_custom_operation(change) for change in request.custom_changes),
        ],
    )
