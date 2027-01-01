"""Keys that let an assistant consult Paperless through ``/mcp`` (ADR-0037)."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Path
from pydantic import BaseModel

from paperwrench.api.deps import get_owner_id
from paperwrench.api.v1.previews import no_cache
from paperwrench.assistants import keys
from paperwrench.assistants.keys import CallView
from paperwrench.assistants.keys import KeyInput
from paperwrench.assistants.keys import KeyView
from paperwrench.assistants.keys import NewKey
from paperwrench.config import Settings
from paperwrench.config import get_settings
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError

router = APIRouter(prefix="/assistants", tags=["assistants"], dependencies=[Depends(no_cache)])


class AssistantsView(BaseModel):
    #: False when the administrator closed this feature.
    allowed: bool
    keys: list[KeyView]
    calls: list[CallView]


@router.get("", response_model=AssistantsView)
def read_assistants(
    settings: Settings = Depends(get_settings), owner_id: int = Depends(get_owner_id)
) -> AssistantsView:
    return AssistantsView(
        allowed=settings.allow_assistants, keys=keys.owned(owner_id), calls=keys.calls(owner_id)
    )


@router.post("/keys", response_model=NewKey, status_code=201)
def create_key(
    body: KeyInput, settings: Settings = Depends(get_settings),
    owner_id: int = Depends(get_owner_id),
) -> NewKey:
    """The secret is in this answer only."""
    if not settings.allow_assistants:
        raise PaperWrenchError(
            "Assistants are turned off on this instance.", status_code=403,
            code=ErrorCode.ASSISTANTS_DISABLED,
        )
    return keys.create(owner_id, body)


@router.delete("/keys/{key_id}", status_code=204)
def revoke_key(key_id: int = Path(gt=0), owner_id: int = Depends(get_owner_id)) -> None:
    keys.revoke(owner_id, key_id)
