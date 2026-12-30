"""Expected periodic documents and their coverage. Nothing is written to Paperless."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Query
from fastapi import Response
from sqlalchemy import delete
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.documents import build_query_params
from paperwrench.api.v1.previews import no_cache
from paperwrench.db.base import utcnow
from paperwrench.db.models import DocumentExpectation
from paperwrench.db.models import ExpectationException
from paperwrench.db.models import QualityScanEntry
from paperwrench.db.session import get_db
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperWrenchError
from paperwrench.expectations import service
from paperwrench.expectations.engine import Evidence
from paperwrench.expectations.engine import cell_state
from paperwrench.expectations.model import CellState
from paperwrench.expectations.model import CoverageCell
from paperwrench.expectations.model import CoverageDocument
from paperwrench.expectations.model import CoverageDocuments
from paperwrench.expectations.model import CoveragePage
from paperwrench.expectations.model import CoverageRow
from paperwrench.expectations.model import ExceptionInput
from paperwrench.expectations.model import ExpectationDefinition
from paperwrench.expectations.model import ExpectationInput
from paperwrench.expectations.model import ExpectationView
from paperwrench.expectations.model import OtherGroup
from paperwrench.expectations.model import PeriodFields
from paperwrench.expectations.model import PeriodFieldsInput
from paperwrench.filters import DatasetPageRequest
from paperwrench.filters import build_catalog
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.scans import service as scans
from paperwrench.scans.model import MAX_VISIBLE
from paperwrench.scans.model import ScanKind
from paperwrench.scans.model import ScanView

router = APIRouter(
    prefix="/expectations", tags=["expectations"], dependencies=[Depends(no_cache)]
)

ROWS_PER_PAGE = 25
#: Latest documents read to show which fields give a period.
SAMPLE_SIZE = 25


def _owned(db: Session, expectation_id: int, owner_id: int) -> DocumentExpectation:
    row = db.get(DocumentExpectation, expectation_id)
    if row is None or row.owner_id != owner_id:
        raise NotFoundError("Expectation not found.")
    return row


def _view(row: DocumentExpectation) -> ExpectationView:
    return ExpectationView(
        id=row.id, name=row.name,
        definition=ExpectationDefinition.model_validate_json(row.definition_json),
    )


async def _save(
    data: ExpectationInput, row: DocumentExpectation, db: Session, registry: MetadataRegistry
) -> ExpectationView:
    service.validate_definition(data.definition, await build_catalog(registry))
    await build_query_params(
        DatasetPageRequest(**data.definition.applies_when.model_dump(exclude_none=True)),
        registry=registry,
    )
    row.name = data.name
    row.definition_json = data.definition.model_dump_json()
    row.updated_at = utcnow()
    db.add(row)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise PaperWrenchError(
            "An expectation with this name already exists.",
            status_code=409, code=ErrorCode.CONFLICT,
        ) from exc
    return _view(row)


@router.get("", response_model=list[ExpectationView])
def list_expectations(
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> list[ExpectationView]:
    return [_view(row) for row in db.scalars(
        select(DocumentExpectation)
        .where(DocumentExpectation.owner_id == owner_id)
        .order_by(DocumentExpectation.name)
    )]


@router.post("", response_model=ExpectationView, status_code=201)
async def create_expectation(
    data: ExpectationInput,
    registry: MetadataRegistry = Depends(get_metadata_registry),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> ExpectationView:
    return await _save(data, DocumentExpectation(owner_id=owner_id), db, registry)


@router.post("/period-fields", response_model=PeriodFields)
async def list_period_fields(
    data: PeriodFieldsInput,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
) -> PeriodFields:
    """Fields that tell the period of the latest documents, with what was understood."""
    params = await build_query_params(
        DatasetPageRequest.model_validate({
            **data.applies_when.model_dump(exclude_none=True),
            "ordering": "-added", "page_size": SAMPLE_SIZE,
        }),
        registry=registry,
    )
    found = await client.list_documents(params=params, page_size=SAMPLE_SIZE)
    definitions = {field.id: field for field in await registry.all_custom_fields()}
    return PeriodFields(sampled=len(found.results), fields=service.period_fields(
        found.results, definitions, await build_catalog(registry), data.frequency, data.day_first
    ))


@router.put("/{expectation_id}", response_model=ExpectationView)
async def update_expectation(
    expectation_id: int, data: ExpectationInput,
    registry: MetadataRegistry = Depends(get_metadata_registry),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> ExpectationView:
    return await _save(data, _owned(db, expectation_id, owner_id), db, registry)


@router.delete("/{expectation_id}", status_code=204)
def delete_expectation(
    expectation_id: int, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> Response:
    row = _owned(db, expectation_id, owner_id)
    scans.forget_target(db, owner_id, ScanKind.EXPECTATION, expectation_id)
    db.delete(row)
    db.commit()
    return Response(status_code=204)


@router.post("/{expectation_id}/scans", response_model=ScanView, status_code=201)
def start_coverage(
    expectation_id: int, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> ScanView:
    row = _owned(db, expectation_id, owner_id)
    return scans.start(
        db, owner_id, ScanKind.EXPECTATION, expectation_id, row.definition_json,
        scans.digest(row.definition_json),
    )


async def _labels(
    definition: ExpectationDefinition, registry: MetadataRegistry
) -> dict[Any, str]:
    """Current names of group values. An object this user cannot see has none."""
    field = definition.group_by
    if isinstance(field, CoreFieldRef):
        listings: dict[str, Any] = {
            "correspondent": registry.all_correspondents,
            "document_type": registry.all_document_types,
            "storage_path": registry.all_storage_paths,
        }
        if field.name.value in listings:
            return {item.id: item.name for item in await listings[field.name.value]()}
    if isinstance(field, CustomFieldRef):
        for item in await registry.all_custom_fields():
            if item.id == field.field_id:
                return {
                    option["id"]: str(option.get("label")) for option in item.select_options
                }
    return {}


@router.get("/{expectation_id}/coverage", response_model=CoveragePage)
async def read_coverage(
    expectation_id: int, page: int = Query(1, ge=1),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> CoveragePage:
    """The grid of the last complete scan, with today's deadlines and exceptions."""
    row = _owned(db, expectation_id, owner_id)
    found = scans.latest(db, owner_id, ScanKind.EXPECTATION, expectation_id)
    if found is None:
        raise NotFoundError("This expectation has not been checked yet.")
    scan = scans.completed(db, found.id, owner_id, ScanKind.EXPECTATION)
    definition = ExpectationDefinition.model_validate_json(scan.definition_json)
    today = service.today_in(definition)
    expected = service.expected_periods(definition, today)
    counts = service.entry_counts(db, scan.id)
    excused = {
        (item.group_key, item.period): item.reason
        for item in db.scalars(select(ExpectationException).where(
            ExpectationException.expectation_id == expectation_id
        ))
    }
    labels = await _labels(definition, registry)
    unplaced = counts.get(service.UNGROUPED, {})
    groups = service.groups_of(definition)
    totals = dict.fromkeys(CellState, 0)
    rows: list[CoverageRow] = []
    for index, value in enumerate(groups):
        dated = counts.get(service.group_bucket(index), {})
        undated = dated.get(service.UNDATED, 0)
        # A document without a readable period or group may be the absent one.
        always_uncertain = bool(undated or unplaced.get(service.UNDATED))
        identity = service.group_key(value)
        cells: list[CoverageCell] = []
        for period in expected:
            evidence = Evidence(
                count=dated.get(period.key, 0),
                excused=(identity, period.key) in excused,
                uncertain=always_uncertain or period.key in unplaced,
            )
            state = cell_state(period, evidence, today)
            totals[state] += 1
            cells.append(CoverageCell(
                period=period.key, state=state, count=evidence.count,
                reason=excused.get((identity, period.key)),
            ))
        if (page - 1) * ROWS_PER_PAGE <= index < page * ROWS_PER_PAGE:
            rows.append(CoverageRow(
                index=index, value=value, undated=undated, cells=cells,
                label=labels.get(value, value if isinstance(value, str) else None),
            ))
    in_range = {period.key for period in expected}
    grouped = [counts.get(service.group_bucket(i), {}) for i in range(len(groups))]
    return CoveragePage(
        scan=scans.view(scan), outdated=scan.definition_json != row.definition_json, today=today,
        periods=expected, rows=rows, totals=totals,
        ungrouped=sum(unplaced.values()),
        undated=sum(item.get(service.UNDATED, 0) for item in [*grouped, unplaced]),
        out_of_range=sum(
            count for item in grouped for key, count in item.items()
            if key != service.UNDATED and key not in in_range
        ),
        other_groups=[
            OtherGroup(
                value=value, count=count,
                label=labels.get(value, value if isinstance(value, str) else None),
            )
            for value, count in service.other_groups(db, scan.id)
        ],
        page=page, page_size=ROWS_PER_PAGE,
        page_count=(len(groups) + ROWS_PER_PAGE - 1) // ROWS_PER_PAGE,
    )


