"""Choose documents, ask about one at a time, and stage what a person accepted."""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date

from paperwrench.config import Settings
from paperwrench.db.base import utcnow
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import DatasetPageRequest
from paperwrench.jobs.store import create_staged_job
from paperwrench.logging import get_logger
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.paperless.mutations import revision
from paperwrench.paperless.value_validation import EDITABLE_CUSTOM_TYPES
from paperwrench.previews.model import CreatedPreview
from paperwrench.previews.model import PreviewRow
from paperwrench.previews.service import PreviewService
from paperwrench.previews.service import _row
from paperwrench.previews.service import fingerprint
from paperwrench.scans.service import read_visible
from paperwrench.suggestions import answer
from paperwrench.suggestions import provider
from paperwrench.suggestions.model import MAX_DOCUMENTS
from paperwrench.suggestions.model import AcceptedDocument
from paperwrench.suggestions.model import AcceptedSuggestions
from paperwrench.suggestions.model import ApplySuggestions
from paperwrench.suggestions.model import Candidate
from paperwrench.suggestions.model import CandidateRequest
from paperwrench.suggestions.model import Candidates
from paperwrench.suggestions.model import DocumentSuggestions
from paperwrench.suggestions.model import SuggestionStatus
from paperwrench.suggestions.model import SuggestRequest
from paperwrench.suggestions.text import excerpt
from paperwrench.transformations.model import ExplicitTargets
from paperwrench.transformations.model import ResultStatus
from paperwrench.transformations.model import SetOperation
from paperwrench.transformations.model import Transformation

logger = get_logger(__name__)

#: Documents read to find those with an empty field. One page of Paperless.
EXAMINED = 100


def _refused(message: str, code: ErrorCode, status_code: int = 409) -> PaperWrenchError:
    return PaperWrenchError(message, status_code=status_code, code=code)


def _outdated(document_id: int) -> PaperWrenchError:
    return PaperWrenchError(
        f"Document {document_id} changed since the suggestion.", status_code=409,
        code=ErrorCode.AI_SUGGESTION_OUTDATED, params={"document_id": document_id},
    )


def _empty_fields(document: Document, field_ids: list[int]) -> list[int]:
    """Only empty fields are ever proposed: a stored value is worth more than a guess."""
    values = document.custom_field_map
    return [item for item in dict.fromkeys(field_ids) if values.get(item) in (None, "")]


def _writable(document: Document) -> bool:
    return document.user_can_change is True and document.deleted_at is None


async def _definitions(
    field_ids: list[int], registry: MetadataRegistry
) -> dict[int, CustomField]:
    known = {field.id: field for field in await registry.all_custom_fields()}
    chosen = {item: known[item] for item in field_ids if item in known}
    if len(chosen) != len(set(field_ids)) or any(
        field.data_type not in EDITABLE_CUSTOM_TYPES for field in chosen.values()
    ):
        raise _refused(
            "Choose existing custom fields of an editable type.", ErrorCode.VALIDATION_ERROR, 422
        )
    return chosen


class _Outcome:
    answered = False


