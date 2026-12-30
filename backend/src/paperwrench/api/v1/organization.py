"""Propose an organization of Paperless, and create the names a person kept (ADR-0035)."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Path

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.previews import no_cache
from paperwrench.api.v1.suggestions import get_suggestions
from paperwrench.organization import service
from paperwrench.organization.model import Agreed
from paperwrench.organization.model import CreateRequest
from paperwrench.organization.model import CreationResult
from paperwrench.organization.model import Draft
from paperwrench.organization.model import Overview
from paperwrench.organization.model import Proposal
from paperwrench.organization.model import ProposalRequest
from paperwrench.organization.model import Reading
from paperwrench.organization.model import Sample
from paperwrench.organization.service import OrganizationService
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.suggestions.service import SuggestionService

router = APIRouter(prefix="/organization", tags=["organization"], dependencies=[Depends(no_cache)])


def get_organization(ai: SuggestionService = Depends(get_suggestions)) -> OrganizationService:
    return OrganizationService(ai)


@router.get("/overview", response_model=Overview)
async def overview(client: PaperlessClient = Depends(get_paperless_client)) -> Overview:
    return await service.overview(client)


@router.post("/sample", response_model=Sample)
async def sample(
    organization: OrganizationService = Depends(get_organization),
    client: PaperlessClient = Depends(get_paperless_client),
) -> Sample:
    """Choose varied documents. Sends nothing."""
    return await organization.sample(client)


@router.post("/documents/{document_id}", response_model=Reading)
async def read_document(
    body: Agreed,
    document_id: int = Path(gt=0),
    organization: OrganizationService = Depends(get_organization),
    client: PaperlessClient = Depends(get_paperless_client),
) -> Reading:
    """Send one document to the provider. Stores and writes nothing."""
    return await organization.read(document_id, body, client)


@router.post("/proposal", response_model=Proposal)
async def propose(
    body: ProposalRequest,
    organization: OrganizationService = Depends(get_organization),
    client: PaperlessClient = Depends(get_paperless_client),
) -> Proposal:
    return await organization.propose(body, client)


@router.post("/create", response_model=CreationResult)
async def create(
    body: CreateRequest,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> CreationResult:
    """Create the chosen names in Paperless. No document changes."""
    return await service.create(body, client, registry)


@router.get("/draft", response_model=Draft | None)
def read_draft(owner_id: int = Depends(get_owner_id)) -> Draft | None:
    return service.load_draft(owner_id)


@router.put("/draft", status_code=204)
def save_draft(body: Draft, owner_id: int = Depends(get_owner_id)) -> None:
    service.save_draft(owner_id, body)


@router.delete("/draft", status_code=204)
def delete_draft(owner_id: int = Depends(get_owner_id)) -> None:
    service.delete_draft(owner_id)
