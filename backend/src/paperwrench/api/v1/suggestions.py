"""AI suggestions for empty custom fields. Off unless the operator configures a provider."""

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Request

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.jobs import engine
from paperwrench.api.v1.previews import get_previews
from paperwrench.api.v1.previews import no_cache
from paperwrench.jobs import store
from paperwrench.jobs.engine import JobEngine
from paperwrench.jobs.model import JobView
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.previews.model import CreatedPreview
from paperwrench.previews.service import PreviewService
from paperwrench.suggestions.model import AcceptedSuggestions
from paperwrench.suggestions.model import ApplySuggestions
from paperwrench.suggestions.model import CandidateRequest
from paperwrench.suggestions.model import Candidates
from paperwrench.suggestions.model import DocumentSuggestions
from paperwrench.suggestions.model import SuggestionStatus
from paperwrench.suggestions.model import SuggestRequest
from paperwrench.suggestions.service import SuggestionService
from paperwrench.suggestions.service import create_suggestion_job

router = APIRouter(prefix="/suggestions", tags=["suggestions"], dependencies=[Depends(no_cache)])


def get_suggestions(request: Request) -> SuggestionService:
    service: SuggestionService = request.app.state.suggestions
    return service


@router.get("/status", response_model=SuggestionStatus)
def suggestion_status(
    service: SuggestionService = Depends(get_suggestions),
) -> SuggestionStatus:
    return service.status()


@router.post("/candidates", response_model=Candidates)
async def list_candidates(
    body: CandidateRequest,
    service: SuggestionService = Depends(get_suggestions),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> Candidates:
    return await service.candidates(body, client, registry)


@router.post("/documents/{document_id}", response_model=DocumentSuggestions)
async def suggest_document(
    document_id: int,
    body: SuggestRequest,
    service: SuggestionService = Depends(get_suggestions),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> DocumentSuggestions:
    """Send one document to the provider. Stores and writes nothing."""
    return await service.suggest(document_id, body, client, registry)


@router.post("/previews", response_model=CreatedPreview, status_code=201)
async def preview_suggestions(
    body: AcceptedSuggestions,
    service: SuggestionService = Depends(get_suggestions),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    previews: PreviewService = Depends(get_previews),
    owner_id: int = Depends(get_owner_id),
) -> CreatedPreview:
    return await service.preview(body, client, registry, previews, owner_id)


@router.post("/apply", response_model=JobView, status_code=201)
async def apply_suggestions(
    body: ApplySuggestions,
    worker: JobEngine = Depends(engine),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> JobView:
    worker.check_available()
    job_id = create_suggestion_job(body, owner_id)
    worker.bind(job_id, owner_id, client, registry)
    worker.wake.set()
    return store.job_view(job_id, owner_id)
