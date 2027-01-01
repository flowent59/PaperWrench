"""Probable duplicate search and review.

Only ``trash`` writes, once a person has confirmed the group and named the copies.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any
from typing import Literal

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Query
from fastapi import Response
from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import model_validator
from sqlalchemy import and_
from sqlalchemy import case
from sqlalchemy import delete
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy.orm import Session

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.documents import build_query_params
from paperwrench.api.v1.jobs import engine
from paperwrench.api.v1.previews import no_cache
from paperwrench.db.base import utcnow
from paperwrench.db.models import DuplicateGroup
from paperwrench.db.models import DuplicateReview
from paperwrench.db.models import QualityScan
from paperwrench.db.models import QualityScanEntry
from paperwrench.db.session import get_db
from paperwrench.duplicates.disposal import Additions
from paperwrench.duplicates.disposal import DisposalMember
from paperwrench.duplicates.disposal import DisposalPlan
from paperwrench.duplicates.disposal import compare
from paperwrench.duplicates.disposal import information
from paperwrench.duplicates.disposal import suggest
from paperwrench.duplicates.engine import observed_values
from paperwrench.duplicates.model import MAX_GROUP
from paperwrench.duplicates.model import DuplicateSearch
from paperwrench.duplicates.model import GroupDetail
from paperwrench.duplicates.model import GroupMember
from paperwrench.duplicates.model import GroupPage
from paperwrench.duplicates.model import GroupReason
from paperwrench.duplicates.model import GroupReview
from paperwrench.duplicates.model import GroupSummary
from paperwrench.duplicates.model import NamedReference
from paperwrench.duplicates.model import ReviewInput
from paperwrench.duplicates.service import MEMBER
from paperwrench.duplicates.service import block_bucket
from paperwrench.duplicates.service import criteria_fingerprint
from paperwrench.duplicates.service import members_digest
from paperwrench.duplicates.service import validate_criteria
from paperwrench.duplicates.service import values_digest
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperWrenchError
from paperwrench.filters import DatasetPageRequest
from paperwrench.filters import build_catalog
from paperwrench.jobs.engine import JobEngine
from paperwrench.jobs.model import JobView
from paperwrench.jobs.store import job_view
from paperwrench.jobs.trash import move_copies_to_trash
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import Document
from paperwrench.paperless.models import MetadataKind
from paperwrench.paperless.mutations import revision
from paperwrench.scans import service as scans
from paperwrench.scans.model import ScanKind
from paperwrench.scans.model import ScanView

router = APIRouter(prefix="/duplicates", tags=["duplicates"], dependencies=[Depends(no_cache)])

GROUPS_PER_PAGE = 10
TITLES_SHOWN = 3


@router.post("/scans", response_model=ScanView, status_code=201)
async def start_search(
    search: DuplicateSearch,
    registry: MetadataRegistry = Depends(get_metadata_registry),
    db: Session = Depends(get_db),
    owner_id: int = Depends(get_owner_id),
) -> ScanView:
    """Replace the owner's search. Past decisions are kept."""
    validate_criteria(search.criteria, await build_catalog(registry))
    await build_query_params(
        DatasetPageRequest(**search.query.model_dump(exclude_none=True)), registry=registry
    )
    return scans.start(
        db, owner_id, ScanKind.DUPLICATES, 0, search.model_dump_json(),
        criteria_fingerprint(search.criteria),
    )


