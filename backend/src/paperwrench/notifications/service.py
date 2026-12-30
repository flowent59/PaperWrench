"""Send queued notifications to the address each owner chose.

Sending never delays a job: it reads a queue, outside any transaction. The
address may be on the local network, since that is where Home Assistant, n8n and
ntfy usually live, so an answer is never shown: only whether it was accepted.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import socket
from datetime import datetime
from datetime import timedelta
from typing import Any
from typing import Literal
from urllib.parse import unquote
from urllib.parse import urlsplit
from urllib.parse import urlunsplit

import httpx
from sqlalchemy import delete
from sqlalchemy import select

from paperwrench.auth.credentials import CredentialVault
from paperwrench.db.base import utcnow
from paperwrench.db.models import NotificationEvent
from paperwrench.db.models import NotificationSettings
from paperwrench.db.models import UserPreference
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.jobs.engine import JobEngine
from paperwrench.logging import get_logger

logger = get_logger(__name__)

Kind = Literal["json", "ntfy"]

PURPOSE = "notification_url"
INTERVAL_SECONDS = 5
TIMEOUT_SECONDS = 10
#: Then the notification is dropped and the settings page says so.
RETRY_DELAYS = (timedelta(minutes=1), timedelta(minutes=10))
#: Old news after a long stop is not worth sending.
MAX_AGE = timedelta(days=1)
BATCH = 20

_TEXTS = {
    "en": {
        "job_finished": ("Job finished", "Job #{job_id}{rule}: {succeeded} of {total} documents "
                                         "modified, {skipped} left aside, {failed} failed."),
        "job_failed": ("Job to check", "Job #{job_id}{rule} needs your attention: {succeeded} of "
                                       "{total} documents modified, {skipped} left aside, "
                                       "{failed} failed."),
        "job_interrupted": ("Job interrupted", "Job #{job_id}{rule} is waiting for you to resume "
                                               "or stop it."),
        "run_failed": ("Scheduled run failed", "Rule{rule} could not run. Nothing was modified."),
        "approval_required": ("Approval required", "Rule{rule} is paused until you approve it "
                                                   "again."),
        "test": ("Test", "PaperWrench can send you notifications."),
    },
    "fr": {
        "job_finished": ("Tâche terminée", "Tâche n° {job_id}{rule} : {succeeded} document(s) "
                                           "modifié(s) sur {total}, {skipped} laissé(s) de côté, "
                                           "{failed} en échec."),
        "job_failed": ("Tâche à vérifier", "La tâche n° {job_id}{rule} demande votre attention : "
                                           "{succeeded} document(s) modifié(s) sur {total}, "
                                           "{skipped} laissé(s) de côté, {failed} en échec."),
        "job_interrupted": ("Tâche interrompue", "La tâche n° {job_id}{rule} attend que vous la "
                                                 "repreniez ou l'arrêtiez."),
        "run_failed": ("Échec d'un passage planifié", "La règle{rule} n'a pas pu s'exécuter. "
                                                      "Rien n'a été modifié."),
        "approval_required": ("Approbation requise", "La règle{rule} est en pause jusqu'à votre "
                                                     "nouvelle approbation."),
        "test": ("Test", "PaperWrench peut vous envoyer des notifications."),
    },
}


def refused(message: str) -> PaperWrenchError:
    return PaperWrenchError(message, status_code=422, code=ErrorCode.NOTIFICATION_ADDRESS_INVALID)


def forbidden_host(host: str) -> bool:
    """Link-local addresses serve cloud credentials, never a notification service."""
    try:
        address = ipaddress.ip_address(host.split("%")[0])
    except ValueError:
        return False
    mapped = getattr(address, "ipv4_mapped", None)
    address = mapped or address
    return address.is_link_local or address.is_multicast or address.is_unspecified


def ntfy_topic(url: str) -> tuple[str, str]:
    """An ntfy address as its server and its topic."""
    parts = urlsplit(url)
    topic = unquote(parts.path.strip("/"))
    if not topic or "/" in topic:
        raise refused("An ntfy address ends with the name of one topic.")
    return urlunsplit((parts.scheme, parts.netloc, "/", parts.query, "")), topic


def check_url(url: str, kind: Kind) -> str:
    """Return the host to show, or refuse the address."""
    try:
        parts = urlsplit(url)
        host = parts.hostname
        _ = parts.port
    except ValueError as exc:
        raise refused("This address is invalid.") from exc
    if parts.scheme not in ("http", "https") or not host or len(host) > 255:
        raise refused("Use a complete http or https address.")
    if forbidden_host(host):
        raise refused("This address cannot receive notifications.")
    if kind == "ntfy":
        ntfy_topic(url)
    return host


def payload(event: str, data: dict[str, Any], locale: str, at: datetime) -> dict[str, Any]:
    """The generic JSON message. ``path`` is relative to PaperWrench."""
    texts = _TEXTS.get(locale, _TEXTS["en"])
    key = "job_interrupted" if data.get("status") == "interrupted" else event
    title, message = texts[key]
    name = data.get("rule_name")
    if name:
        rule = f" « {name} »" if locale == "fr" else f" “{name}”"
    elif event in ("run_failed", "approval_required"):
        rule = f" n° {data['rule_id']}" if locale == "fr" else f" #{data['rule_id']}"
    else:
        rule = ""
    job_id = data.get("job_id")
    return {
        "source": "paperwrench",
        "event": event,
        "title": f"PaperWrench - {title}",
        "message": message.format(**{**data, "rule": rule}),
        **data,
        "path": f"/jobs/{job_id}" if job_id is not None else "/schedules",
        "sent_at": at.isoformat(),
    }


async def send(url: str, kind: Kind, body: dict[str, Any]) -> ErrorCode | None:
    """One request, without following redirects. Returns why it failed."""
    parts = urlsplit(url)
    try:
        found = await asyncio.get_running_loop().getaddrinfo(
            parts.hostname, parts.port or 443, type=socket.SOCK_STREAM
        )
    except (OSError, UnicodeError):
        # The request itself says what is wrong; a proxy may know this name.
        found = []
    if any(forbidden_host(str(entry[4][0])) for entry in found):
        return ErrorCode.NOTIFICATION_ADDRESS_INVALID
    content = body
    if kind == "ntfy":
        url, topic = ntfy_topic(url)
        content = {
            "topic": topic, "title": body["title"], "message": body["message"],
            "priority": 3 if body["event"] in ("job_finished", "test") else 4,
        }
    try:
        async with (
            asyncio.timeout(TIMEOUT_SECONDS),
            httpx.AsyncClient(follow_redirects=False, timeout=TIMEOUT_SECONDS) as client,
            # The answer is not read: a large or endless one costs nothing.
            client.stream("POST", url, json=content) as response,
        ):
            return None if response.is_success else ErrorCode.NOTIFICATION_REFUSED
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError):
        return ErrorCode.NOTIFICATION_UNREACHABLE


class NotificationService:
    def __init__(self, vault: CredentialVault, jobs: JobEngine) -> None:
        self.vault = vault
        self.jobs = jobs
        self.task: asyncio.Task[None] | None = None

    @property
    def available(self) -> bool:
        settings = self.vault.settings
        return settings.webhooks and settings.credential_storage_available

    def start(self) -> None:
        self.task = asyncio.create_task(self._loop())

    async def close(self) -> None:
        if self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)

    async def _loop(self) -> None:
        while True:
            await asyncio.sleep(INTERVAL_SECONDS)
            # Another process that took the database over sends them now.
            if self.jobs.stopped:
                return
            try:
                await self.deliver()
            except Exception as exc:
                logger.warning("notifications_failed", error=type(exc).__name__)

    async def deliver(self) -> None:
        now = utcnow()
        with session_scope() as db:
            expired = delete(NotificationEvent)
            if self.available:
                expired = expired.where(NotificationEvent.created_at < now - MAX_AGE)
            db.execute(expired)
            owners = list(db.scalars(
                select(NotificationEvent.owner_id)
                .where(NotificationEvent.next_attempt_at <= now).distinct()
            ))
        # One owner's silent server does not hold back the others.
        await asyncio.gather(*(self._deliver_owner(owner_id) for owner_id in owners))

    async def _deliver_owner(self, owner_id: int) -> None:
        with session_scope() as db:
            waiting = [
                (row.id, row.event, json.loads(row.data_json), row.created_at)
                for row in db.scalars(
                    select(NotificationEvent)
                    .where(NotificationEvent.owner_id == owner_id,
                           NotificationEvent.next_attempt_at <= utcnow())
                    .order_by(NotificationEvent.id).limit(BATCH)
                )
            ]
        for event_id, event, data, created_at in waiting:
            error = await self.send_one(owner_id, event, data, created_at)
            with session_scope() as db:
                row = db.get(NotificationEvent, event_id)
                if row is None:
                    return
                if error is None:
                    db.delete(row)
                    continue
                if row.attempts >= len(RETRY_DELAYS):
                    db.delete(row)
                else:
                    row.next_attempt_at = utcnow() + RETRY_DELAYS[row.attempts]
                    row.attempts += 1
                # The next ones would fail too: they wait for the next round.
                return

    async def send_one(
        self, owner_id: int, event: str, data: dict[str, Any], at: datetime
    ) -> ErrorCode | None:
        """Send now and remember the outcome for the settings page."""
        with session_scope() as db:
            settings = db.get(NotificationSettings, owner_id)
            if settings is None:
                # Turned off since: nothing is waiting any more.
                return None
            sealed = settings.encrypted_url
            kind: Kind = "ntfy" if settings.kind == "ntfy" else "json"
            preference = db.get(UserPreference, owner_id)
            locale = preference.locale if preference is not None else "en"
        error: ErrorCode | None
        try:
            url = self.vault.unseal(PURPOSE, owner_id, sealed)
        except PaperWrenchError as exc:
            error = exc.code
        else:
            error = await send(url, kind, payload(event, data, locale, at))
        with session_scope() as db:
            settings = db.get(NotificationSettings, owner_id)
            if settings is not None and settings.encrypted_url == sealed:
                settings.last_error = str(error) if error is not None else None
                if error is None:
                    settings.last_sent_at = utcnow()
        if error is not None:
            logger.warning("notification_not_sent", owner_id=owner_id, code=str(error))
        return error
