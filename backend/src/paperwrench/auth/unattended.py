"""A Paperless client for an account that is not signed in, with its stored token."""

from __future__ import annotations

from pydantic import SecretStr

from paperwrench.auth.credentials import CredentialVault
from paperwrench.auth.credentials import invalid_credentials
from paperwrench.db.models import LocalCredential
from paperwrench.db.models import PaperlessIdentity
from paperwrench.db.session import session_scope
from paperwrench.paperless import PaperlessClient


async def check_identity(client: PaperlessClient, upstream_id: int | None, username: str) -> None:
    """The token still belongs to the same Paperless user."""
    profile = await client.get_profile()
    if (not profile["identity_verified"] or profile["upstream_user_id"] != upstream_id
            or profile["username"] != username):
        raise invalid_credentials()


def stored(vault: CredentialVault, owner_id: int) -> tuple[str, int | None, str]:
    """Encrypted token, Paperless user ID and name. Refused for another Paperless address."""
    with session_scope() as db:
        credential = db.get(LocalCredential, owner_id)
        identity = db.get(PaperlessIdentity, owner_id)
        if (credential is None or identity is None
                or identity.paperless_url != vault.settings.paperless_url):
            raise invalid_credentials()
        return credential.encrypted_token, identity.upstream_user_id, credential.username


def client_for(vault: CredentialVault, owner_id: int) -> PaperlessClient:
    with session_scope() as db:
        credential = db.get(LocalCredential, owner_id)
        if credential is None:
            raise invalid_credentials()
        token = vault.decrypt(credential)
    return PaperlessClient(vault.settings.model_copy(update={
        "paperless_token": SecretStr(token), "paperless_token_file": None,
    }))
