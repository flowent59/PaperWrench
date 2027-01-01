"""Proposals written by an assistant, for a person to review like any other (ADR-0037)."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from sqlalchemy import func
from sqlalchemy import select

from paperwrench.db.base import utcnow
from paperwrench.db.models import Filing
from paperwrench.db.models import FilingDocument
from paperwrench.db.session import session_scope
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.filing import service
from paperwrench.filing.model import MAX_DOCUMENTS
from paperwrench.filing.model import FieldHint
from paperwrench.filing.model import FilingRequest
from paperwrench.filing.model import FilingSource
from paperwrench.filing.model import FilingStatus
from paperwrench.filing.model import Hint
from paperwrench.filing.model import Proposal
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessValidationError
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.paperless.value_validation import EDITABLE_CUSTOM_TYPES
from paperwrench.scans.service import read_visible
from paperwrench.suggestions import answer
from paperwrench.suggestions.model import MAX_FIELDS
from paperwrench.transformations.model import ExplicitTargets

#: Documents of one call. An assistant calls again for the next ones.
MAX_BATCH = 50


class ProposedDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document_id: int = Field(gt=0)
    document_type: str | None = Field(
        default=None, max_length=300, description="Name of an existing document type."
    )
    tags: list[str] = Field(
        default_factory=list, max_length=20, description="Names of existing tags to add."
    )
    fields: dict[str, str] = Field(
        default_factory=dict,
        description="Existing custom field name to value. Dates as YYYY-MM-DD, amounts such as "
        "EUR84.20, a choice by its label.",
    )
    passage: str | None = Field(
        default=None, max_length=300,
        description="A short passage of the document, copied word for word, that supports this.",
    )


class Refused(BaseModel):
    document_id: int
    reason: str


class Deposited(BaseModel):
    accepted: int
    refused: list[Refused]
    next_step: str = (
        "Nothing has changed in Paperless. The person must review these proposals in "
        "PaperWrench, on the page /filing."
    )


class _Wrong(Exception):
    """One proposal cannot be kept. The message goes back to the assistant."""


def _named(name: str, known: dict[str, int], what: str) -> int:
    found = known.get(answer.plain(name))
    if found is None:
        raise _Wrong(f"No single {what} is named {name!r}. Use list_names.")
    return found


def _by_name(items: Any) -> dict[str, Any]:
    """Names that read the same as another one are left out: they cannot be told apart."""
    found: dict[str, Any] = {}
    twice = set()
    for item in items:
        key = answer.plain(item.name)
        (twice.add(key) if key in found else found.update({key: item}))
    return {key: item for key, item in found.items() if key not in twice}


def _proposal(
    item: ProposedDocument, document: Document | None,
    types: dict[str, int], tags: dict[str, int], fields: dict[str, CustomField],
) -> Proposal:
    if document is None:
        raise _Wrong("This document does not exist or is not visible to this account.")
    if not service.writable(document):
        raise _Wrong("This account may not change this document.")
    text = document.content or ""
    passage = item.passage or ""
    if not answer.quoted(passage, answer.plain(text)):
        passage = ""
    values: list[FieldHint] = []
    for name, raw in item.fields.items():
        field = fields.get(answer.plain(name))
        if field is None or field.data_type not in EDITABLE_CUSTOM_TYPES:
            raise _Wrong(f"No single editable field is named {name!r}. Use list_names.")
        try:
            value = answer.convert(raw, field)
        except (ValueError, KeyError, PaperlessValidationError) as exc:
            raise _Wrong(f"{raw!r} is not a {field.data_type} value for {name!r}.") from exc
        values.append(FieldHint(
            field_id=field.id, value=value, evidence="",
            # The person sees it. The assistant is not told what the text holds.
            doubtful=field.data_type in answer.MUST_BE_READ
            and not answer.literal(value, raw, text, field),
        ))
    if len({value.field_id for value in values}) != len(values):
        raise _Wrong("A field is named twice.")
    proposal = Proposal(
        document_type=Hint(
            id=_named(item.document_type, types, "document type"), evidence=passage
        ) if item.document_type else None,
        tags=[
            Hint(id=tag, evidence="") for tag in
            dict.fromkeys(_named(name, tags, "tag") for name in item.tags)
        ],
        fields=values,
    )
    if proposal.empty:
        raise _Wrong("Nothing is proposed for this document.")
    return proposal


async def deposit(
    items: list[ProposedDocument], owner_id: int, client: PaperlessClient,
    registry: MetadataRegistry,
) -> Deposited:
    """Add to the round of this assistant. Never touches the one of the person."""
    types = {key: item.id for key, item in _by_name(await registry.all_document_types()).items()}
    tags = {key: item.id for key, item in _by_name(await registry.all_tags()).items()}
    fields: dict[str, CustomField] = _by_name(await registry.all_custom_fields())
    found = await read_visible(client, [item.document_id for item in items], text=True)
    accepted: dict[int, Proposal] = {}
    refused: list[Refused] = []
    for item in items:
        try:
            accepted[item.document_id] = _proposal(
                item, found.get(item.document_id), types, tags, fields
            )
        except _Wrong as wrong:
            refused.append(Refused(document_id=item.document_id, reason=str(wrong)))
    if accepted:
        _keep(owner_id, accepted)
    return Deposited(accepted=len(accepted), refused=refused)


def _keep(owner_id: int, accepted: dict[int, Proposal]) -> None:
    current = service.view(owner_id)
    busy = current is not None and (
        current.waiting + current.proposed + current.unsure + current.failed > 0
    )
    asked = {value.field_id for proposal in accepted.values() for value in proposal.fields}
    if current is not None and busy:
        if current.source is not FilingSource.ASSISTANT:
            raise PaperWrenchError(
                "The person is already filing documents in PaperWrench. They must finish or "
                "drop that first.", status_code=409, code=ErrorCode.CONFLICT,
            )
        asked |= set(current.field_ids)
    if len(asked) > MAX_FIELDS:
        raise PaperWrenchError(
            f"One review covers at most {MAX_FIELDS} different fields.",
            status_code=422, code=ErrorCode.VALIDATION_ERROR,
        )
    request = FilingRequest(
        targets=ExplicitTargets(document_ids=list(accepted)), field_ids=sorted(asked)
    )
    if not busy:
        service.store_round(owner_id, request, [], FilingSource.ASSISTANT)
    with session_scope() as session:
        row = session.get_one(Filing, owner_id)
        row.request_json, row.updated_at = request.model_dump_json(), utcnow()
        last, count = session.execute(
            select(func.max(FilingDocument.position), func.count())
            .where(FilingDocument.owner_id == owner_id)
        ).one()
        if count + len(accepted) > MAX_DOCUMENTS:
            raise PaperWrenchError(
                f"At most {MAX_DOCUMENTS} documents can wait for a review.",
                status_code=409, code=ErrorCode.CONFLICT,
            )
        for position, (document_id, proposal) in enumerate(
            accepted.items(), start=0 if last is None else last + 1
        ):
            choice = service.first_choice(proposal)
            sure = choice.document_type or choice.tag_ids or choice.values
            session.merge(FilingDocument(
                owner_id=owner_id, document_id=document_id, position=position,
                status=(FilingStatus.PROPOSED if sure else FilingStatus.UNSURE).value,
                error_code=None,
                proposal_json=proposal.model_dump_json(),
                choice_json=choice.model_dump_json(),
            ))
