"""An organization written by an assistant, for a person to review (ADR-0037)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict

from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.organization import plan
from paperwrench.organization import service
from paperwrench.organization.model import Draft
from paperwrench.organization.model import ItemKind
from paperwrench.organization.model import Label
from paperwrench.organization.model import PlanItem
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import CustomFieldDataType


class ProposedName(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: ItemKind
    name: Label
    #: Custom fields only.
    data_type: Literal["string", "monetary", "date"] | None = None


async def deposit(
    items: list[ProposedName], client: PaperlessClient, owner_id: int
) -> tuple[int, list[str]]:
    """How many new names wait for the person, and those that already exist.

    A proposal under review is never replaced.
    """
    if service.load_draft(owner_id) is not None:
        raise PaperWrenchError(
            "An organization is already waiting for the person in PaperWrench. They must create "
            "it or drop it first.", status_code=409, code=ErrorCode.CONFLICT,
        )
    known = {
        kind: {plan.same_name(item.name): item for item in found}
        for kind, found in (await service.existing_names(client)).items()
    }
    kept: dict[tuple[ItemKind, str], PlanItem] = {}
    for item in items:
        key = plan.same_name(item.name)
        existing = known[item.kind].get(key)
        kept.setdefault((item.kind, key), PlanItem(
            kind=item.kind, name=existing.name if existing else item.name,
            existing_id=existing.id if existing else None,
            data_type=(existing.data_type if existing else
                       CustomFieldDataType(item.data_type or "string"))
            if item.kind is ItemKind.FIELD else None,
        ))
    existing_names = [item.name for item in kept.values() if item.existing_id is not None]
    waiting = len(kept) - len(existing_names)
    if waiting:
        service.save_draft(owner_id, Draft(source="assistant", items=list(kept.values())))
    return waiting, existing_names
