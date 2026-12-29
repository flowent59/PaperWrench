"""Secret addresses that hand one received document to an approved rule (ADR-0032).

A call only queues a run. The dispatcher then does what it does for a calendar
run, with the same approval, narrowed to that document.
"""

from __future__ import annotations

import hashlib
import json
import re
import secrets
from datetime import timedelta
from typing import Any
from urllib.parse import parse_qs
from urllib.parse import urlsplit

from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy import text

from paperwrench.db.base import utcnow
from paperwrench.db.models import RuleSchedule
from paperwrench.db.models import ScheduleRun
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperWrenchError
from paperwrench.schedules.throttle import Throttle
from paperwrench.schedules.throttle import too_many

#: An import of many documents calls once for each.
CALLS_PER_MINUTE = 120
MAX_WAITING = 500
#: Runs that have sent nothing and will be prepared later.
WAITING = ("queued", "retrying")

_DOCUMENT_PATH = re.compile(r"/documents/(\d+)(?:/|$)")
_MAX_ID = 2**31 - 1


def new_secret() -> tuple[str, str]:
    """The secret, shown once, and the hash that is kept."""
    secret = secrets.token_urlsafe(32)
    return secret, digest(secret)


def digest(secret: str) -> str:
    # The secret has 256 random bits: nothing slower is needed.
    return hashlib.sha256(secret.encode()).hexdigest()


def _invalid() -> PaperWrenchError:
    return PaperWrenchError(
        "Send document_id, or doc_url with the Paperless address of the document.",
        status_code=422, code=ErrorCode.VALIDATION_ERROR,
    )


def _fields(body: bytes, content_type: str) -> dict[str, Any]:
    try:
        decoded = body.decode("utf-8")
        if content_type.split(";")[0].strip().lower() == "application/x-www-form-urlencoded":
            return {key: values[0] for key, values in parse_qs(decoded).items()}
        parsed = json.loads(decoded)
        # Paperless sends a written body "as JSON" as a string holding JSON.
        if isinstance(parsed, str):
            parsed = json.loads(parsed)
    except (ValueError, RecursionError) as exc:
        raise _invalid() from exc
    if not isinstance(parsed, dict):
        raise _invalid()
    return parsed


def document_id(body: bytes, content_type: str) -> int:
    """The document a call names. Everything else it says is ignored."""
    fields = _fields(body, content_type)
    value = fields.get("document_id")
    if value is None and isinstance(fields.get("doc_url"), str):
        try:
            found = _DOCUMENT_PATH.search(urlsplit(fields["doc_url"]).path)
        except ValueError as exc:
            raise _invalid() from exc
        value = found[1] if found else None
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,10}", value.strip()):
        value = int(value)
    if not isinstance(value, int) or isinstance(value, bool) or not 0 < value <= _MAX_ID:
        raise _invalid()
    return value


class Triggers:
    def __init__(self) -> None:
        self.calls = Throttle(limit=CALLS_PER_MINUTE)

    def resolve(self, secret: str) -> int:
        """The schedule behind an address. Unknown, revoked and paused look the same."""
        with session_scope() as db:
            schedule_id = db.scalar(select(RuleSchedule.id).where(
                RuleSchedule.trigger_hash == digest(secret), RuleSchedule.enabled.is_(True),
            ))
        if schedule_id is None:
            raise NotFoundError("Not found.")
        self.calls.check(schedule_id)
        return schedule_id

    def receive(self, schedule_id: int, secret: str, document: int) -> None:
        """Queue one run, unless the same document is already waiting for this rule."""
        with session_scope() as db:
            db.execute(text("BEGIN IMMEDIATE"))
            schedule = db.get(RuleSchedule, schedule_id)
            if (schedule is None or not schedule.enabled
                    or schedule.trigger_hash != digest(secret)):
                raise NotFoundError("Not found.")
            waiting = select(func.count()).select_from(ScheduleRun).where(
                ScheduleRun.schedule_id == schedule_id, ScheduleRun.status.in_(WAITING),
                ScheduleRun.document_id.is_not(None),
            )
            if db.scalar(waiting.where(ScheduleRun.document_id == document)):
                return
            if (db.scalar(waiting) or 0) >= MAX_WAITING:
                raise too_many()
            now = utcnow()
            latest = db.scalar(select(func.max(ScheduleRun.scheduled_for)).where(
                ScheduleRun.schedule_id == schedule_id, ScheduleRun.document_id.is_not(None),
            ))
            if latest is not None and latest >= now:
                now = latest + timedelta(microseconds=1)
            db.add(ScheduleRun(
                schedule_id=schedule_id, owner_id=schedule.owner_id, scheduled_for=now,
                rule_revision=schedule.rule_revision,
                approval_preview_id=schedule.approval_preview_id,
                document_id=document, status="queued", attempts=0,
            ))
