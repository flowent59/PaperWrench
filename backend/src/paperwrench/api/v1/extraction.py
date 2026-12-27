"""Private extraction templates and read-only tests on a small sample.

Applying a template is an ordinary transformation: preview, Job, rollback.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated
from typing import Literal

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Response
from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import StringConstraints
from pydantic import ValidationError
from pydantic import model_validator
from sqlalchemy import select
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.documents import build_query_params
from paperwrench.api.v1.previews import no_cache
from paperwrench.db.base import utcnow
from paperwrench.db.models import ExtractionTemplate
from paperwrench.db.session import get_db
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperlessForbiddenError
from paperwrench.errors import PaperWrenchError
from paperwrench.extraction import extract
from paperwrench.extraction.model import ExtractionErrorCode
from paperwrench.extraction.model import ExtractionOutcome
from paperwrench.extraction.model import ExtractionStatus
from paperwrench.filters.model import DatasetPageRequest
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessNotFoundError
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.transformations import evaluate
from paperwrench.transformations import validate
from paperwrench.transformations.model import ExplicitTargets
from paperwrench.transformations.model import ExtractOperation
from paperwrench.transformations.model import ProposedChange
from paperwrench.transformations.model import Targets
from paperwrench.transformations.model import Transformation

router = APIRouter(prefix="/extraction", tags=["extraction"], dependencies=[Depends(no_cache)])

SAMPLE_SIZE = 10
#: Characters shown on each side of a match, enough to recognise the line.
CONTEXT = 40


class TemplateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""
    operation: ExtractOperation

    @model_validator(mode="after")
    def without_origin(self) -> TemplateInput:
        if self.operation.origin is not None:
            raise ValueError("A template cannot come from another template.")
        return self


class TemplateUpdate(TemplateInput):
    expected_revision: int = Field(ge=1)


class TemplateView(TemplateInput):
    id: int
    revision: int
    updated_at: datetime


class SampleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    targets: Targets
    operation: ExtractOperation


class SampleMatch(BaseModel):
    before: str
    text: str
    after: str
    value: str | int | None
    error: ExtractionErrorCode | None


class SampleDocument(BaseModel):
    document_id: int
    title: str | None = None
    status: ExtractionStatus | Literal["no_text", "unavailable"]
    error: ExtractionErrorCode | None = None
    matches: list[SampleMatch] = Field(default_factory=list)
    truncated: bool = False
    #: What a preview would propose for this document.
    change: ProposedChange | None = None


class SampleResult(BaseModel):
    #: Size of the whole selection, of which ``items`` is the start.
    total: int
    items: list[SampleDocument]


def _view(row: ExtractionTemplate) -> TemplateView:
    return TemplateView(
        id=row.id, name=row.name, description=row.description,
        operation=ExtractOperation.model_validate_json(row.operation_json),
        revision=row.revision, updated_at=row.updated_at,
    )


def _owned(db: Session, template_id: int, owner_id: int) -> ExtractionTemplate:
    row = db.get(ExtractionTemplate, template_id)
    if row is None or row.owner_id != owner_id:
        raise NotFoundError("Extraction template not found.")
    return row


def _duplicate_name() -> PaperWrenchError:
    return PaperWrenchError(
        "An extraction template with this name already exists.",
        status_code=409, code=ErrorCode.CONFLICT,
    )


async def _check(
    operation: ExtractOperation, registry: MetadataRegistry
) -> dict[int, CustomField]:
    definitions = {field.id: field for field in await registry.all_custom_fields()}
    spec = Transformation(targets=ExplicitTargets(document_ids=[1]), operations=[operation])
    if issues := validate(spec, definitions):
        raise PaperWrenchError(
            "Extraction is invalid.", status_code=422, code=ErrorCode.VALIDATION_ERROR,
            details={"issues": [issue.model_dump() for issue in issues]},
        )
    return definitions


@router.get("/templates", response_model=list[TemplateView])
def list_templates(
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> list[TemplateView]:
    return [_view(row) for row in db.scalars(
        select(ExtractionTemplate)
        .where(ExtractionTemplate.owner_id == owner_id)
        .order_by(ExtractionTemplate.name)
    )]


@router.post("/templates", response_model=TemplateView, status_code=201)
async def create_template(
    data: TemplateInput, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> TemplateView:
    await _check(data.operation, registry)
    row = ExtractionTemplate(
        owner_id=owner_id, name=data.name, description=data.description,
        operation_json=data.operation.model_dump_json(), revision=1,
    )
    db.add(row)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise _duplicate_name() from exc
    return _view(row)


@router.put("/templates/{template_id}", response_model=TemplateView)
async def update_template(
    template_id: int, data: TemplateUpdate,
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> TemplateView:
    row = _owned(db, template_id, owner_id)
    await _check(data.operation, registry)
    try:
        changed = db.execute(
            update(ExtractionTemplate)
            .where(
                ExtractionTemplate.id == template_id,
                ExtractionTemplate.owner_id == owner_id,
                ExtractionTemplate.revision == data.expected_revision,
            )
            .values(
                name=data.name, description=data.description,
                operation_json=data.operation.model_dump_json(),
                revision=data.expected_revision + 1, updated_at=utcnow(),
            )
            .returning(ExtractionTemplate.id)
        ).scalar_one_or_none()
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise _duplicate_name() from exc
    if changed is None:
        raise PaperWrenchError(
            "Extraction template changed since it was loaded.",
            status_code=409, code=ErrorCode.CONFLICT,
        )
    db.refresh(row)
    return _view(row)


@router.delete("/templates/{template_id}", status_code=204)
def delete_template(
    template_id: int, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> Response:
    db.delete(_owned(db, template_id, owner_id))
    db.commit()
    return Response(status_code=204)


def _sample(
    document: Document, operation: ExtractOperation, definitions: dict[int, CustomField]
) -> SampleDocument:
    text = (document.title if operation.source == "title" else document.content) or ""
    spec = Transformation(
        targets=ExplicitTargets(document_ids=[document.id]), operations=[operation]
    )
    outcome = extract(text, operation.pattern) if text.strip() else None
    found = outcome or ExtractionOutcome(status=ExtractionStatus.NONE)
    return SampleDocument(
        document_id=document.id,
        title=document.title,
        status=found.status if outcome else "no_text",
        error=found.error,
        matches=[
            SampleMatch(
                before=text[max(0, match.start - CONTEXT) : match.start],
                text=match.text,
                after=text[match.end : match.end + CONTEXT],
                value=match.value,
                error=match.error,
            )
            for match in found.matches
        ],
        truncated=found.truncated,
        change=evaluate(document, spec, definitions).changes[0],
    )


@router.post("/test", response_model=SampleResult)
async def test_extraction(
    data: SampleRequest,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> SampleResult:
    """Read the first documents of a selection. Stores and writes nothing."""
    definitions = await _check(data.operation, registry)
    if isinstance(data.targets, ExplicitTargets):
        items = []
        for document_id in data.targets.document_ids[:SAMPLE_SIZE]:
            try:
                document = await client.get_document(document_id)
            except (PaperlessNotFoundError, PaperlessForbiddenError, ValidationError):
                items.append(SampleDocument(document_id=document_id, status="unavailable"))
                continue
            items.append(_sample(document, data.operation, definitions))
        return SampleResult(total=len(data.targets.document_ids), items=items)
    params = await build_query_params(
        DatasetPageRequest(**data.targets.query.model_dump()), registry=registry
    )
    page = await client.list_documents(params=params, page_size=SAMPLE_SIZE)
    return SampleResult(
        total=page.count,
        items=[_sample(document, data.operation, definitions) for document in page.results],
    )
