"""The only route without a session: the secret in its path is the credential."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Request
from pydantic import BaseModel

from paperwrench.api.v1.previews import no_cache
from paperwrench.config import Settings
from paperwrench.config import get_settings
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperWrenchError
from paperwrench.schedules.triggers import Triggers
from paperwrench.schedules.triggers import document_id

router = APIRouter(prefix="/hooks", tags=["hooks"], dependencies=[Depends(no_cache)])

MAX_BODY = 16_384


class Received(BaseModel):
    received: bool = True


@router.post("/{secret}", response_model=Received, status_code=202)
async def receive(
    secret: str, request: Request, settings: Settings = Depends(get_settings),
) -> Received:
    """Queue the approved rule of this address for one document."""
    if not settings.webhooks:
        raise NotFoundError("Not found.")
    triggers: Triggers = request.app.state.triggers
    # Before the body: an unknown address costs one indexed read.
    schedule_id = triggers.resolve(secret)
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BODY:
            raise PaperWrenchError(
                "Send the document number only, without the file.",
                status_code=413, code=ErrorCode.VALIDATION_ERROR,
            )
    document = document_id(bytes(body), request.headers.get("content-type", ""))
    triggers.receive(schedule_id, secret, document)
    return Received()