@router.get("/scans/{scan_id}/search", response_model=DuplicateSearch)
def read_search(
    scan_id: str, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> DuplicateSearch:
    row = scans.owned(db, scan_id, owner_id, ScanKind.DUPLICATES)
    return DuplicateSearch.model_validate_json(row.definition_json)


def _joined(scan: QualityScan) -> Any:
    return and_(
        DuplicateReview.owner_id == scan.owner_id,
        DuplicateReview.criteria_fingerprint == scan.fingerprint,
        DuplicateReview.group_key == DuplicateGroup.group_key,
    )


_STATE = case(
    (DuplicateReview.id.is_(None), "open"),
    (DuplicateReview.values_fingerprint != DuplicateGroup.values_fingerprint, "changed"),
    else_=DuplicateReview.decision,
)


def _review(state: Any, review: DuplicateReview | None) -> GroupReview:
    if review is None:
        return GroupReview(state="open")
    return GroupReview.model_validate({
        "state": state, "decision": review.decision,
        "reference_document_id": review.reference_document_id,
    })


def group_members(db: Session, scan_id: str, group_key: str, limit: int) -> list[int]:
    return list(db.scalars(
        select(QualityScanEntry.document_id)
        .where(
            QualityScanEntry.scan_id == scan_id,
            QualityScanEntry.bucket == MEMBER,
            QualityScanEntry.key == group_key,
        )
        .order_by(QualityScanEntry.document_id)
        .limit(limit)
    ))


@router.get("/scans/{scan_id}/groups", response_model=GroupPage)
async def list_groups(
    scan_id: str,
    page: int = Query(1, ge=1),
    state: Literal["todo", "duplicates", "not_duplicates", "all"] = "todo",
    client: PaperlessClient = Depends(get_paperless_client),
    db: Session = Depends(get_db),
    owner_id: int = Depends(get_owner_id),
) -> GroupPage:
    scan = scans.completed(db, scan_id, owner_id, ScanKind.DUPLICATES)
    base = (
        select(DuplicateGroup, _STATE.label("state"), DuplicateReview)
        .outerjoin(DuplicateReview, _joined(scan))
        .where(DuplicateGroup.scan_id == scan_id)
    )
    counted = base.with_only_columns(_STATE.label("state")).subquery()
    counts: dict[str, int] = {row[0]: row[1] for row in db.execute(
        select(counted.c.state, func.count()).group_by(counted.c.state)
    )}
    if state != "all":
        states = ["open", "changed"] if state == "todo" else [state]
        base = base.where(_STATE.in_(states))
        total = sum(counts.get(name, 0) for name in states)
    else:
        total = sum(counts.values())
    found = db.execute(
        base.order_by(DuplicateGroup.size, DuplicateGroup.group_key)
        .offset((page - 1) * GROUPS_PER_PAGE).limit(GROUPS_PER_PAGE)
    ).all()
    shown = {
        item.group_key: group_members(db, scan_id, item.group_key, TITLES_SHOWN)
        for item, _, _ in found
    }
    visible = await scans.read_visible(client, [i for ids in shown.values() for i in ids])
    return GroupPage(
        items=[
            GroupSummary(
                key=item.group_key, size=item.size, oversized=item.size > MAX_GROUP,
                titles=[
                    visible[i].title if i in visible else None for i in shown[item.group_key]
                ],
                review=_review(name, review),
            )
            for item, name, review in found
        ],
        page=page, page_size=GROUPS_PER_PAGE, total=total,
        page_count=(total + GROUPS_PER_PAGE - 1) // GROUPS_PER_PAGE, counts=counts,
    )


def _group(db: Session, scan: QualityScan, group_key: str) -> DuplicateGroup:
    row = db.get(DuplicateGroup, (scan.id, group_key))
    if row is None:
        raise NotFoundError("Duplicate group not found.")
    if row.size > MAX_GROUP:
        raise PaperWrenchError(
            "This group is too large to compare. Use narrower criteria.",
            status_code=422, code=ErrorCode.VALIDATION_ERROR,
        )
    return row


def _find_review(db: Session, scan: QualityScan, group_key: str) -> DuplicateReview | None:
    return db.scalar(select(DuplicateReview).where(
        DuplicateReview.owner_id == scan.owner_id,
        DuplicateReview.criteria_fingerprint == scan.fingerprint,
        DuplicateReview.group_key == group_key,
    ))


def _group_review(row: DuplicateGroup, review: DuplicateReview | None) -> GroupReview:
    if review is None:
        return GroupReview(state="open")
    same = review.values_fingerprint == row.values_fingerprint
    return _review(review.decision if same else "changed", review)


@router.get("/scans/{scan_id}/groups/{group_key}", response_model=GroupDetail)
async def compare_group(
    scan_id: str,
    group_key: str,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    db: Session = Depends(get_db),
    owner_id: int = Depends(get_owner_id),
) -> GroupDetail:
    """Read every member now, with this user's rights, for a side by side comparison."""
    scan = scans.completed(db, scan_id, owner_id, ScanKind.DUPLICATES)
    row = _group(db, scan, group_key)
    criteria = DuplicateSearch.model_validate_json(scan.definition_json).criteria
    validate_criteria(criteria, await build_catalog(registry))
    definitions = {field.id: field for field in await registry.all_custom_fields()}
    correspondents = {item.id: item.name for item in await registry.all_correspondents()}
    types = {item.id: item.name for item in await registry.all_document_types()}
    ids = group_members(db, scan_id, group_key, MAX_GROUP)
    visible = await scans.read_visible(client, ids, one_by_one=True)

    def named(names: dict[int, str], item: int | None) -> NamedReference | None:
        return None if item is None else NamedReference(id=item, name=names.get(item))

    members: list[GroupMember] = []
    for document_id in ids:
        document = visible.get(document_id)
        if document is None:
            members.append(GroupMember(document_id=document_id, available=False))
            continue
        members.append(GroupMember(
            document_id=document_id, available=True, title=document.title,
            original_file_name=document.original_file_name, added=document.added,
            correspondent=named(correspondents, document.correspondent),
            document_type=named(types, document.document_type),
            values={
                name: shown
                for name, (shown, _) in observed_values(document, criteria, definitions).items()
            },
            identical_to=sorted(document.identical_document_ids & (set(visible) - {document_id})),
        ))
    blocks: dict[tuple[str, str], list[int]] = defaultdict(list)
    buckets = {block_bucket(i): item for i, item in enumerate(criteria.combinations)}
    for bucket, key, document_id in db.execute(
        select(QualityScanEntry.bucket, QualityScanEntry.key, QualityScanEntry.document_id)
        .where(
            QualityScanEntry.scan_id == scan_id, QualityScanEntry.bucket.in_(buckets),
            QualityScanEntry.document_id.in_(ids),
        )
        .order_by(QualityScanEntry.bucket, QualityScanEntry.key, QualityScanEntry.document_id)
    ):
        blocks[bucket, key].append(document_id)
    current = members_digest({
        item: values_digest(document, criteria, definitions) for item, document in visible.items()
    })
    return GroupDetail(
        key=group_key, size=row.size, members=members,
        reasons=[
            GroupReason(combination=buckets[bucket], document_ids=found)
            for (bucket, _), found in blocks.items()
        ],
        review=_group_review(row, _find_review(db, scan, group_key)),
        outdated=current != row.values_fingerprint,
    )


@router.put("/scans/{scan_id}/groups/{group_key}/review", response_model=GroupReview)
def review_group(
    scan_id: str, group_key: str, data: ReviewInput,
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> GroupReview:
    """Remember a decision for these documents, these criteria and these values."""
    scan = scans.completed(db, scan_id, owner_id, ScanKind.DUPLICATES)
    row = _group(db, scan, group_key)
    if data.reference_document_id is not None and data.reference_document_id not in group_members(
        db, scan_id, group_key, MAX_GROUP
    ):
        raise PaperWrenchError(
            "The reference must be a member of the group.",
            status_code=422, code=ErrorCode.VALIDATION_ERROR,
        )
    review = _find_review(db, scan, group_key) or DuplicateReview(
        owner_id=owner_id, criteria_fingerprint=scan.fingerprint, group_key=group_key
    )
    review.values_fingerprint = row.values_fingerprint
    review.decision = data.decision
    review.reference_document_id = data.reference_document_id
    review.updated_at = utcnow()
    db.add(review)
    db.commit()
    return _group_review(row, review)


class ReviewedCopy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    document_id: int = Field(gt=0)
    #: What the person had in front of them.
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")


class TrashRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    keep: ReviewedCopy
    trash: list[ReviewedCopy] = Field(min_length=1, max_length=MAX_GROUP - 1)
    #: First write on the document kept what only the copies have.
    copy_missing: bool

    @model_validator(mode="after")
    def one_is_kept(self) -> TrashRequest:
        ids = [item.document_id for item in self.trash]
        if self.keep.document_id in ids or len(set(ids)) != len(ids):
            raise ValueError("Name each copy once, and never the document to keep.")
        return self


def _confirmed(
    db: Session, scan_id: str, group_key: str, owner_id: int
) -> tuple[DuplicateReview, list[int]]:
    """A group its owner called duplicates, with the values it still had at the scan."""
    scan = scans.completed(db, scan_id, owner_id, ScanKind.DUPLICATES)
    row = _group(db, scan, group_key)
    review = _find_review(db, scan, group_key)
    if review is None or _group_review(row, review).state != "duplicates":
        raise PaperWrenchError(
            "Confirm first that these documents are duplicates.",
            status_code=409, code=ErrorCode.CONFLICT,
        )
    return review, group_members(db, scan_id, group_key, MAX_GROUP)


async def _inbox(registry: MetadataRegistry) -> set[int]:
    """Tags that only say a document is new: no information to keep."""
    return {tag.id for tag in await registry.all_tags() if tag.is_inbox_tag}


@router.get("/scans/{scan_id}/groups/{group_key}/trash", response_model=DisposalPlan)
async def prepare_trash(
    scan_id: str,
    group_key: str,
    keep: int | None = Query(None, gt=0),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    db: Session = Depends(get_db),
    owner_id: int = Depends(get_owner_id),
) -> DisposalPlan:
    """Which copy to keep and what only the others have. Writes nothing."""
    review, ids = _confirmed(db, scan_id, group_key, owner_id)
    visible = await scans.read_visible(client, ids, one_by_one=True)
    documents = [item for item in visible.values() if item.deleted_at is None]
    if not documents:
        raise NotFoundError("None of these documents is available any more.")
    inbox = await _inbox(registry)
    suggested, reason = suggest(documents, inbox)
    chosen = keep or review.reference_document_id
    if chosen is not None and any(item.id == chosen for item in documents):
        suggested, reason = chosen, "chosen"
    definitions = {item.id: item for item in await registry.all_custom_fields()}
    kept = next(item for item in documents if item.id == suggested)
    extras, _ = compare(
        kept, [item for item in documents if item is not kept], definitions, inbox
    )
    rights = await client.deletion_rights()
    return DisposalPlan(
        keep=suggested, reason=reason, can_delete=rights.can_delete is not False,
        members=[
            DisposalMember(
                document_id=item.id, title=item.title, revision=revision(item),
                information=information(item, inbox), shared=rights.shared(item),
                extras=extras.get(item.id, []),
            )
            for item in documents
        ],
    )


@router.post("/scans/{scan_id}/groups/{group_key}/trash", response_model=JobView, status_code=201)
async def trash_copies(
    scan_id: str,
    group_key: str,
    body: TrashRequest,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    worker: JobEngine = Depends(engine),
    db: Session = Depends(get_db),
    owner_id: int = Depends(get_owner_id),
) -> JobView:
    """Keep one document of a confirmed group and move the named copies to the trash."""
    review, ids = _confirmed(db, scan_id, group_key, owner_id)
    if not {body.keep.document_id, *(item.document_id for item in body.trash)} <= set(ids):
        raise PaperWrenchError(
            "Every document must be a member of the group.",
            status_code=422, code=ErrorCode.VALIDATION_ERROR,
        )
    review.reference_document_id = body.keep.document_id
    review.updated_at = utcnow()
    # Released before the requests to Paperless: the Job needs the writer lock.
    db.commit()
    additions = None
    if body.copy_missing:
        await registry.refresh(MetadataKind.TAG)
        await registry.refresh(MetadataKind.CUSTOM_FIELD)
        definitions = {item.id: item for item in await registry.all_custom_fields()}
        inbox = await _inbox(registry)

        def additions(kept: Document, copies: list[Document]) -> Additions:
            return compare(kept, copies, definitions, inbox)[1]

    job_id = await move_copies_to_trash(
        (body.keep.document_id, body.keep.revision),
        [(item.document_id, item.revision) for item in body.trash],
        additions, client, registry, worker, owner_id,
    )
    return job_view(job_id, owner_id)


@router.delete("/scans/{scan_id}/groups/{group_key}/review", status_code=204)
def reopen_group(
    scan_id: str, group_key: str,
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> Response:
    scan = scans.completed(db, scan_id, owner_id, ScanKind.DUPLICATES)
    db.execute(delete(DuplicateReview).where(
        DuplicateReview.owner_id == owner_id,
        DuplicateReview.criteria_fingerprint == scan.fingerprint,
        DuplicateReview.group_key == group_key,
    ))
    db.commit()
    return Response(status_code=204)