@router.get("/{expectation_id}/documents", response_model=CoverageDocuments)
async def cell_documents(
    expectation_id: int,
    period: str = Query(max_length=10),
    group: int | None = Query(None, ge=0),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> CoverageDocuments:
    """Documents behind a cell. ``?`` lists unreadable periods, no group the ungrouped ones."""
    _owned(db, expectation_id, owner_id)
    found = scans.latest(db, owner_id, ScanKind.EXPECTATION, expectation_id)
    if found is None:
        raise NotFoundError("This expectation has not been checked yet.")
    scan = scans.completed(db, found.id, owner_id, ScanKind.EXPECTATION)
    definition = ExpectationDefinition.model_validate_json(scan.definition_json)
    bucket = service.UNGROUPED if group is None else service.group_bucket(group)
    matching = (
        QualityScanEntry.scan_id == scan.id, QualityScanEntry.bucket == bucket,
        QualityScanEntry.key == period,
    )
    ids = list(db.scalars(
        select(QualityScanEntry.document_id).where(*matching)
        .order_by(QualityScanEntry.document_id).limit(MAX_VISIBLE)
    ))
    total = db.scalar(select(func.count()).select_from(QualityScanEntry).where(*matching)) or 0
    kind = service.period_type(definition.period_field, await build_catalog(registry))
    fields = {field.id: field for field in await registry.all_custom_fields()}
    visible = await scans.read_visible(client, ids)
    return CoverageDocuments(
        total=total,
        items=[
            CoverageDocument(
                document_id=item, available=True, title=visible[item].title,
                period_value=service.period_value(
                    definition.period_field, kind, visible[item], fields
                ),
            ) if item in visible else CoverageDocument(document_id=item, available=False)
            for item in ids
        ],
    )


def _exception_key(
    row: DocumentExpectation, data: ExceptionInput
) -> tuple[int, str, str]:
    definition = ExpectationDefinition.model_validate_json(row.definition_json)
    today = service.today_in(definition)
    if data.group not in service.groups_of(definition) or data.period not in {
        item.key for item in service.expected_periods(definition, today)
    }:
        raise PaperWrenchError(
            "This period or group is not expected.",
            status_code=422, code=ErrorCode.VALIDATION_ERROR,
        )
    return row.id, service.group_key(data.group), data.period


@router.put("/{expectation_id}/exceptions", status_code=204)
def excuse_period(
    expectation_id: int, data: ExceptionInput,
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> Response:
    key = _exception_key(_owned(db, expectation_id, owner_id), data)
    db.merge(ExpectationException(
        expectation_id=key[0], group_key=key[1], period=key[2], reason=data.reason
    ))
    db.commit()
    return Response(status_code=204)


@router.post("/{expectation_id}/exceptions/cancel", status_code=204)
def cancel_exception(
    expectation_id: int, data: ExceptionInput,
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> Response:
    _owned(db, expectation_id, owner_id)
    db.execute(delete(ExpectationException).where(
        ExpectationException.expectation_id == expectation_id,
        ExpectationException.group_key == service.group_key(data.group),
        ExpectationException.period == data.period,
    ))
    db.commit()
    return Response(status_code=204)
