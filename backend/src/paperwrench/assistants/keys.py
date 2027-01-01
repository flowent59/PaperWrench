"""Personal keys, and the log of what was done with them."""

from __future__ import annotations

from datetime import datetime
from datetime import timedelta
from typing import Annotated

from pydantic import AfterValidator
from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from sqlalchemy import delete
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy.orm import Session

from paperwrench.db.base import utcnow
from paperwrench.db.models import AssistantCall
from paperwrench.db.models import AssistantKey
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperWrenchError
from paperwrench.organization.model import clean
from paperwrench.schedules.triggers import digest
from paperwrench.schedules.triggers import new_secret

MAX_KEYS = 10
SHOWN_CALLS = 50
KEPT_DAYS = 90
#: Recognisable in a configuration file, and by tools that look for leaked secrets.
PREFIX = "pwk_"


class KeyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, Field(min_length=1, max_length=60), AfterValidator(clean)]
    #: Without it, an assistant sees names, titles and values, but no text.
    reads_text: bool = False


class KeyView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    reads_text: bool
    created_at: datetime
    last_used_at: datetime | None


class NewKey(KeyView):
    #: Shown once. Only its hash is kept.
    secret: str


class CallView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    key_name: str
    tool: str
    documents: int
    succeeded: bool
    called_at: datetime


def create(owner_id: int, data: KeyInput) -> NewKey:
    secret = PREFIX + new_secret()[0]
    with session_scope() as db:
        count = db.scalar(
            select(func.count()).select_from(AssistantKey).where(AssistantKey.owner_id == owner_id)
        ) or 0
        if count >= MAX_KEYS:
            raise PaperWrenchError(
                "Remove a key before creating another one.", status_code=409,
                code=ErrorCode.CONFLICT,
            )
        row = AssistantKey(
            owner_id=owner_id, name=data.name, reads_text=data.reads_text, key_hash=digest(secret)
        )
        db.add(row)
        db.flush()
        return NewKey(**KeyView.model_validate(row).model_dump(), secret=secret)


def owned(owner_id: int) -> list[KeyView]:
    with session_scope() as db:
        return [KeyView.model_validate(row) for row in db.scalars(
            select(AssistantKey).where(AssistantKey.owner_id == owner_id)
            .order_by(AssistantKey.created_at)
        )]


def revoke(owner_id: int, key_id: int) -> None:
    with session_scope() as db:
        row = db.get(AssistantKey, key_id)
        if row is None or row.owner_id != owner_id:
            raise NotFoundError("Key not found.")
        db.delete(row)


def revoke_all(db: Session, owner_id: int) -> None:
    db.execute(delete(AssistantKey).where(AssistantKey.owner_id == owner_id))


def resolve(secret: str) -> tuple[int, KeyView] | None:
    """The owner and the key, or nothing: unknown and revoked look the same."""
    with session_scope() as db:
        row = db.scalar(select(AssistantKey).where(AssistantKey.key_hash == digest(secret)))
        if row is None:
            return None
        now = utcnow()
        if row.last_used_at is None or now - row.last_used_at > timedelta(minutes=1):
            row.last_used_at = now
        return row.owner_id, KeyView.model_validate(row)


def record(owner_id: int, key_name: str, tool: str, documents: int, *, succeeded: bool) -> None:
    with session_scope() as db:
        db.add(AssistantCall(
            owner_id=owner_id, key_name=key_name, tool=tool, documents=documents,
            succeeded=succeeded,
        ))
        db.execute(delete(AssistantCall).where(
            AssistantCall.called_at < utcnow() - timedelta(days=KEPT_DAYS)
        ))


def calls(owner_id: int) -> list[CallView]:
    with session_scope() as db:
        return [CallView.model_validate(row) for row in db.scalars(
            select(AssistantCall).where(AssistantCall.owner_id == owner_id)
            .order_by(AssistantCall.id.desc()).limit(SHOWN_CALLS)
        )]
