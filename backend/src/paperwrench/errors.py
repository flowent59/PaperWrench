"""Uniform error envelope shared by every endpoint.

The frontend reads ``error.code`` to decide what to render, so codes are part
of the API contract and must not be renamed casually.
"""

from __future__ import annotations

from enum import StrEnum
from typing import Any

from pydantic import BaseModel


class ErrorCode(StrEnum):
    """Stable, machine-readable error codes."""

    # Paperless integration
    PAPERLESS_NOT_CONFIGURED = "PAPERLESS_NOT_CONFIGURED"
    PAPERLESS_UNREACHABLE = "PAPERLESS_UNREACHABLE"
    PAPERLESS_UNAUTHORIZED = "PAPERLESS_UNAUTHORIZED"
    PAPERLESS_FORBIDDEN = "PAPERLESS_FORBIDDEN"
    PAPERLESS_INCOMPATIBLE = "PAPERLESS_INCOMPATIBLE"
    PAPERLESS_ERROR = "PAPERLESS_ERROR"
    PAPERLESS_BAD_REQUEST = "PAPERLESS_BAD_REQUEST"

    # Authentication / browser session
    AUTH_REQUIRED = "AUTH_REQUIRED"
    AUTH_INVALID_CREDENTIALS = "AUTH_INVALID_CREDENTIALS"
    AUTH_STORAGE_UNAVAILABLE = "AUTH_STORAGE_UNAVAILABLE"
    AUTH_IDENTITY_UNSUPPORTED = "AUTH_IDENTITY_UNSUPPORTED"
    AUTH_IDENTITY_CONFLICT = "AUTH_IDENTITY_CONFLICT"
    AUTH_REGISTRATION_CLOSED = "AUTH_REGISTRATION_CLOSED"
    AUTH_RATE_LIMITED = "AUTH_RATE_LIMITED"
    AUTH_SESSION_EXPIRED = "AUTH_SESSION_EXPIRED"
    AUTH_SESSION_REVOKED = "AUTH_SESSION_REVOKED"
    CSRF_FAILED = "CSRF_FAILED"

    # Filters / transformations (M4+)
    FILTER_NOT_COMPILABLE = "FILTER_NOT_COMPILABLE"
    TEMPLATE_INVALID = "TEMPLATE_INVALID"
    TEMPLATE_UNRESOLVED = "TEMPLATE_UNRESOLVED"

    # Jobs (M8+)
    PREVIEW_STALE = "PREVIEW_STALE"
    JOB_CONFLICT = "JOB_CONFLICT"
    JOB_NOT_RESUMABLE = "JOB_NOT_RESUMABLE"
    JOB_NOT_CONTROLLABLE = "JOB_NOT_CONTROLLABLE"
    EDIT_UNCERTAIN = "EDIT_UNCERTAIN"

    # Whole-scope scans
    SCAN_INCOMPLETE = "SCAN_INCOMPLETE"

    # Charts and yearly statements
    ANALYSIS_FIELD_GONE = "ANALYSIS_FIELD_GONE"
    ANALYSIS_TOO_MANY_PERIODS = "ANALYSIS_TOO_MANY_PERIODS"

    # CSV corrections. Problems inside a file are reported row by row instead.
    CSV_TOO_LARGE = "CSV_TOO_LARGE"
    CSV_EMPTY_SELECTION = "CSV_EMPTY_SELECTION"
    CSV_EXPORT_LIMIT = "CSV_EXPORT_LIMIT"

    # Optional AI suggestions
    AI_DISABLED = "AI_DISABLED"
    ASSISTANTS_DISABLED = "ASSISTANTS_DISABLED"
    AI_PROVIDER_CHANGED = "AI_PROVIDER_CHANGED"
    AI_BUSY = "AI_BUSY"
    AI_DAILY_LIMIT = "AI_DAILY_LIMIT"
    AI_UNREACHABLE = "AI_UNREACHABLE"
    AI_REFUSED = "AI_REFUSED"
    AI_RATE_LIMITED = "AI_RATE_LIMITED"
    AI_ERROR = "AI_ERROR"
    AI_INVALID_ANSWER = "AI_INVALID_ANSWER"
    AI_SUGGESTION_OUTDATED = "AI_SUGGESTION_OUTDATED"
    AI_ADDRESS_INVALID = "AI_ADDRESS_INVALID"
    AI_NOT_ADMIN = "AI_NOT_ADMIN"

    # Webhooks, in and out
    WEBHOOKS_UNAVAILABLE = "WEBHOOKS_UNAVAILABLE"
    NOTIFICATION_ADDRESS_INVALID = "NOTIFICATION_ADDRESS_INVALID"
    NOTIFICATION_UNREACHABLE = "NOTIFICATION_UNREACHABLE"
    NOTIFICATION_REFUSED = "NOTIFICATION_REFUSED"
    RATE_LIMITED = "RATE_LIMITED"

    # Document files
    FILE_NOT_VIEWABLE = "FILE_NOT_VIEWABLE"

    # Cleanup of tags, correspondents and document types
    CLEANUP_NOT_ADMIN = "CLEANUP_NOT_ADMIN"
    CLEANUP_CHANGED = "CLEANUP_CHANGED"
    CLEANUP_STILL_USED = "CLEANUP_STILL_USED"
    CLEANUP_IN_TRASH = "CLEANUP_IN_TRASH"
    CLEANUP_IN_WORKFLOW = "CLEANUP_IN_WORKFLOW"
    CLEANUP_HAS_CHILDREN = "CLEANUP_HAS_CHILDREN"
    CLEANUP_INBOX_TAG = "CLEANUP_INBOX_TAG"

    # Duplicates and the Paperless trash
    DUPLICATE_CHANGED = "DUPLICATE_CHANGED"
    DUPLICATE_KEEP_GONE = "DUPLICATE_KEEP_GONE"
    TRASH_EMPTIED = "TRASH_EMPTIED"

    # Backups
    BACKUP_BUSY = "BACKUP_BUSY"
    BACKUP_FAILED = "BACKUP_FAILED"
    BACKUP_NO_SPACE = "BACKUP_NO_SPACE"

    # Generic
    NOT_FOUND = "NOT_FOUND"
    VALIDATION_ERROR = "VALIDATION_ERROR"
    FORBIDDEN_ORIGIN = "FORBIDDEN_ORIGIN"
    CONFLICT = "CONFLICT"
    INTERNAL_ERROR = "INTERNAL_ERROR"
    SINGLE_INSTANCE_VIOLATION = "SINGLE_INSTANCE_VIOLATION"


