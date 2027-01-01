"""Look at the base, read a varied sample, propose names, and create the chosen ones."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from itertools import zip_longest

from paperwrench.cleanup.names import close_names
from paperwrench.config import Settings
from paperwrench.db.models import OrganizationDraft
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperlessForbiddenError
from paperwrench.errors import PaperWrenchError
from paperwrench.logging import get_logger
from paperwrench.organization import plan
from paperwrench.organization import reading
from paperwrench.organization.model import MAX_SAMPLE
from paperwrench.organization.model import Agreed
from paperwrench.organization.model import CreateRequest
from paperwrench.organization.model import Creation
from paperwrench.organization.model import CreationResult
from paperwrench.organization.model import CreationStatus
from paperwrench.organization.model import Draft
from paperwrench.organization.model import ItemKind
from paperwrench.organization.model import NewItem
from paperwrench.organization.model import Overview
from paperwrench.organization.model import Proposal
from paperwrench.organization.model import ProposalRequest
from paperwrench.organization.model import Reading
from paperwrench.organization.model import Sample
from paperwrench.organization.model import SampleItem
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessValidationError
from paperwrench.paperless.models import CustomFieldDataType
from paperwrench.paperless.models import Document
from paperwrench.paperless.models import MetadataKind
from paperwrench.scans.service import read_visible
from paperwrench.suggestions import provider
from paperwrench.suggestions.answer import parse
from paperwrench.suggestions.service import SuggestionService
from paperwrench.suggestions.text import Excerpt
from paperwrench.suggestions.text import excerpt

logger = get_logger(__name__)

#: What a document is shows on its first lines: a short text keeps a small model quick.
MAX_CHARACTERS = 2000
PAGE = 100
#: Pages spread over the whole base to choose the sample from.
MAX_PAGES = 10
#: Labels of one kind sent to be grouped.
MAX_LABELS = 80
REFERENCES = (MetadataKind.TAG, MetadataKind.CORRESPONDENT, MetadataKind.DOCUMENT_TYPE)


async def overview(client: PaperlessClient) -> Overview:
    items = {kind: await client.list_reference_items(kind) for kind in REFERENCES}
    return Overview(
        documents=await client.count_documents(),
        without_type=await client.count_documents(params={"document_type__isnull": "true"}),
        tags_used_once=sum(
            item.document_count == 1 and not item.is_inbox_tag
            for item in items[MetadataKind.TAG]
        ),
        close_names=sum(
            len(close_names({item.id: item.name for item in found})) for found in items.values()
        ),
    )


def spread(count: int, wanted: int) -> list[int]:
    """``wanted`` positions evenly spaced over ``count``, first and last included."""
    if count <= wanted:
        return list(range(count))
    if wanted < 2:
        return list(range(wanted))
    return sorted({round(index * (count - 1) / (wanted - 1)) for index in range(wanted)})


def varied(documents: Iterable[Document], wanted: int) -> list[int]:
    """One document of each type and correspondent in turn, so that none hides the others."""
    groups: dict[tuple[int | None, int | None], list[int]] = defaultdict(list)
    for document in documents:
        groups[(document.document_type, document.correspondent)].append(document.id)
    turns = zip_longest(
        *([ids[position] for position in spread(len(ids), wanted)] for ids in groups.values())
    )
    return [item for turn in turns for item in turn if item is not None][:wanted]


def _excerpt(document: Document, settings: Settings) -> Excerpt:
    return excerpt(
        document.content or "", min(MAX_CHARACTERS, settings.ai_max_characters),
        masking=settings.ai_mask,
    )


class OrganizationService:
    def __init__(self, ai: SuggestionService) -> None:
        self._ai = ai

    async def sample(self, client: PaperlessClient) -> Sample:
        """Choose documents and show what would be sent. Nothing leaves here."""
        status = self._ai.status()
        settings = self._ai.require_agreed(status.host or "", status.model or "")
        # One request is kept for the proposal itself.
        wanted = min(MAX_SAMPLE, status.remaining_today - 1)
        if wanted < 1:
            raise PaperWrenchError(
                "The daily AI limit is reached.", status_code=429, code=ErrorCode.AI_DAILY_LIMIT
            )
        order = {"ordering": "created"}
        first = await client.list_documents(params=order, page_size=PAGE)
        found = {document.id: document for document in first.results}
        for index in spread(-(-first.count // PAGE), MAX_PAGES)[1:]:
            page = await client.list_documents(params=order, page=index + 1, page_size=PAGE)
            found.update((document.id, document) for document in page.results)
        # Some have no text: a few more are read than needed.
        chosen = varied(found.values(), wanted + wanted // 3)
        readable = await read_visible(client, chosen, text=True)
        items: list[SampleItem] = []
        for document in readable.values():
            sent = _excerpt(document, settings)
            if sent.text and len(items) < wanted:
                items.append(SampleItem(
                    document_id=document.id, title=document.title, text=sent.text,
                    shortened=sent.shortened, masked=sent.masked,
                ))
        return Sample(total=first.count, items=items)

    async def read(self, document_id: int, agreed: Agreed, client: PaperlessClient) -> Reading:
        """Send one document, after the caller agreed to this provider and model."""
        settings = self._ai.require_agreed(agreed.host, agreed.model)
        text = _excerpt(await client.get_document(document_id), settings).text
        if not text:
            raise PaperWrenchError(
                "This document has no text.", status_code=409, code=ErrorCode.AI_INVALID_ANSWER
            )
        async with self._ai.sending(
            "ai_reading", document_id=document_id, characters=len(text)
        ) as outcome:
            content = await provider.ask(
                settings, reading.reading_question(text, agreed.language),
                reading.READING_SCHEMA,
            )
            result = reading.read(content, document_id, text)
            if result is None:
                raise PaperWrenchError(
                    "The AI answer is not usable.", status_code=502,
                    code=ErrorCode.AI_INVALID_ANSWER,
                )
            outcome.answered = True
        return result

    async def propose(
        self, request: ProposalRequest, client: PaperlessClient
    ) -> Proposal:
        """Group the labels. Without a usable answer, close spellings are still grouped."""
        settings = self._ai.require_agreed(request.host, request.model)
        known = await existing_names(client)
        groups = plan.collect(request.readings)
        labels = {
            name: [
                group.name for group in sorted(
                    groups[kind], key=lambda item: -len(item.documents)
                )[:MAX_LABELS]
            ]
            for name, kind in zip(reading.GROUPS, ItemKind, strict=True)
        }
        if any(len(names) > 1 for names in labels.values()):
            existing = {
                name: [item.name for item in known[kind]][:MAX_LABELS]
                for name, kind in zip(reading.GROUPS, ItemKind, strict=True)
            }
            async with self._ai.sending(
                "ai_grouping", labels=sum(map(len, labels.values()))
            ) as outcome:
                content = await provider.ask(
                    settings,
                    reading.grouping_question(labels, existing, request.language),
                    reading.GROUPING_SCHEMA,
                )
                answer = parse(content)
                outcome.answered = answer is not None
            for name, kind in zip(reading.GROUPS, ItemKind, strict=True):
                groups[kind] = plan.merge(groups[kind], (answer or {}).get(name), known[kind])
        return Proposal(items=plan.build(groups, known, len(request.readings)))


async def existing_names(client: PaperlessClient) -> dict[ItemKind, list[plan.Known]]:
    """Read now, not from the cache: creating twice is worse than one more request."""
    return {
        ItemKind.TYPE: [
            plan.Known(item.id, item.name)
            for item in await client.list_reference_items(MetadataKind.DOCUMENT_TYPE)
        ],
        ItemKind.TAG: [
            plan.Known(item.id, item.name)
            for item in await client.list_reference_items(MetadataKind.TAG)
        ],
        ItemKind.FIELD: [
            plan.Known(item.id, item.name, item.data_type)
            for item in await client.list_custom_fields()
        ],
    }


async def _create(item: NewItem, client: PaperlessClient) -> CreationStatus:
    try:
        if item.kind is ItemKind.FIELD:
            await client.create_custom_field(
                item.name, CustomFieldDataType(item.data_type or "string")
            )
        else:
            await client.create_reference_item(MetadataKind(item.kind.value), item.name)
    except PaperlessForbiddenError:
        return CreationStatus.FORBIDDEN
    except PaperlessValidationError:
        return CreationStatus.REFUSED
    except PaperWrenchError as exc:
        logger.warning("organization_create_failed", kind=item.kind.value, code=exc.code)
        return CreationStatus.UNKNOWN
    return CreationStatus.CREATED


async def create(
    request: CreateRequest, client: PaperlessClient, registry: MetadataRegistry
) -> CreationResult:
    """Create what is missing. Asking twice creates nothing twice."""
    names = {
        kind: {item.name.casefold() for item in items}
        for kind, items in (await existing_names(client)).items()
    }
    results: list[Creation] = []
    lost = False
    for item in request.items:
        if item.name.casefold() in names[item.kind]:
            status = CreationStatus.EXISTS
        elif lost:
            # Paperless no longer answers: insisting would only make the user wait.
            status = CreationStatus.UNKNOWN
        else:
            status = await _create(item, client)
            lost = status is CreationStatus.UNKNOWN
            if status is CreationStatus.CREATED:
                names[item.kind].add(item.name.casefold())
        results.append(Creation(kind=item.kind, name=item.name, status=status))
    await registry.refresh()
    logger.info("organization_created", created=sum(
        item.status is CreationStatus.CREATED for item in results
    ), asked=len(results))
    return CreationResult(items=results)


def load_draft(owner_id: int) -> Draft | None:
    with session_scope() as db:
        row = db.get(OrganizationDraft, owner_id)
        return Draft.model_validate_json(row.data_json) if row else None


def save_draft(owner_id: int, draft: Draft) -> None:
    with session_scope() as db:
        db.merge(OrganizationDraft(owner_id=owner_id, data_json=draft.model_dump_json()))


def delete_draft(owner_id: int) -> None:
    with session_scope() as db:
        row = db.get(OrganizationDraft, owner_id)
        if row is not None:
            db.delete(row)
