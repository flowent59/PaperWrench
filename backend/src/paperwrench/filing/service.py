"""Choose documents, read them one by one, and stage what a person kept.

Progress is in SQLite: reading stops with the page and resumes where it was.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import AsyncIterator
from collections.abc import Sequence
from datetime import timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy import delete
from sqlalchemy import func
from sqlalchemy import insert
from sqlalchemy import select
from sqlalchemy import update
from sqlalchemy.orm import Session

from paperwrench.db.base import utcnow
from paperwrench.db.models import Filing
from paperwrench.db.models import FilingDocument
from paperwrench.db.models import JobTarget
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperlessForbiddenError
from paperwrench.errors import PaperWrenchError
from paperwrench.filing import reading
from paperwrench.filing.model import MAX_DOCUMENTS
from paperwrench.filing.model import MAX_NAMES
from paperwrench.filing.model import PAGE_SIZE
from paperwrench.filing.model import Choice
from paperwrench.filing.model import Current
from paperwrench.filing.model import FilingItem
from paperwrench.filing.model import FilingPage
from paperwrench.filing.model import FilingRequest
from paperwrench.filing.model import FilingSource
from paperwrench.filing.model import FilingStatus
from paperwrench.filing.model import FilingView
from paperwrench.filing.model import Proposal
from paperwrench.filing.model import ReadNext
from paperwrench.filing.model import SampleText
from paperwrench.filing.model import Started
from paperwrench.filters.model import CoreField
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import DatasetPageRequest
from paperwrench.jobs.store import create_staged_job
from paperwrench.organization import reading as naming
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessNotFoundError
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.paperless.models import DocumentType
from paperwrench.paperless.models import Tag
from paperwrench.paperless.value_validation import EDITABLE_CUSTOM_TYPES
from paperwrench.paperless.value_validation import validate_custom_present
from paperwrench.previews.model import CreatedPreview
from paperwrench.previews.model import PreviewRow
from paperwrench.previews.service import PreviewService
from paperwrench.previews.service import _row
from paperwrench.previews.service import fingerprint
from paperwrench.scans.service import read_visible
from paperwrench.suggestions import provider
from paperwrench.suggestions.model import AcceptedValue
from paperwrench.suggestions.model import ApplySuggestions
from paperwrench.suggestions.service import SuggestionService
from paperwrench.suggestions.text import excerpt
from paperwrench.transformations.model import ExplicitTargets
from paperwrench.transformations.model import Operation
from paperwrench.transformations.model import ResultStatus
from paperwrench.transformations.model import SetOperation
from paperwrench.transformations.model import TagOperation
from paperwrench.transformations.model import Transformation

BATCH = 100
SAMPLE = 5
#: A round nobody touched is forgotten: it holds values of documents.
KEPT_DAYS = 30


def _refused(message: str) -> PaperWrenchError:
    return PaperWrenchError(message, status_code=422, code=ErrorCode.VALIDATION_ERROR)


def writable(document: Document) -> bool:
    return document.user_can_change is True and document.deleted_at is None


def _empty_fields(document: Document, field_ids: Sequence[int]) -> list[int]:
    values = document.custom_field_map
    return [item for item in field_ids if values.get(item) in (None, "")]


def _useful(document: Document, request: FilingRequest) -> bool:
    return writable(document) and (
        request.tags
        or (request.types and (request.replace or document.document_type is None))
        or bool(request.field_ids if request.replace
                else _empty_fields(document, request.field_ids))
    )


async def _fields(field_ids: Sequence[int], registry: MetadataRegistry) -> list[CustomField]:
    known = {item.id: item for item in await registry.all_custom_fields()}
    fields = [known[item] for item in field_ids if item in known]
    if len(fields) != len(field_ids) or any(
        # A yes or no is never written as such in a document.
        item.data_type not in EDITABLE_CUSTOM_TYPES or item.data_type == "boolean"
        for item in fields
    ):
        raise _refused("Choose existing custom fields of an editable type.")
    return fields


#: Documents a person can review: the others are to be read, or could not be.
_READ = (FilingStatus.PROPOSED, FilingStatus.UNSURE)


def _names(items: Sequence[DocumentType | Tag]) -> dict[int, str]:
    used = sorted(items, key=lambda item: -(item.document_count or 0))
    return {item.id: item.name for item in used[:MAX_NAMES]}


async def asked_about(
    document: Document, request: FilingRequest, registry: MetadataRegistry
) -> reading.Asked:
    types: dict[int, str] = {}
    tags: dict[int, str] = {}
    if request.types and (request.replace or document.document_type is None):
        types = _names(await registry.all_document_types())
    if request.tags:
        tags = _names([item for item in await registry.all_tags()
                       if not item.is_inbox_tag and item.id not in document.tags])
    wanted = (request.field_ids if request.replace
              else _empty_fields(document, request.field_ids))
    return reading.Asked(types=types, tags=tags, fields=await _fields(wanted, registry))


# ------------------------------------------------------------------- the round


def _owned(session: Session, owner_id: int) -> Filing:
    row = session.get(Filing, owner_id)
    if row is None:
        raise NotFoundError("Nothing is being filed.")
    return row


def forget_old(session: Session) -> None:
    session.execute(
        delete(Filing).where(Filing.updated_at < utcnow() - timedelta(days=KEPT_DAYS))
    )


def view(owner_id: int) -> FilingView | None:
    with session_scope() as session:
        forget_old(session)
        row = session.get(Filing, owner_id)
        if row is None:
            return None
        request = FilingRequest.model_validate_json(row.request_json)
        counts = Counter(session.scalars(
            select(FilingDocument.status).where(FilingDocument.owner_id == owner_id)
        ))
        kept = sum(
            choice.kept and not choice.empty for choice in (
                Choice.model_validate_json(text) for text in session.scalars(
                    select(FilingDocument.choice_json).where(
                        FilingDocument.owner_id == owner_id,
                        FilingDocument.status.in_(_READ),
                        FilingDocument.choice_json.is_not(None),
                    )
                ) if text
            )
        )
        return FilingView(
            source=FilingSource(row.source),
            types=request.types, tags=request.tags, field_ids=request.field_ids,
            replace=request.replace, kept=kept,
            **{status.value: counts[status.value] for status in FilingStatus},
        )


def store_round(
    owner_id: int, request: FilingRequest, document_ids: Sequence[int],
    source: FilingSource = FilingSource.AI,
) -> str:
    """Replace the previous round of this owner."""
    round_id = uuid4().hex
    with session_scope() as session:
        forget_old(session)
        session.execute(delete(Filing).where(Filing.owner_id == owner_id))
        session.add(Filing(
            owner_id=owner_id, round_id=round_id, request_json=request.model_dump_json(),
            source=source.value,
        ))
        session.flush()
        if document_ids:
            session.execute(insert(FilingDocument), [
                {"owner_id": owner_id, "document_id": item, "position": position,
                 "status": FilingStatus.WAITING.value}
                for position, item in enumerate(document_ids)
            ])
    return round_id


async def start(
    request: FilingRequest, owner_id: int, client: PaperlessClient, registry: MetadataRegistry
) -> Started:
    """Keep the documents with something to fill. Nothing leaves for the provider here."""
    from paperwrench.api.v1.documents import build_query_params

    await _fields(request.field_ids, registry)
    chosen: list[int] = []
    if isinstance(request.targets, ExplicitTargets):
        ids = request.targets.document_ids
        for begin in range(0, len(ids), BATCH):
            found = await read_visible(client, ids[begin:begin + BATCH])
            chosen += [item.id for item in found.values() if _useful(item, request)]
            if len(chosen) >= MAX_DOCUMENTS:
                break
        matched = len(ids)
    else:
        params = await build_query_params(
            DatasetPageRequest(**request.targets.query.model_dump()), registry=registry
        )
        matched, page = 0, 1
        while len(chosen) < MAX_DOCUMENTS:
            batch = await client.list_documents(params=params, page=page, page_size=BATCH)
            matched = batch.count
            chosen += [item.id for item in batch.results if _useful(item, request)]
            if batch.next is None:
                break
            page += 1
    store_round(owner_id, request, list(dict.fromkeys(chosen))[:MAX_DOCUMENTS])
    filing = view(owner_id)
    assert filing is not None
    return Started(filing=filing, matched=matched)


def discard(owner_id: int) -> None:
    with session_scope() as session:
        session.execute(delete(Filing).where(Filing.owner_id == owner_id))


def read_again(owner_id: int) -> None:
    """Put back the documents that could not be read."""
    with session_scope() as session:
        _owned(session, owner_id)
        session.execute(
            update(FilingDocument).where(
                FilingDocument.owner_id == owner_id,
                FilingDocument.status == FilingStatus.FAILED,
            ).values(status=FilingStatus.WAITING.value, error_code=None)
        )


def _next(owner_id: int, count: int) -> tuple[FilingRequest, str, list[int]]:
    with session_scope() as session:
        row = _owned(session, owner_id)
        ids = session.scalars(
            select(FilingDocument.document_id).where(
                FilingDocument.owner_id == owner_id,
                FilingDocument.status == FilingStatus.WAITING,
            ).order_by(FilingDocument.position).limit(count)
        )
        return FilingRequest.model_validate_json(row.request_json), row.round_id, list(ids)


def record(
    owner_id: int, round_id: str, document_id: int, proposal: Proposal | None,
    error_code: str | None = None, choice: Choice | None = None,
) -> bool:
    """False when the round was replaced meanwhile: the answer is dropped."""
    with session_scope() as session:
        row = session.get(Filing, owner_id)
        target = session.get(FilingDocument, (owner_id, document_id))
        if row is None or row.round_id != round_id or target is None:
            return False
        row.updated_at = utcnow()
        target.error_code = error_code
        if proposal is None:
            target.status = FilingStatus.FAILED
            return True
        target.status = FilingStatus.UNSURE if proposal.empty else FilingStatus.PROPOSED
        target.proposal_json = proposal.model_dump_json()
        target.choice_json = (choice or first_choice(proposal)).model_dump_json()
        return True


def _read_before(owner_id: int, document_id: int) -> tuple[Proposal, Choice] | None:
    """What this document already has, when only its new fields are left to read."""
    with session_scope() as session:
        row = session.get(FilingDocument, (owner_id, document_id))
        if row is None or not row.proposal_json or not row.choice_json:
            return None
        proposal = Proposal.model_validate_json(row.proposal_json)
        return (proposal, Choice.model_validate_json(row.choice_json)) if (
            proposal.new_fields) else None


def first_choice(proposal: Proposal) -> Choice:
    return Choice(
        document_type=proposal.document_type.id if proposal.document_type else None,
        tag_ids=[item.id for item in proposal.tags],
        values=[AcceptedValue(field_id=item.field_id, value=item.value)
                for item in proposal.fields if not item.doubtful],
    )


# --------------------------------------------------------------------- reading


class FilingService:
    def __init__(self, ai: SuggestionService) -> None:
        self._ai = ai

    def _text(self, document: Document) -> str:
        settings = self._ai.settings
        return excerpt(
            document.content or "", settings.ai_max_characters, masking=settings.ai_mask
        ).text

    async def sample(self, owner_id: int, client: PaperlessClient) -> list[SampleText]:
        """What would be sent about the next documents."""
        _, _, ids = _next(owner_id, SAMPLE)
        found = await read_visible(client, ids, text=True)
        return [
            SampleText(document_id=item.id, title=item.title, text=self._text(item))
            for item in found.values()
        ]

    async def read_next(
        self, agreed: ReadNext, owner_id: int, client: PaperlessClient,
        registry: MetadataRegistry,
    ) -> None:
        """Send the next waiting document. An error of that document alone is recorded."""
        settings = self._ai.require_agreed(agreed.host, agreed.model)
        request, round_id, ids = _next(owner_id, 1)
        if not ids:
            return
        document_id = ids[0]

        def failed(code: str) -> None:
            record(owner_id, round_id, document_id, None, code)

        try:
            document = await client.get_document(document_id)
        except (PaperlessNotFoundError, PaperlessForbiddenError):
            failed("DOCUMENT_UNAVAILABLE")
            return
        text = excerpt(
            document.content or "", settings.ai_max_characters, masking=settings.ai_mask
        ).text
        if not writable(document):
            failed("DOCUMENT_NOT_EDITABLE")
            return
        if not text:
            failed("DOCUMENT_WITHOUT_TEXT")
            return
        before = _read_before(owner_id, document_id)
        if before is not None:
            await self._read_new_fields(
                document, text, *before, (owner_id, round_id), request, registry
            )
            return
        asked = await asked_about(document, request, registry)
        no_type = request.types and document.document_type is None
        no_tag = request.tags and not document.tags
        if asked.nothing and not (no_type or no_tag):
            # Filled in since the round began.
            record(owner_id, round_id, document_id, Proposal())
            return
        async with self._ai.sending(
            "ai_filing", document_id=document_id, characters=len(text)
        ) as outcome:
            proposal: Proposal | None = Proposal()
            if not asked.nothing:
                proposal = reading.read(await provider.ask(
                    settings, reading.question(text, asked), reading.schema(asked)
                ), asked, text)
            if proposal is not None and (asked.types or asked.tags or no_type or no_tag):
                # Asked apart: offering to invent a name in the same question would turn a
                # small model away from those that exist.
                label = naming.read(await provider.ask(
                    settings, naming.reading_question(text, agreed.language),
                    naming.READING_SCHEMA,
                ), document_id, text)
                proposal = reading.checked(proposal, asked, label, text)
                no_type = no_type and proposal.document_type is None
                no_tag = no_tag and not proposal.tags
                if label is not None and (no_type or no_tag):
                    proposal.unnamed = label.model_copy(update={
                        "kind": label.kind if no_type else None,
                        "subject": label.subject if no_tag else None,
                    })
            outcome.answered = proposal is not None
        if proposal is None:
            failed(ErrorCode.AI_INVALID_ANSWER.value)
            return
        if proposal.document_type and proposal.document_type.id == document.document_type:
            proposal.document_type = None
        record(owner_id, round_id, document_id, proposal)

    async def _read_new_fields(
        self, document: Document, text: str, proposal: Proposal, choice: Choice,
        round_: tuple[int, str], request: FilingRequest, registry: MetadataRegistry,
    ) -> None:
        """Ask for the values of fields just created. The names and choices stay."""
        wanted = [item for item in proposal.new_fields if item in request.field_ids]
        fields = await _fields(_empty_fields(document, wanted), registry)
        found: Proposal | None = None
        if fields:
            about = reading.Asked(fields=fields)
            settings = self._ai.settings
            async with self._ai.sending(
                "ai_filing", document_id=document.id, characters=len(text)
            ) as outcome:
                found = reading.read(await provider.ask(
                    settings, reading.question(text, about), reading.schema(about)
                ), about, text)
                outcome.answered = found is not None
        new = found.fields if found else []
        known = {item.field_id for item in choice.values}
        record(
            *round_, document.id,
            proposal.model_copy(update={"fields": [*proposal.fields, *new], "new_fields": []}),
            choice=choice.model_copy(update={"values": [*choice.values, *(
                AcceptedValue(field_id=item.field_id, value=item.value)
                for item in new if item.field_id not in known
            )]}),
        )


# -------------------------------------------------------------------- reviewing


async def page(
    owner_id: int, status: FilingStatus, number: int, client: PaperlessClient
) -> FilingPage:
    with session_scope() as session:
        _owned(session, owner_id)
        condition = (FilingDocument.owner_id == owner_id) & (FilingDocument.status == status)
        total = session.scalar(
            select(func.count()).select_from(FilingDocument).where(condition)
        ) or 0
        rows = [
            (row.document_id, row.error_code, row.proposal_json, row.choice_json)
            for row in session.scalars(
                select(FilingDocument).where(condition).order_by(FilingDocument.position)
                .offset((number - 1) * PAGE_SIZE).limit(PAGE_SIZE)
            )
        ]
    found = await read_visible(client, [row[0] for row in rows]) if rows else {}
    items = []
    for document_id, error_code, proposal, choice in rows:
        document = found.get(document_id)
        items.append(FilingItem(
            document_id=document_id, title=document.title if document else None,
            status=status, error_code=error_code,
            current=Current(document_type=document.document_type, tag_ids=document.tags)
            if document else None,
            proposal=Proposal.model_validate_json(proposal) if proposal else Proposal(),
            choice=Choice.model_validate_json(choice) if choice else Choice(),
        ))
    return FilingPage(
        items=items, total=total, page_count=max(1, -(-total // PAGE_SIZE))
    )


async def check_choice(choice: Choice, registry: MetadataRegistry) -> None:
    """Only names that exist, and values their field accepts."""
    types = {item.id for item in await registry.all_document_types()}
    tags = {item.id for item in await registry.all_tags()}
    if (choice.document_type is not None and choice.document_type not in types) or (
        not set(choice.tag_ids) <= tags
    ):
        raise _refused("Choose names that exist in Paperless.")
    fields = {item.id: item for item in await registry.all_custom_fields()}
    for value in choice.values:
        definition = fields.get(value.field_id)
        if definition is None or definition.data_type not in EDITABLE_CUSTOM_TYPES:
            raise _refused("Choose existing custom fields of an editable type.")
        validate_custom_present(value.value, definition)


async def choose(
    owner_id: int, document_id: int, choice: Choice, registry: MetadataRegistry
) -> None:
    await check_choice(choice, registry)
    with session_scope() as session:
        _owned(session, owner_id).updated_at = utcnow()
        target = session.get(FilingDocument, (owner_id, document_id))
        if target is None or target.choice_json is None:
            raise NotFoundError("This document is not being filed.")
        target.choice_json = choice.model_dump_json()


def _operations(document: Document, choice: Choice, *, replace: bool) -> list[Operation]:
    """What the choice still changes, with the document as it is now."""
    operations: list[Operation] = []
    if choice.document_type is not None and (replace or document.document_type is None):
        operations.append(SetOperation(
            field=CoreFieldRef(name=CoreField.DOCUMENT_TYPE), value=choice.document_type
        ))
    missing = [item for item in choice.tag_ids if item not in document.tags]
    if missing:
        operations.append(TagOperation(
            operation="tags_delta", field=CoreFieldRef(name=CoreField.TAGS), add=missing
        ))
    empty = set(_empty_fields(document, [item.field_id for item in choice.values]))
    operations += [
        SetOperation(field=CustomFieldRef(field_id=item.field_id), value=item.value)
        for item in choice.values if replace or item.field_id in empty
    ]
    return operations


class _Kept:
    """Kept choices as preview rows, each worked out on the document as it is now."""

    export_id = None
    retry_of_job_id = None

    def __init__(
        self, choices: list[tuple[int, Choice]], client: PaperlessClient, *,
        replace: bool, model: str,
    ) -> None:
        self.choices, self.client, self.replace, self.ai_model = choices, client, replace, model
        self.fingerprint = fingerprint({"filing": model, "replace": replace, "documents": [
            [document_id, choice.model_dump(mode="json")] for document_id, choice in choices
        ]})

    async def preview_rows(
        self, fields: dict[int, CustomField]
    ) -> AsyncIterator[list[PreviewRow]]:
        for begin in range(0, len(self.choices), BATCH):
            batch = self.choices[begin:begin + BATCH]
            found = await read_visible(self.client, [item for item, _ in batch])
            rows = []
            for document_id, choice in batch:
                document = found.get(document_id)
                if document is None:
                    continue
                operations = _operations(document, choice, replace=self.replace)
                if not operations:
                    continue
                spec = Transformation(
                    targets=ExplicitTargets(document_ids=[document_id]), operations=operations
                )
                row = _row(document, spec, fields)
                if row.status != ResultStatus.UNCHANGED:
                    rows.append(row.model_copy(update={"document_spec": spec}))
            yield rows


async def preview(
    owner_id: int, model: str, client: PaperlessClient, registry: MetadataRegistry,
    previews: PreviewService,
) -> CreatedPreview:
    with session_scope() as session:
        request = FilingRequest.model_validate_json(_owned(session, owner_id).request_json)
        rows: list[Any] = list(session.execute(
            select(FilingDocument.document_id, FilingDocument.choice_json).where(
                FilingDocument.owner_id == owner_id, FilingDocument.status.in_(_READ),
                FilingDocument.choice_json.is_not(None),
            ).order_by(FilingDocument.position)
        ))
        if session.get_one(Filing, owner_id).source == FilingSource.ASSISTANT:
            model = "assistant"
    choices = [(item, Choice.model_validate_json(text)) for item, text in rows]
    source = _Kept(
        [(item, choice) for item, choice in choices if choice.kept and not choice.empty],
        client, replace=request.replace, model=model,
    )
    return await previews.create(None, client, registry, source=source, owner_id=owner_id)


def create_filing_job(request: ApplySuggestions, owner_id: int) -> int:
    """An ordinary Job. Its documents leave the round: from now on History follows them."""
    job_id = create_staged_job(request, owner_id, title="Documents filed", source_kind="ai")
    with session_scope() as session:
        session.execute(delete(FilingDocument).where(
            FilingDocument.owner_id == owner_id,
            FilingDocument.document_id.in_(
                select(JobTarget.document_id).where(JobTarget.job_id == job_id)
            ),
        ))
    return job_id
