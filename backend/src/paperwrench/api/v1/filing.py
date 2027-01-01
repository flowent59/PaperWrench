"""File documents with the types, tags and fields Paperless has (ADR-0038)."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Path
from fastapi import Query

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.jobs import engine
from paperwrench.api.v1.previews import get_previews
from paperwrench.api.v1.previews import no_cache
from paperwrench.api.v1.suggestions import get_suggestions
from paperwrench.filing import missing
from paperwrench.filing import service
from paperwrench.filing.model import AcceptNames
from paperwrench.filing.model import Choice
from paperwrench.filing.model import FilingPage
from paperwrench.filing.model import FilingRequest
from paperwrench.filing.model import FilingStatus
from paperwrench.filing.model import FilingView
from paperwrench.filing.model import MissingName
from paperwrench.filing.model import ReadNext
from paperwrench.filing.model import SampleText
from paperwrench.filing.model import Started
from paperwrench.filing.service import FilingService
from paperwrench.jobs import store
from paperwrench.jobs.engine import JobEngine
from paperwrench.jobs.model import JobView
from paperwrench.organization.model import CreationResult
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.previews.model import CreatedPreview
from paperwrench.previews.service import PreviewService
from paperwrench.suggestions.model import ApplySuggestions
from paperwrench.suggestions.service import SuggestionService

router = APIRouter(prefix="/filing", tags=["filing"], dependencies=[Depends(no_cache)])


@router.get("", response_model=FilingView | None)
def read_filing(owner_id: int = Depends(get_owner_id)) -> FilingView | None:
    return service.view(owner_id)


@router.post("", response_model=Started, status_code=201)
async def start_filing(
    body: FilingRequest,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> Started:
    """Choose the documents. Sends nothing."""
    return await service.start(body, owner_id, client, registry)


@router.delete("", status_code=204)
def discard_filing(owner_id: int = Depends(get_owner_id)) -> None:
    service.discard(owner_id)


@router.get("/sample", response_model=list[SampleText])
async def sample_texts(
    ai: SuggestionService = Depends(get_suggestions),
    client: PaperlessClient = Depends(get_paperless_client),
    owner_id: int = Depends(get_owner_id),
) -> list[SampleText]:
    return await FilingService(ai).sample(owner_id, client)


@router.post("/read", response_model=FilingView | None)
async def read_next(
    body: ReadNext,
    ai: SuggestionService = Depends(get_suggestions),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> FilingView | None:
    """Send one document to the provider. Writes nothing in Paperless."""
    await FilingService(ai).read_next(body, owner_id, client, registry)
    return service.view(owner_id)


@router.post("/read-again", response_model=FilingView | None)
def read_again(owner_id: int = Depends(get_owner_id)) -> FilingView | None:
    service.read_again(owner_id)
    return service.view(owner_id)


@router.get("/missing", response_model=list[MissingName])
async def missing_names(
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> list[MissingName]:
    """Names that documents of the round call for. Nothing is created."""
    return await missing.missing(owner_id, client, registry)


@router.post("/missing", response_model=CreationResult)
async def accept_names(
    body: AcceptNames,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> CreationResult:
    """Create the names the person kept, and propose them to these documents."""
    return await missing.accept(body.items, owner_id, client, registry)


@router.get("/documents", response_model=FilingPage)
async def list_documents(
    status: FilingStatus = Query(default=FilingStatus.PROPOSED),
    page: int = Query(default=1, ge=1, le=100_000),
    client: PaperlessClient = Depends(get_paperless_client),
    owner_id: int = Depends(get_owner_id),
) -> FilingPage:
    return await service.page(owner_id, status, page, client)


@router.put("/documents/{document_id}", status_code=204)
async def choose(
    body: Choice,
    document_id: int = Path(gt=0),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> None:
    await service.choose(owner_id, document_id, body, registry)


@router.post("/previews", response_model=CreatedPreview, status_code=201)
async def preview_filing(
    ai: SuggestionService = Depends(get_suggestions),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    previews: PreviewService = Depends(get_previews),
    owner_id: int = Depends(get_owner_id),
) -> CreatedPreview:
    model = ai.settings.ai_model or "assistant"
    return await service.preview(owner_id, model, client, registry, previews)


@router.post("/apply", response_model=JobView, status_code=201)
async def apply_filing(
    body: ApplySuggestions,
    worker: JobEngine = Depends(engine),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> JobView:
    worker.check_available()
    job_id = service.create_filing_job(body, owner_id)
    worker.bind(job_id, owner_id, client, registry)
    worker.wake.set()
    return store.job_view(job_id, owner_id)
