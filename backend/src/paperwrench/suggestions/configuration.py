"""The AI provider chosen on screen, over the one of the environment (ADR-0035)."""

from __future__ import annotations

from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import SecretStr

from paperwrench.auth.credentials import CredentialVault
from paperwrench.config import Settings
from paperwrench.db.models import AiSettings
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.logging import get_logger
from paperwrench.logging import register_secret
from paperwrench.notifications.service import forbidden_host

logger = get_logger(__name__)

PURPOSE = "ai_api_key"
#: The key belongs to the instance, not to an account.
INSTANCE = 0


class AiAddress(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=1, max_length=2000)
    #: Null keeps the key already saved, as long as the server stays the same.
    key: SecretStr | None = Field(default=None, max_length=1000)


class AiSettingsInput(AiAddress):
    model: str = Field(min_length=1, max_length=200)
    daily_documents: int = Field(ge=1, le=100_000)
    timeout: int = Field(ge=5, le=900)


class AiSettingsView(BaseModel):
    #: Only a Paperless administrator chooses where documents are sent.
    editable: bool
    source: Literal["none", "server", "saved"]
    url: str | None = None
    model: str | None = None
    has_key: bool = False
    daily_documents: int
    timeout: int


def _invalid(message: str) -> PaperWrenchError:
    return PaperWrenchError(message, status_code=422, code=ErrorCode.AI_ADDRESS_INVALID)


def check_url(url: str) -> str:
    url = url.strip().rstrip("/")
    try:
        parts = urlsplit(url)
        host, _ = parts.hostname, parts.port
    except ValueError:
        raise _invalid("This address is invalid.") from None
    if (
        parts.scheme not in {"http", "https"} or not host
        or parts.username or parts.password or parts.query or parts.fragment
    ):
        raise _invalid("Use a plain http or https address.")
    if forbidden_host(host):
        raise _invalid("This address cannot be an AI server.")
    # "http://ollama:11434" alone is what people know of their server.
    return url if parts.path.strip("/") else f"{url}/v1"


class AiConfiguration:
    def __init__(self, settings: Settings, vault: CredentialVault) -> None:
        self._server, self._vault = settings, vault

    @property
    def available(self) -> bool:
        return self._server.credential_storage_available

    def effective(self) -> Settings:
        """What is saved replaces the environment. Masking stays with the operator."""
        with session_scope() as db:
            row = db.get(AiSettings, 1)
            if row is None:
                return self._server
            key = ""
            if row.encrypted_key:
                try:
                    key = self._vault.unseal(PURPOSE, INSTANCE, row.encrypted_key)
                except PaperWrenchError:
                    # The master key changed: the provider will refuse, and the page says so.
                    logger.warning("ai_key_unreadable")
            return self._with(row.url, key, model=row.model,
                              daily=row.daily_documents, timeout=row.timeout)

    def _with(self, url: str, key: str, *, model: str, daily: int, timeout: float) -> Settings:
        register_secret(key)
        return self._server.model_copy(update={
            "ai_url": url, "ai_model": model, "ai_api_key": SecretStr(key),
            "ai_daily_documents": daily, "ai_timeout": float(timeout),
        })

    def view(self, *, editable: bool) -> AiSettingsView:
        current = self.effective()
        with session_scope() as db:
            saved = db.get(AiSettings, 1) is not None
        shown = editable and current.ai_enabled
        return AiSettingsView(
            editable=editable,
            source="saved" if saved else "server" if current.ai_enabled else "none",
            url=current.ai_url if shown else None, model=current.ai_model or None,
            has_key=bool(current.ai_api_key.get_secret_value()),
            daily_documents=current.ai_daily_documents, timeout=round(current.ai_timeout),
        )

    def trial(self, address: AiAddress) -> Settings:
        """Settings to ask a server for its models, before anything is saved."""
        url = check_url(address.url)
        return self._with(url, self._key(url, address.key), model="", daily=1, timeout=15)

    def _key(self, url: str, given: SecretStr | None) -> str:
        if given is not None:
            key = given.get_secret_value().strip()
            if key and not (key.isascii() and key.isprintable()):
                raise _invalid("The key contains characters that cannot be sent.")
            return key
        current = self.effective()
        # A key is never sent to another server than the one it was given for.
        before, after = urlsplit(current.ai_url), urlsplit(url)
        same = (before.scheme, before.netloc) == (after.scheme, after.netloc)
        return current.ai_api_key.get_secret_value() if same else ""

    def save(self, data: AiSettingsInput) -> Settings:
        url = check_url(data.url)
        key = self._key(url, data.key)
        with session_scope() as db:
            db.merge(AiSettings(
                id=1, url=url, model=data.model.strip(),
                encrypted_key=self._vault.seal(PURPOSE, INSTANCE, key) if key else None,
                daily_documents=data.daily_documents, timeout=data.timeout,
            ))
        logger.info("ai_settings_saved", host=urlsplit(url).netloc, model=data.model)
        return self.effective()

    def remove(self) -> Settings:
        with session_scope() as db:
            row = db.get(AiSettings, 1)
            if row is not None:
                db.delete(row)
        logger.info("ai_settings_removed")
        return self.effective()