class SuggestionService:
    """Guards shared by the whole instance, because the provider and its cost are too."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._busy = False
        self._day: date | None = None
        self._used = 0

    @property
    def settings(self) -> Settings:
        return self._settings

    def configure(self, settings: Settings) -> None:
        """A request already running keeps the provider its user agreed to."""
        self._settings = settings

    def _remaining(self) -> int:
        today = utcnow().date()
        if self._day != today:
            self._day, self._used = today, 0
        return max(0, self._settings.ai_daily_documents - self._used)

    def status(self) -> SuggestionStatus:
        settings = self._settings
        if not settings.ai_enabled:
            return SuggestionStatus(enabled=False)
        return SuggestionStatus(
            enabled=True, host=settings.ai_host, model=settings.ai_model,
            masking=settings.ai_mask, max_characters=settings.ai_max_characters,
            remaining_today=self._remaining(),
        )

    def _require_enabled(self) -> None:
        if not self._settings.ai_enabled:
            raise _refused("AI suggestions are not configured.", ErrorCode.AI_DISABLED)

    def require_agreed(self, host: str, model: str) -> Settings:
        """The provider is the one the user read before agreeing."""
        self._require_enabled()
        if (host, model) != (self._settings.ai_host, self._settings.ai_model):
            raise _refused("The AI provider changed.", ErrorCode.AI_PROVIDER_CHANGED)
        return self._settings

    @asynccontextmanager
    async def sending(self, event: str, **logged: int) -> AsyncIterator[_Outcome]:
        """Reserve the provider for one request, and count it even when it fails."""
        # No await between the checks and the reservation: two requests cannot both pass.
        if self._busy:
            raise _refused("Another AI request is running.", ErrorCode.AI_BUSY)
        if self._remaining() == 0:
            raise _refused("The daily AI limit is reached.", ErrorCode.AI_DAILY_LIMIT, 429)
        self._busy = True
        self._used += 1
        started = time.monotonic()
        outcome = _Outcome()
        try:
            yield outcome
        finally:
            self._busy = False
            logger.info(
                event, model=self._settings.ai_model, **logged,
                outcome="answered" if outcome.answered else "failed",
                seconds=round(time.monotonic() - started, 1),
            )

    async def candidates(
        self, request: CandidateRequest, client: PaperlessClient, registry: MetadataRegistry
    ) -> Candidates:
        """Show what would be sent. Nothing leaves for the provider here."""
        from paperwrench.api.v1.documents import build_query_params

        self._require_enabled()
        await _definitions(request.field_ids, registry)
        if isinstance(request.targets, ExplicitTargets):
            wanted = request.targets.document_ids[:EXAMINED]
            found = await read_visible(client, wanted, text=True)
            total, documents = len(request.targets.document_ids), list(found.values())
            examined = len(wanted)
        else:
            params = await build_query_params(
                DatasetPageRequest(**request.targets.query.model_dump()), registry=registry
            )
            page = await client.list_documents(
                params=params, page_size=EXAMINED, text=True
            )
            total, documents, examined = page.count, page.results, len(page.results)
        items: list[Candidate] = []
        for document in documents:
            missing = _empty_fields(document, request.field_ids)
            if not missing or not _writable(document) or not (document.content or "").strip():
                continue
            sent = excerpt(
                document.content or "", self._settings.ai_max_characters,
                masking=self._settings.ai_mask,
            )
            items.append(Candidate(
                document_id=document.id, title=document.title, field_ids=missing,
                text=sent.text, shortened=sent.shortened, masked=sent.masked,
            ))
            if len(items) == MAX_DOCUMENTS:
                break
        return Candidates(total=total, examined=examined, items=items)

    async def suggest(
        self, document_id: int, request: SuggestRequest,
        client: PaperlessClient, registry: MetadataRegistry,
    ) -> DocumentSuggestions:
        """Send one document, after the caller agreed to this provider and model."""
        settings = self.require_agreed(request.host, request.model)
        definitions = await _definitions(request.field_ids, registry)
        document = await client.get_document(document_id)
        missing = _empty_fields(document, request.field_ids)
        text = excerpt(
            document.content or "", settings.ai_max_characters,
            masking=settings.ai_mask,
        ).text
        if not missing or not text or not _writable(document):
            raise _outdated(document_id)
        fields = [definitions[item] for item in missing]
        async with self.sending(
            "ai_suggestion", characters=len(text), document_id=document_id
        ) as outcome:
            content = await provider.ask(
                settings, answer.question(text, fields), answer.schema(fields)
            )
            items = answer.read(content, fields, text)
            if items is None:
                raise _refused("The AI answer is not usable.", ErrorCode.AI_INVALID_ANSWER, 502)
            outcome.answered = True
        return DocumentSuggestions(
            document_id=document_id, revision=revision(document), items=items
        )

    async def preview(
        self, accepted: AcceptedSuggestions, client: PaperlessClient,
        registry: MetadataRegistry, previews: PreviewService, owner_id: int,
    ) -> CreatedPreview:
        self._require_enabled()
        source = _Accepted(accepted.documents, client, self._settings.ai_model)
        return await previews.create(None, client, registry, source=source, owner_id=owner_id)


class _Accepted:
    """Accepted values as preview rows, each checked against the document as it is now."""

    export_id = None
    retry_of_job_id = None

    def __init__(
        self, documents: list[AcceptedDocument], client: PaperlessClient, model: str
    ) -> None:
        self.documents, self.client, self.ai_model = documents, client, model
        self.fingerprint = fingerprint({
            "ai": model, "documents": [item.model_dump(mode="json") for item in documents]
        })

    async def preview_rows(
        self, fields: dict[int, CustomField]
    ) -> AsyncIterator[list[PreviewRow]]:
        current = await read_visible(self.client, [item.document_id for item in self.documents])
        rows = []
        for item in self.documents:
            document = current.get(item.document_id)
            if document is None or revision(document) != item.revision:
                raise _outdated(item.document_id)
            spec = Transformation(
                targets=ExplicitTargets(document_ids=[item.document_id]),
                operations=[
                    SetOperation(field=CustomFieldRef(field_id=value.field_id), value=value.value)
                    for value in item.values
                ],
            )
            row = _row(document, spec, fields)
            if row.status != ResultStatus.CHANGE:
                raise _outdated(item.document_id)
            rows.append(row.model_copy(update={"document_spec": spec}))
        yield rows


def create_suggestion_job(request: ApplySuggestions, owner_id: int) -> int:
    """Turn the reviewed values into an ordinary Job. The provider is not involved any more."""
    return create_staged_job(request, owner_id, title="AI suggestions", source_kind="ai")
