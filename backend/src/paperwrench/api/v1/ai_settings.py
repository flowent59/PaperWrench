"""Choose the AI provider on screen. Reserved to Paperless administrators."""

from __future__ import annotations

import time

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Request
from pydantic import BaseModel

from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.previews import no_cache
from paperwrench.api.v1.suggestions import get_suggestions
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.organization import reading
from paperwrench.paperless import PaperlessClient
from paperwrench.schedules.throttle import Throttle
from paperwrench.suggestions import provider
from paperwrench.suggestions.configuration import AiAddress
from paperwrench.suggestions.configuration import AiConfiguration
from paperwrench.suggestions.configuration import AiSettingsInput
from paperwrench.suggestions.configuration import AiSettingsView
from paperwrench.suggestions.service import SuggestionService

router = APIRouter(prefix="/ai-settings", tags=["ai-settings"], dependencies=[Depends(no_cache)])

#: Each one makes the server contact an address a person typed.
_requests = Throttle(limit=20)
#: An invented document: testing never sends a real one.
EXAMPLE = "Electricity invoice no. 114. Total to pay: EUR 84.20. Due on 5 March 2026."


class Models(BaseModel):
    names: list[str]


class TestResult(BaseModel):
    seconds: float


def get_configuration(request: Request) -> AiConfiguration:
    configuration: AiConfiguration = request.app.state.ai_configuration
    return configuration


async def require_admin(
    configuration: AiConfiguration = Depends(get_configuration),
    client: PaperlessClient = Depends(get_paperless_client),
) -> AiConfiguration:
    if not configuration.available or not await client.is_superuser():
        raise PaperWrenchError(
            "Only a Paperless administrator chooses the AI provider.",
            status_code=403, code=ErrorCode.AI_NOT_ADMIN,
        )
    return configuration


@router.get("", response_model=AiSettingsView)
async def read(
    configuration: AiConfiguration = Depends(get_configuration),
    client: PaperlessClient = Depends(get_paperless_client),
) -> AiSettingsView:
    return configuration.view(editable=configuration.available and await client.is_superuser())


@router.put("", response_model=AiSettingsView)
async def save(
    body: AiSettingsInput,
    configuration: AiConfiguration = Depends(require_admin),
    service: SuggestionService = Depends(get_suggestions),
) -> AiSettingsView:
    service.configure(configuration.save(body))
    return configuration.view(editable=True)


@router.delete("", response_model=AiSettingsView)
async def remove(
    configuration: AiConfiguration = Depends(require_admin),
    service: SuggestionService = Depends(get_suggestions),
) -> AiSettingsView:
    """Go back to the variables of the server, or to no AI."""
    service.configure(configuration.remove())
    return configuration.view(editable=True)


@router.post("/models", response_model=Models)
async def models(
    body: AiAddress,
    configuration: AiConfiguration = Depends(require_admin),
    owner_id: int = Depends(get_owner_id),
) -> Models:
    _requests.check(owner_id)
    return Models(names=await provider.list_models(configuration.trial(body)))


@router.post("/test", response_model=TestResult)
async def test(
    service: SuggestionService = Depends(get_suggestions),
    _configuration: AiConfiguration = Depends(require_admin),
    owner_id: int = Depends(get_owner_id),
) -> TestResult:
    """Ask the saved model about an invented document."""
    _requests.check(owner_id)
    status = service.status()
    settings = service.require_agreed(status.host or "", status.model or "")
    started = time.monotonic()
    async with service.sending("ai_test") as outcome:
        content = await provider.ask(
            settings, reading.reading_question(EXAMPLE, "en"), reading.READING_SCHEMA
        )
        if reading.read(content, 1, EXAMPLE) is None:
            raise PaperWrenchError(
                "The AI answer is not usable.", status_code=502, code=ErrorCode.AI_INVALID_ANSWER
            )
        outcome.answered = True
    return TestResult(seconds=round(time.monotonic() - started, 1))
