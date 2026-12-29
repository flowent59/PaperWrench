"""Authenticated encryption and bounded Argon2id password work (ADR-0019)."""

from __future__ import annotations

import asyncio
import json
import secrets
from collections import OrderedDict
from time import monotonic

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError
from argon2.exceptions import VerificationError
from cryptography.fernet import Fernet
from cryptography.fernet import InvalidToken
from sqlalchemy import select
from sqlalchemy import update
from sqlalchemy.orm import Session

from paperwrench.config import Settings
from paperwrench.db.models import LocalCredential
from paperwrench.db.models import RuleSchedule
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.logging import register_secret
from paperwrench.notifications.events import approval_event


def invalid_credentials() -> PaperWrenchError:
    return PaperWrenchError(
        "Sign-in failed. Check your credentials or supply a new valid Paperless token.",
        status_code=401,
        code=ErrorCode.AUTH_INVALID_CREDENTIALS,
    )


def revoke_autonomous_schedules(db: Session, owner_id: int) -> None:
    for schedule in db.scalars(select(RuleSchedule).where(
        RuleSchedule.owner_id == owner_id, RuleSchedule.autonomous.is_(True),
        RuleSchedule.enabled.is_(True),
    )):
        approval_event(db, schedule, "AUTH_REQUIRED")
    db.execute(
        update(RuleSchedule)
        .where(RuleSchedule.owner_id == owner_id, RuleSchedule.autonomous.is_(True))
        .values(autonomous=False, enabled=False, status="needs_approval",
                notification="AUTH_REQUIRED")
    )


class CredentialVault:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        key = settings.credential_key.get_secret_value()
        register_secret(key)
        self._cipher = Fernet(key.encode("ascii")) if key else None
        self._hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=4)
        self._dummy_hash = self._hasher.hash(secrets.token_urlsafe(32))
        self._work = asyncio.Semaphore(2)
        self._attempts: OrderedDict[str, tuple[float, int]] = OrderedDict()

    def require_available(self) -> None:
        if not self.settings.credential_storage_available:
            raise PaperWrenchError(
                "Local accounts need PAPERWRENCH_CREDENTIAL_KEY on this server.",
                status_code=503,
                code=ErrorCode.AUTH_STORAGE_UNAVAILABLE,
            )

    def throttle(self, peer: str) -> None:
        """Bound attempts per direct peer, without trusting forwarded headers."""
        now = monotonic()
        start, count = self._attempts.pop(peer, (now, 0))
        if now - start >= 60:
            start, count = now, 0
        self._attempts[peer] = (start, count + 1)
        if len(self._attempts) > 1024:
            self._attempts.popitem(last=False)
        if count >= 10:
            raise PaperWrenchError(
                "Too many sign-in attempts. Try again in a minute.",
                status_code=429,
                code=ErrorCode.AUTH_RATE_LIMITED,
            )

    async def hash_password(self, password: str) -> str:
        async with self._work:
            return await asyncio.to_thread(self._hasher.hash, password)

    async def verify_password(self, password_hash: str | None, password: str) -> bool:
        async with self._work:
            try:
                await asyncio.to_thread(
                    self._hasher.verify, password_hash or self._dummy_hash, password
                )
            except (VerificationError, InvalidHashError):
                return False
        return password_hash is not None

    def encrypt(self, owner_id: int, username: str, token: str) -> str:
        self.require_available()
        assert self._cipher is not None
        # Bind ciphertext to the identity and instance: copying ciphertext to
        # another row or changing PAPERLESS_URL cannot transfer its authority.
        payload = json.dumps([owner_id, username, self.settings.paperless_url, token])
        return self._cipher.encrypt(payload.encode("utf-8")).decode("ascii")

    def seal(self, purpose: str, owner_id: int, value: str) -> str:
        """Encrypt another secret of this owner, readable for this purpose only."""
        self.require_available()
        assert self._cipher is not None
        payload = json.dumps([purpose, owner_id, value])
        return self._cipher.encrypt(payload.encode("utf-8")).decode("ascii")

    def unseal(self, purpose: str, owner_id: int, sealed: str) -> str:
        self.require_available()
        assert self._cipher is not None
        try:
            payload = json.loads(self._cipher.decrypt(sealed.encode("ascii")))
        except (InvalidToken, UnicodeError, ValueError):
            payload = None
        if (not isinstance(payload, list) or payload[:2] != [purpose, owner_id]
                or len(payload) != 3 or not isinstance(payload[2], str)):
            raise PaperWrenchError(
                "A stored secret can no longer be read; enter it again.",
                status_code=503, code=ErrorCode.AUTH_STORAGE_UNAVAILABLE,
            )
        value: str = payload[2]
        register_secret(value)
        return value

    def decrypt(self, credential: LocalCredential) -> str:
        self.require_available()
        assert self._cipher is not None
        try:
            payload = json.loads(self._cipher.decrypt(credential.encrypted_token.encode("ascii")))
            if (
                not isinstance(payload, list)
                or len(payload) != 4
                or payload[:3]
                != [credential.owner_id, credential.username, self.settings.paperless_url]
                or credential.paperless_url != self.settings.paperless_url
                or not isinstance(payload[3], str)
            ):
                raise invalid_credentials()
            token: str = payload[3]
            register_secret(token)
            return token
        except (InvalidToken, UnicodeError, ValueError):
            raise invalid_credentials() from None
