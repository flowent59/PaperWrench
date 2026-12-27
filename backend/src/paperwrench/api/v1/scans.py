"""Progress of whole-scope scans. Results live under each kind's own routes."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Query
from fastapi import Response
from sqlalchemy.orm import Session

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.previews import no_cache
from paperwrench.db.session import get_db
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.scans import service
from paperwrench.scans.model import ScanKind
from paperwrench.scans.model import ScanView

router = APIRouter(prefix="/scans", tags=["scans"], dependencies=[Depends(no_cache)])


@router.get("/latest", response_model=ScanView | None)
def latest_scan(
    kind: ScanKind,
    target_id: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    owner_id: int = Depends(get_owner_id),
) -> ScanView | None:
    row = service.latest(db, owner_id, kind, target_id)
    return service.view(row) if row else None


@router.post("/{scan_id}/advance", response_model=ScanView)
async def advance_scan(
    scan_id: str,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> ScanView:
    """Read a few seconds of pages. Call again until the status is no longer ``running``."""
    return await service.advance(scan_id, owner_id, client, registry)


@router.delete("/{scan_id}", status_code=204)
def delete_scan(
    scan_id: str, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> Response:
    db.delete(service.owned(db, scan_id, owner_id))
    db.commit()
    return Response(status_code=204)
