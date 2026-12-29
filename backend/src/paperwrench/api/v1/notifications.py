"""Where the signed-in user is told about finished, failed and paused work."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Request
from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import SecretStr
from sqlalchemy import delete

from paperwrench.api.deps import get_owner_id
from paperwrench.api.v1.previews import no_cache
from paperwrench.db.base import utcnow
from paperwrench.db.models import NotificationEvent
from paperwrench.db.models import NotificationSettings
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.notifications.service import PURPOSE
from paperwrench.notifications.service import NotificationService
from paperwrench.notifications.service import check_url
from paperwrench.schedules.throttle import Throttle

router = APIRouter(
    prefix="/notifications", tags=["notifications"], dependencies=[Depends(no_cache)]
)

#: Tests are the only requests a person triggers directly.
_tests = Throttle(limit=10)


class NotificationView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    kind: Literal["json", "ntfy"]
    #: The rest of the address is a secret and never comes back.
    host: str
    on_finished: bool
    on_failed: bool
    on_approval: bool
    last_sent_at: datetime | None
    last_error: str | None


class NotificationState(BaseModel):
    available: bool
    settings: NotificationView | None


class NotificationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["json", "ntfy"]
    #: Null keeps the address already saved.
    url: SecretStr | None = Field(default=None, max_length=2000)
    on_finished: bool
    on_failed: bool
    on_approval: bool


class TestResult(BaseModel):
    error_code: str | None


def get_service(request: Request) -> NotificationService:
    service: NotificationService = request.app.state.notifications
    return service


def _available(service: NotificationService = Depends(get_service)) -> NotificationService:
    if not service.available:
        raise PaperWrenchError(
            "Notifications are not available on this server.",
            status_code=503, code=ErrorCode.WEBHOOKS_UNAVAILABLE,
        )
    return service


@router.get("", response_model=NotificationState)
def read(
    service: NotificationService = Depends(get_service), owner_id: int = Depends(get_owner_id),
) -> NotificationState:
    with session_scope() as db:
        row = db.get(NotificationSettings, owner_id)
        return NotificationState(
            available=service.available,
            settings=NotificationView.model_validate(row) if row is not None else None,
        )


@router.put("", response_model=NotificationState)
def save(
    data: NotificationInput, service: NotificationService = Depends(_available),
    owner_id: int = Depends(get_owner_id),
) -> NotificationState:
    with session_scope() as db:
        row = db.get(NotificationSettings, owner_id)
        given = data.url.get_secret_value().strip() if data.url is not None else ""
        if not given:
            if row is None:
                raise PaperWrenchError(
                    "An address is required.", status_code=422,
                    code=ErrorCode.NOTIFICATION_ADDRESS_INVALID,
                )
            given = service.vault.unseal(PURPOSE, owner_id, row.encrypted_url)
        host = check_url(given, data.kind)
        if row is None:
            row = NotificationSettings(owner_id=owner_id)
            db.add(row)
        row.kind = data.kind
        row.host = host
        row.encrypted_url = service.vault.seal(PURPOSE, owner_id, given)
        row.on_finished = data.on_finished
        row.on_failed = data.on_failed
        row.on_approval = data.on_approval
        row.last_error = None
        db.flush()
        return NotificationState(available=True, settings=NotificationView.model_validate(row))


@router.delete("", status_code=204)
def remove(owner_id: int = Depends(get_owner_id)) -> None:
    with session_scope() as db:
        db.execute(delete(NotificationSettings).where(NotificationSettings.owner_id == owner_id))
        db.execute(delete(NotificationEvent).where(NotificationEvent.owner_id == owner_id))


@router.post("/test", response_model=TestResult)
async def test(
    service: NotificationService = Depends(_available), owner_id: int = Depends(get_owner_id),
) -> TestResult:
    with session_scope() as db:
        if db.get(NotificationSettings, owner_id) is None:
            raise PaperWrenchError(
                "Save an address first.", status_code=422,
                code=ErrorCode.NOTIFICATION_ADDRESS_INVALID,
            )
    _tests.check(owner_id)
    error = await service.send_one(owner_id, "test", {}, utcnow())
    return TestResult(error_code=str(error) if error is not None else None)
