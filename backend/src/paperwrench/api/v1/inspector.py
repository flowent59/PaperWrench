"""Normalized single-document inspection and explicit manual edits."""

from typing import Any

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Path
from fastapi import Query
from pydantic import BaseModel

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.documents import CustomFieldColumnValue
from paperwrench.api.v1.documents import DocumentListItem
from paperwrench.api.v1.documents import MetadataRef
from paperwrench.api.v1.documents import _document_to_list_item
from paperwrench.api.v1.jobs import engine
from paperwrench.api.v1.jobs import no_cache
from paperwrench.inspector import EditRequest
from paperwrench.inspector import catalog_revision
from paperwrench.jobs.edits import document_history
from paperwrench.jobs.edits import edit_document
from paperwrench.jobs.engine import JobEngine
from paperwrench.jobs.model import DocumentHistoryEntry
from paperwrench.jobs.model import HistoryPage
from paperwrench.paperless import CustomField
from paperwrench.paperless import Document
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import CustomFieldValueKind
from paperwrench.paperless.mutations import CorePatch
from paperwrench.paperless.mutations import revision
from paperwrench.paperless.registry import MetadataNotFoundError
from paperwrench.paperless.value_validation import EDITABLE_CUSTOM_TYPES

router = APIRouter(prefix="/documents", tags=["inspector"])


class DocumentDetail(DocumentListItem):
    revision: str
    catalog_revision: str
    storage_path: MetadataRef | None
    original_file_name: str | None
    owner: int | None
    definitions: list[CustomField]
    editable_core_fields: list[str]
    editable_custom_types: list[str]


class EditResponse(BaseModel):
    before: DocumentDetail
    intended: dict[str, Any]
    document: DocumentDetail
    external_atomicity: bool = False
    durable_history: bool = True
    job_id: int


async def document_detail(document: Document, registry: MetadataRegistry) -> DocumentDetail:
    item = await _document_to_list_item(document, registry)
    definitions = await registry.all_custom_fields()
    known = {field.id for field in definitions}
    # Unknown definitions remain visible and read-only, and survive every merge.
    for value in document.custom_fields:
        if value.field not in known:
            item.custom_fields.append(
                CustomFieldColumnValue(
                    field_id=value.field,
                    kind=CustomFieldValueKind.NULL
                    if value.value is None
                    else CustomFieldValueKind.PRESENT,
                    raw=value.value,
                )
            )
    storage_path = None
    if document.storage_path is not None:
        try:
            path = await registry.storage_path_by_id(document.storage_path)
            storage_path = MetadataRef(id=path.id, name=path.name)
        except MetadataNotFoundError:
            storage_path = MetadataRef(id=document.storage_path)
    return DocumentDetail(
        **item.model_dump(),
        revision=revision(document),
        catalog_revision=catalog_revision(definitions),
        storage_path=storage_path,
        original_file_name=document.original_file_name,
        owner=document.owner,
        definitions=definitions,
        editable_core_fields=list(CorePatch.model_fields),
        editable_custom_types=sorted(EDITABLE_CUSTOM_TYPES),
    )


@router.get("/{document_id}", response_model=DocumentDetail)
async def get_document(
    document_id: int = Path(gt=0),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> DocumentDetail:
    return await document_detail(await client.get_document(document_id), registry)


@router.patch("/{document_id}", response_model=EditResponse)
async def patch_document(
    request: EditRequest,
    document_id: int = Path(gt=0),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    worker: JobEngine = Depends(engine),
    owner_id: int = Depends(get_owner_id),
) -> EditResponse:
    result = await edit_document(document_id, request, client, registry, worker, owner_id)
    return EditResponse(
        job_id=result.job_id,
        before=await document_detail(result.before, registry),
        intended={
            **request.core.model_dump(exclude_unset=True),
            "custom_changes": [change.model_dump() for change in request.custom_changes],
        },
        document=await document_detail(result.written, registry),
    )


@router.get(
    "/{document_id}/history",
    response_model=HistoryPage[DocumentHistoryEntry],
    dependencies=[Depends(no_cache)],
)
async def history(
    document_id: int = Path(gt=0),
    page: int = Query(1, ge=1),
    page_size: int = 25,
    client: PaperlessClient = Depends(get_paperless_client),
    owner_id: int = Depends(get_owner_id),
) -> HistoryPage[DocumentHistoryEntry]:
    # Old values are served only to someone who can still open the document.
    await client.get_document(document_id)
    return document_history(document_id, page, page_size, owner_id)
