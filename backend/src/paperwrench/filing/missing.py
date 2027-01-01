"""Names that no existing type, tag or field gave: grouped, then created once accepted."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select

from paperwrench.db.base import utcnow
from paperwrench.db.models import Filing
from paperwrench.db.models import FilingDocument
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.filing.model import AcceptedName
from paperwrench.filing.model import Choice
from paperwrench.filing.model import Example
from paperwrench.filing.model import FilingRequest
from paperwrench.filing.model import FilingStatus
from paperwrench.filing.model import Hint
from paperwrench.filing.model import MissingName
from paperwrench.filing.model import Proposal
from paperwrench.organization import plan
from paperwrench.organization.model import CreateRequest
from paperwrench.organization.model import CreationResult
from paperwrench.organization.model import CreationStatus
from paperwrench.organization.model import ItemKind
from paperwrench.organization.model import NewItem
from paperwrench.organization.service import create
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.value_validation import EDITABLE_CUSTOM_TYPES
from paperwrench.scans.service import read_visible
from paperwrench.suggestions.model import MAX_FIELDS

EXAMPLES = 3


@dataclass(frozen=True)
class _Round:
    id: str
    request: FilingRequest
    groups: dict[ItemKind, list[plan.Group]]


def _round(owner_id: int) -> _Round | None:
    """The labels of documents that still lack a name, closest spellings together."""
    with session_scope() as session:
        filing = session.get(Filing, owner_id)
        if filing is None:
            return None
        readings = []
        for row in session.scalars(select(FilingDocument).where(
            FilingDocument.owner_id == owner_id, FilingDocument.proposal_json.is_not(None),
            FilingDocument.status.in_((FilingStatus.PROPOSED, FilingStatus.UNSURE)),
        ).order_by(FilingDocument.position)):
            unnamed = Proposal.model_validate_json(row.proposal_json or "").unnamed
            choice = Choice.model_validate_json(row.choice_json or "{}")
            if unnamed is None or not choice.kept:
                continue
            readings.append(unnamed.model_copy(update={
                # Chosen by hand since.
                "kind": None if choice.document_type else unnamed.kind,
                "subject": None if choice.tag_ids else unnamed.subject,
            }))
        return _Round(
            filing.round_id, FilingRequest.model_validate_json(filing.request_json),
            plan.collect(readings),
        )


async def _known(registry: MetadataRegistry) -> dict[ItemKind, dict[str, plan.Known]]:
    found = {
        ItemKind.TYPE: [plan.Known(x.id, x.name) for x in await registry.all_document_types()],
        ItemKind.TAG: [plan.Known(x.id, x.name) for x in await registry.all_tags()],
        ItemKind.FIELD: [
            plan.Known(x.id, x.name, x.data_type) for x in await registry.all_custom_fields()
        ],
    }
    return {
        kind: {plan.same_name(item.name): item for item in reversed(items)}
        for kind, items in found.items()
    }


async def missing(
    owner_id: int, client: PaperlessClient, registry: MetadataRegistry
) -> list[MissingName]:
    round_ = _round(owner_id)
    if round_ is None or not any(round_.groups.values()):
        return []
    known = await _known(registry)
    found: list[tuple[MissingName, list[int]]] = []
    types: set[str] = set()
    for kind in ItemKind:
        chosen = []
        for group in sorted(round_.groups[kind], key=lambda item: -len(item.documents)):
            key = plan.same_name(group.name)
            existing = known[kind].get(key)
            if (
                (existing is None and plan.says_nothing(group.name))
                # A field Paperless has was left out by the person, or read already.
                or (existing is not None and kind is ItemKind.FIELD)
                # What one document alone mentions is a detail, not a field.
                or (kind is ItemKind.FIELD and len(group.documents) < 2)
                # A tag that repeats the type sorts nothing.
                or (kind is ItemKind.TAG and key in types)
            ):
                continue
            if kind is ItemKind.TYPE:
                types.add(key)
            chosen.append((MissingName(
                kind=kind, name=group.name, existing_id=existing.id if existing else None,
                data_type=group.formats.most_common(1)[0][0].data_type.value
                if kind is ItemKind.FIELD else None,
                documents=len(group.documents),
            ), sorted(group.documents)[:EXAMPLES]))
        found += chosen[:plan.LIMITS[kind]]
    titles = await read_visible(client, list({item for _, ids in found for item in ids}))
    for item, ids in found:
        item.examples = [
            Example(document_id=one, title=titles[one].title) for one in ids if one in titles
        ]
    return [item for item, _ in found]


async def accept(
    items: list[AcceptedName], owner_id: int, client: PaperlessClient, registry: MetadataRegistry
) -> CreationResult:
    """Create the names, then propose them to the documents that called for them."""
    round_ = _round(owner_id)
    if round_ is None:
        raise PaperWrenchError("Nothing is being filed.", status_code=404, code=ErrorCode.NOT_FOUND)
    documents: list[tuple[AcceptedName, plan.Group]] = []
    for item in items:
        group = next((x for x in round_.groups[item.kind] if x.name == item.proposed), None)
        if group is None:
            raise PaperWrenchError(
                "These proposals have changed. Look at them again.", status_code=409,
                code=ErrorCode.CONFLICT,
            )
        documents.append((item, group))
    # Two proposals renamed the same way are one name.
    new = {(item.kind, item.name.casefold()): NewItem(
        kind=item.kind, name=item.name,
        data_type=item.data_type or "string" if item.kind is ItemKind.FIELD else None,
    ) for item in items}
    fields = sum(kind is ItemKind.FIELD for kind, _ in new)
    if len(round_.request.field_ids) + fields > MAX_FIELDS:
        raise PaperWrenchError(
            f"A round covers at most {MAX_FIELDS} fields.", status_code=422,
            code=ErrorCode.VALIDATION_ERROR,
        )
    result = await create(CreateRequest(items=list(new.values())), client, registry)
    usable = {
        (item.kind, item.name.casefold()) for item in result.items
        if item.status in {CreationStatus.CREATED, CreationStatus.EXISTS}
    }
    ids = {
        ItemKind.TYPE: {x.name.casefold(): x.id for x in await registry.all_document_types()},
        ItemKind.TAG: {x.name.casefold(): x.id for x in await registry.all_tags()},
        ItemKind.FIELD: {
            x.name.casefold(): x.id for x in await registry.all_custom_fields()
            if x.data_type in EDITABLE_CUSTOM_TYPES and x.data_type != "boolean"
        },
    }
    with session_scope() as session:
        filing = session.get(Filing, owner_id)
        if filing is None or filing.round_id != round_.id:
            return result
        request = FilingRequest.model_validate_json(filing.request_json)
        for item, group in documents:
            key = item.name.casefold()
            named = ids[item.kind].get(key)
            if named is None or (item.kind, key) not in usable:
                continue
            if item.kind is ItemKind.FIELD and named not in request.field_ids:
                request.field_ids.append(named)
            for document_id in group.documents:
                row = session.get(FilingDocument, (owner_id, document_id))
                if row is not None:
                    _give(row, item.kind, named, set(group.labels))
        filing.request_json, filing.updated_at = request.model_dump_json(), utcnow()
    return result


def _give(row: FilingDocument, kind: ItemKind, named: int, labels: set[str]) -> None:
    proposal = Proposal.model_validate_json(row.proposal_json or "{}")
    choice = Choice.model_validate_json(row.choice_json or "{}")
    label = proposal.unnamed
    if label is not None:
        # Answered: it must not come back under the word the model used.
        proposal.unnamed = label.model_copy(update=(
            {"kind": None} if kind is ItemKind.TYPE else
            {"subject": None} if kind is ItemKind.TAG else
            {"details": [item for item in label.details if item.name not in labels]}
        ))
    if kind is ItemKind.TYPE:
        proposal.document_type = Hint(id=named, evidence="")
        choice.document_type = named
    elif kind is ItemKind.TAG:
        if named not in choice.tag_ids:
            proposal.tags.append(Hint(id=named, evidence=""))
            choice.tag_ids.append(named)
    elif named not in proposal.new_fields:
        proposal.new_fields.append(named)
    if proposal.new_fields:
        # Its value is still to be read. Names and choices are kept meanwhile.
        row.status = FilingStatus.WAITING.value
    elif not proposal.empty:
        row.status = FilingStatus.PROPOSED.value
    row.proposal_json, row.choice_json = proposal.model_dump_json(), choice.model_dump_json()
