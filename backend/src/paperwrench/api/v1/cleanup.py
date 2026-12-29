"""Find unused and near-duplicate reference items; delete an empty one.

Merging is not here: it is an ordinary transformation of the documents, with its
preview, Job and rollback. See ADR-0029.
"""

from __future__ import annotations

from enum import StrEnum

import structlog
from fastapi import APIRouter
from fastapi import Depends
from fastapi import Path
from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.previews import no_cache
from paperwrench.cleanup.names import close_names
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperlessForbiddenError
from paperwrench.errors import PaperWrenchError
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import MetadataKind
from paperwrench.paperless.models import ReferenceItem

logger = structlog.get_logger(__name__)
router = APIRouter(prefix="/cleanup", tags=["cleanup"], dependencies=[Depends(no_cache)])


class CleanupKind(StrEnum):
    TAGS = "tags"
    CORRESPONDENTS = "correspondents"
    DOCUMENT_TYPES = "document-types"

    @property
    def metadata(self) -> MetadataKind:
        return {
            CleanupKind.TAGS: MetadataKind.TAG,
            CleanupKind.CORRESPONDENTS: MetadataKind.CORRESPONDENT,
            CleanupKind.DOCUMENT_TYPES: MetadataKind.DOCUMENT_TYPE,
        }[self]


class CleanupView(BaseModel):
    #: False when documents hidden from this account may use an item too.
    counts_complete: bool
    items: list[ReferenceItem]
    #: Items without a document, inbox tags and parent tags left out.
    unused: list[int]
    close: list[list[int]]


class DeleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: What the user read before confirming.
    name: str = Field(min_length=1)


def _refused(code: ErrorCode, message: str) -> PaperWrenchError:
    return PaperWrenchError(message, status_code=409, code=code)


@router.get("/{kind}", response_model=CleanupView)
async def view(
    kind: CleanupKind, client: PaperlessClient = Depends(get_paperless_client)
) -> CleanupView:
    items = await client.list_reference_items(kind.metadata)
    return CleanupView(
        counts_complete=await client.is_superuser(),
        items=items,
        unused=[item.id for item in items
                if item.document_count == 0 and not item.is_inbox_tag and not item.has_children],
        close=close_names({item.id: item.name for item in items}),
    )


@router.post("/{kind}/{item_id}/delete", status_code=204)
async def delete(
    request: DeleteRequest,
    kind: CleanupKind,
    item_id: int = Path(gt=0),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> None:
    """Delete one item that nothing uses, after reading everything again."""
    # Paperless only counts the documents an account may see.
    if not await client.is_superuser():
        raise _refused(ErrorCode.CLEANUP_NOT_ADMIN, "Only an administrator sees every document.")
    item = await client.get_reference_item(kind.metadata, item_id)
    if item.name != request.name:
        raise _refused(ErrorCode.CLEANUP_CHANGED, "The item was renamed.")
    if item.user_can_change is False:
        raise PaperlessForbiddenError("This item may not be changed.", status_code=403)
    if item.is_inbox_tag:
        raise _refused(ErrorCode.CLEANUP_INBOX_TAG, "An inbox tag is normally empty.")
    if item.has_children:
        raise _refused(ErrorCode.CLEANUP_HAS_CHILDREN, "Paperless would delete its sub-tags too.")
    if item.document_count != 0:
        raise _refused(ErrorCode.CLEANUP_STILL_USED, "Documents still use this item.")
    if await client.reference_in_trash(kind.metadata, item_id):
        raise _refused(ErrorCode.CLEANUP_IN_TRASH, "A document in the trash uses this item.")
    if await client.reference_in_automation(kind.metadata, item_id):
        raise _refused(ErrorCode.CLEANUP_IN_WORKFLOW, "A workflow or mail rule uses this item.")
    try:
        await client.delete_reference_item(kind.metadata, item_id)
    finally:
        # Also when the answer was lost: the item may be gone.
        registry.invalidate(kind.metadata)
    logger.info("reference_item_deleted", kind=kind.value, item_id=item_id)
