"""CSV corrections: a file goes out, a preview comes back. Nothing is written here."""

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Request
from fastapi import Response

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.jobs import engine
from paperwrench.api.v1.previews import get_previews
from paperwrench.api.v1.previews import no_cache
from paperwrench.corrections import service
from paperwrench.corrections.model import MAX_BYTES
from paperwrench.corrections.model import ApplyImport
from paperwrench.corrections.model import DateFormat
from paperwrench.corrections.model import ExportRequest
from paperwrench.corrections.model import ExportView
from paperwrench.corrections.model import ImportReport
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.jobs import store
from paperwrench.jobs.engine import JobEngine
from paperwrench.jobs.model import JobView
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.previews.service import PreviewService

router = APIRouter(prefix="/corrections", tags=["corrections"], dependencies=[Depends(no_cache)])


@router.get("/exports", response_model=list[ExportView])
def list_exports(owner_id: int = Depends(get_owner_id)) -> list[ExportView]:
    return service.exports(owner_id)


@router.post("/exports", response_class=Response)
async def create_export(
    body: ExportRequest,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> Response:
    export_id, content = await service.export(body, client, registry, owner_id)
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition":
                f'attachment; filename="paperwrench-corrections-{export_id[:8]}.csv"',
            "Cache-Control": "no-store",
        },
    )


@router.delete("/exports/{export_id}", status_code=204)
def delete_export(export_id: str, owner_id: int = Depends(get_owner_id)) -> None:
    service.forget(export_id, owner_id)


async def _body(request: Request) -> bytes:
    content = bytearray()
    async for chunk in request.stream():
        content += chunk
        if len(content) > MAX_BYTES:
            raise PaperWrenchError(
                "The file is larger than 10 MiB.", status_code=413, code=ErrorCode.CSV_TOO_LARGE
            )
    return bytes(content)


@router.post("/imports", response_model=ImportReport)
async def import_file(
    request: Request,
    date_format: DateFormat = "iso",
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    previews: PreviewService = Depends(get_previews),
    owner_id: int = Depends(get_owner_id),
) -> ImportReport:
    """The request body is the CSV file. It is checked in memory and never stored."""
    return await service.read_import(
        await _body(request), date_format, client, registry, previews, owner_id
    )


@router.post("/apply", response_model=JobView, status_code=201)
async def apply_import(
    body: ApplyImport,
    worker: JobEngine = Depends(engine),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> JobView:
    worker.check_available()
    job_id = service.create_import_job(body, owner_id)
    worker.bind(job_id, owner_id, client, registry)
    worker.wake.set()
    return store.job_view(job_id, owner_id)