class ErrorDetail(BaseModel):
    """Body of an error response."""

    code: ErrorCode
    # Stable values that a client may interpolate in its own translated copy.
    # ``message`` is diagnostic English for logs/old clients, never a UI contract.
    params: dict[str, Any] | None = None
    message: str
    details: dict[str, Any] | None = None
    retryable: bool = False


class ErrorResponse(BaseModel):
    """``{"error": {...}}`` envelope."""

    error: ErrorDetail


def _scrub_details(value: Any) -> Any:
    """Recursively scrub registered secrets out of an error ``details`` blob."""
    from paperwrench.logging import scrub_secrets

    if isinstance(value, str):
        return scrub_secrets(value)
    if isinstance(value, dict):
        return {key: _scrub_details(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_scrub_details(item) for item in value]
    return value


class PaperWrenchError(Exception):
    """Base class for errors that map onto the envelope."""

    status_code: int = 500
    code: ErrorCode = ErrorCode.INTERNAL_ERROR
    retryable: bool = False

    def __init__(
        self,
        message: str,
        *,
        params: dict[str, Any] | None = None,
        details: dict[str, Any] | None = None,
        status_code: int | None = None,
        code: ErrorCode | None = None,
        retryable: bool | None = None,
    ) -> None:
        # Errors are serialised into API responses and rendered in the
        # browser, so they are a credential sink just like logs are. Scrub
        # here, once, rather than trusting every raise site: an upstream error
        # body that reflects the Authorization header would otherwise walk
        # straight through to the frontend.
        from paperwrench.logging import scrub_secrets

        message = scrub_secrets(message)
        if params is not None:
            params = _scrub_details(params)
        if details is not None:
            details = _scrub_details(details)

        super().__init__(message)
        self.message = message
        # Existing call sites used ``details`` for both translation inputs and
        # diagnostics. Mirror it into params by default so the wire contract is
        # immediately useful without breaking diagnostic consumers.
        self.params = params if params is not None else details
        self.details = details
        if status_code is not None:
            self.status_code = status_code
        if code is not None:
            self.code = code
        if retryable is not None:
            self.retryable = retryable

    def to_response(self) -> ErrorResponse:
        return ErrorResponse(
            error=ErrorDetail(
                code=self.code,
                params=self.params,
                message=self.message,
                details=self.details,
                retryable=self.retryable,
            )
        )


class PaperlessNotConfiguredError(PaperWrenchError):
    status_code = 503
    code = ErrorCode.PAPERLESS_NOT_CONFIGURED


class PaperlessUnreachableError(PaperWrenchError):
    status_code = 502
    code = ErrorCode.PAPERLESS_UNREACHABLE
    retryable = True


class PaperlessUnauthorizedError(PaperWrenchError):
    """401 from Paperless: the credential itself is not accepted.

    VERIFIED_LIVE (3.1.2): an invalid or unknown token returns 401 with
    ``{"detail": "Invalid token."}``. This is an authentication problem -
    PaperWrench is not who it claims to be, as far as Paperless is
    concerned. See :class:`PaperlessForbiddenError` for the (different) 403
    case: authenticated, but not allowed.
    """

    status_code = 502
    code = ErrorCode.PAPERLESS_UNAUTHORIZED


class PaperlessForbiddenError(PaperWrenchError):
    """403 from Paperless: authenticated, but not permitted.

    VERIFIED_LIVE (3.1.2), using a second, deliberately unprivileged user
    created in the sandbox: a *valid* token with no permission at all gets
    403 with ``{"detail": "You do not have permission to perform this
    action."}`` on both ``GET /api/documents/`` (list) and
    ``GET /api/documents/<id>/`` (detail).

    Distinct from 401 on purpose: 401 means "the token itself is rejected",
    403 means "the token is fine, this actor may not do this". Collapsing
    both into one error would erase a distinction the Inspector, Dry Run and
    the future JobOperation model will need (`user_can_change`, per-object
    Paperless permissions).

    VERIFIED_LIVE nuance worth keeping in mind: Paperless enforces object
    -level permissions *silently* for reads. A user with the global
    ``view_document`` permission but no object-level grant on a given
    document does not get a 403 for that document - it simply does not
    appear in the list, and ``GET`` on its id returns 404, exactly as if the
    document did not exist. 403 is reserved for actions the user has no
    permission for at all (no ``view_document``/``change_document``/
    ``delete_document``/``add_tag`` permission whatsoever).
    """

    status_code = 502
    code = ErrorCode.PAPERLESS_FORBIDDEN


class PaperlessIncompatibleError(PaperWrenchError):
    status_code = 502
    code = ErrorCode.PAPERLESS_INCOMPATIBLE


class NotFoundError(PaperWrenchError):
    status_code = 404
    code = ErrorCode.NOT_FOUND


class SingleInstanceViolationError(PaperWrenchError):
    """Raised when a second PaperWrench instance tries to start (ADR-0006)."""

    status_code = 500
    code = ErrorCode.SINGLE_INSTANCE_VIOLATION


class InvalidOrderingError(PaperWrenchError):
    """An ``ordering`` value was rejected before ever reaching Paperless.

    M1 (``docs/paperless-api.md`` §6) proved that Paperless silently ignores
    an unknown ``ordering`` value instead of rejecting it - a request for
    ``ordering=totally_made_up`` returns 200 with the default order, looking
    exactly like success. PaperWrench must never forward an ordering value it
    has not itself validated against a known-good allowlist, or a frontend
    bug (a typo'd column key) would silently stop sorting while the UI kept
    showing sort arrows as if it worked. See ``api/v1/documents.py``.
    """

    status_code = 422
    code = ErrorCode.VALIDATION_ERROR

    def __init__(self, ordering: str) -> None:
        super().__init__(
            f"{ordering!r} is not a supported ordering value.",
            params={"ordering": ordering},
            details={"ordering": ordering},
        )


class InvalidPageSizeError(PaperWrenchError):
    """A ``page_size`` outside the explicitly supported set was requested.

    There is deliberately no \"load everything\" option (ADR from the M3
    brief): the Explorer must never be able to ask for the whole library in
    one response.
    """

    status_code = 422
    code = ErrorCode.VALIDATION_ERROR

    def __init__(self, page_size: int, allowed: tuple[int, ...]) -> None:
        super().__init__(
            f"page_size must be one of {allowed}, got {page_size}.",
            params={"page_size": page_size, "allowed": list(allowed)},
            details={"page_size": page_size, "allowed": list(allowed)},
        )
