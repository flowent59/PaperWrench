"""Figures over the documents this user can see. Nothing is written to Paperless."""

from __future__ import annotations

import json
from datetime import date
from typing import Any

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Response
from pydantic import TypeAdapter
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from paperwrench.analytics import DashboardCache
from paperwrench.analytics import DashboardRange
from paperwrench.analytics import DashboardSnapshot
from paperwrench.analytics import DocumentCache
from paperwrench.analytics import build_dashboard
from paperwrench.analytics import watch as signals
from paperwrench.analytics.chart_model import ChartDefinition
from paperwrench.analytics.chart_model import ChartDocumentsRequest
from paperwrench.analytics.chart_model import ChartResult
from paperwrench.analytics.chart_model import ChartSource
from paperwrench.analytics.chart_model import CountedDocument
from paperwrench.analytics.chart_model import NumericField
from paperwrench.analytics.chart_model import SourceFields
from paperwrench.analytics.chart_model import SourceFieldsRequest
from paperwrench.analytics.charts import NUMERIC_TYPES
from paperwrench.analytics.charts import Chart
from paperwrench.analytics.charts import Library
from paperwrench.analytics.reading import scope_params
from paperwrench.analytics.saved import BoardDefinition
from paperwrench.analytics.saved import BoardInput
from paperwrench.analytics.saved import ChartInput
from paperwrench.analytics.saved import SavedAnalysisView
from paperwrench.analytics.saved import SavedInput
from paperwrench.analytics.statements import MissingPeriods
from paperwrench.analytics.statements import StatementRequest
from paperwrench.analytics.statements import StatementResult
from paperwrench.analytics.statements import build_row
from paperwrench.analytics.statements import line_definition
from paperwrench.analytics.watch import WatchChoice
from paperwrench.analytics.watch import WatchResult
from paperwrench.analytics.watch import WatchSettings
from paperwrench.api.deps import get_dashboard_cache
from paperwrench.api.deps import get_document_cache
from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.previews import no_cache
from paperwrench.db.models import DismissedSignal
from paperwrench.db.models import DocumentExpectation
from paperwrench.db.models import SavedAnalysis
from paperwrench.db.models import WatchPreference
from paperwrench.db.session import get_db
from paperwrench.errors import ErrorCode
from paperwrench.errors import NotFoundError
from paperwrench.errors import PaperWrenchError
from paperwrench.expectations import service as expectations
from paperwrench.expectations.model import CellState
from paperwrench.expectations.model import ExpectationDefinition
from paperwrench.filters import build_catalog
from paperwrench.filters.model import CoreField
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import DatasetQuery
from paperwrench.filters.model import FilterCondition
from paperwrench.filters.model import FilterGroup
from paperwrench.filters.model import FilterOperator
from paperwrench.filters.model import FilterSet
from paperwrench.filters.model import GroupOperator
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import CustomFieldDataType
from paperwrench.paperless.models import Document

router = APIRouter(prefix="/analytics", tags=["analytics"], dependencies=[Depends(no_cache)])

_SAVED: TypeAdapter[Any] = TypeAdapter(SavedAnalysisView)


def _today() -> date:
    """The day on the server, which also settles the moving periods of filters."""
    return date.today()


class Reader:
    """Everything one request needs to read documents as the signed-in user."""

    def __init__(
        self,
        client: PaperlessClient = Depends(get_paperless_client),
        registry: MetadataRegistry = Depends(get_metadata_registry),
        cache: DocumentCache = Depends(get_document_cache),
        fresh: bool = False,
    ) -> None:
        self.client = client
        self.registry = registry
        self.cache = cache
        if fresh:
            cache.forget()

    async def library(self) -> Library:
        return Library(
            catalog=await build_catalog(self.registry),
            definitions={item.id: item for item in await self.registry.all_custom_fields()},
            correspondents={
                item.id: item.name for item in await self.registry.all_correspondents()
            },
            document_types={
                item.id: item.name for item in await self.registry.all_document_types()
            },
        )

    async def documents(self, query: DatasetQuery) -> list[Document]:
        return await self.cache.documents(self.client, await scope_params(query, self.registry))

    async def check(self, sources: list[ChartSource]) -> Library:
        """Refuse a deleted field or an impossible selection before reading anything."""
        library = await self.library()
        for source in sources:
            library.check(source)
            await scope_params(source.applies_when, self.registry)
        return library

    async def chart(self, definition: ChartDefinition) -> Chart:
        library = await self.check(definition.sources)
        documents = [await self.documents(item.applies_when) for item in definition.sources]
        return Chart(definition, documents, library, _today())


@router.get("/dashboard", response_model=DashboardSnapshot)
async def dashboard(
    range: DashboardRange = DashboardRange.DAYS_30,
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    cache: DashboardCache = Depends(get_dashboard_cache),
) -> DashboardSnapshot:
    return await cache.get_or_build(
        range,
        lambda: build_dashboard(
            client,
            registry,
            range,
            cache_ttl_seconds=cache.ttl_seconds,
        ),
    )


# ------------------------------------------------------------------- charts


@router.post("/fields", response_model=SourceFields)
async def source_fields(data: SourceFieldsRequest, reader: Reader = Depends()) -> SourceFields:
    """Numbers and amounts that these documents really hold."""
    library = await reader.library()
    documents = await reader.documents(data.applies_when)
    filled: dict[int, int] = {}
    for document in documents:
        for key, value in document.custom_field_map.items():
            if value is not None and value != "":
                filled[key] = filled.get(key, 0) + 1
    fields = [
        NumericField(
            field=CustomFieldRef(field_id=item.custom_field_id, display_name=item.label),
            data_type=item.field_type.value, filled=filled[item.custom_field_id],
        )
        for item in library.catalog.custom_fields
        if item.custom_field_id is not None and item.custom_field_id in filled
        and item.field_type in NUMERIC_TYPES
    ]
    return SourceFields(
        documents=len(documents), fields=sorted(fields, key=lambda item: -item.filled)
    )


@router.post("/charts/compute", response_model=ChartResult)
async def compute_chart(data: ChartDefinition, reader: Reader = Depends()) -> ChartResult:
    return (await reader.chart(data)).result()


@router.post("/charts/documents", response_model=list[CountedDocument])
async def chart_documents(
    data: ChartDocumentsRequest, reader: Reader = Depends()
) -> list[CountedDocument]:
    """The documents of one figure, or of the whole chart for a spreadsheet."""
    chart = await reader.chart(data.definition)
    return chart.documents(data.series, data.period, data.excluded)


# -------------------------------------------------------------------- saved


def _owned(db: Session, analysis_id: int, owner_id: int) -> SavedAnalysis:
    row = db.get(SavedAnalysis, analysis_id)
    if row is None or row.owner_id != owner_id:
        raise NotFoundError("Saved analysis not found.")
    return row


def _view(row: SavedAnalysis) -> Any:
    return _SAVED.validate_python({
        "id": row.id, "kind": row.kind, "name": row.name,
        "definition": json.loads(row.definition_json),
    })


def _saved(db: Session, owner_id: int, kind: str | None = None) -> list[SavedAnalysis]:
    rows = select(SavedAnalysis).where(SavedAnalysis.owner_id == owner_id)
    if kind is not None:
        rows = rows.where(SavedAnalysis.kind == kind)
    return list(db.scalars(rows.order_by(SavedAnalysis.name, SavedAnalysis.id)))


async def _save(
    data: SavedInput, row: SavedAnalysis, db: Session, reader: Reader
) -> Any:
    if isinstance(data, BoardInput):
        known = {item.id for item in _saved(db, row.owner_id, "chart")}
        if not known.issuperset(data.definition.charts):
            raise NotFoundError("A chart of this board was not found.")
    elif isinstance(data, ChartInput):
        await reader.check(data.definition.sources)
    else:
        await reader.check([line.source for line in data.definition.lines])
    row.kind = data.kind
    row.name = data.name
    row.definition_json = data.definition.model_dump_json()
    db.add(row)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise PaperWrenchError(
            "An analysis with this name already exists.",
            status_code=409, code=ErrorCode.CONFLICT,
        ) from exc
    return _view(row)


@router.get("/saved", response_model=list[SavedAnalysisView])
def list_saved(db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)) -> list[Any]:
    return [_view(row) for row in _saved(db, owner_id)]


@router.post("/saved", response_model=SavedAnalysisView, status_code=201)
async def create_saved(
    data: SavedInput, reader: Reader = Depends(),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> Any:
    return await _save(data, SavedAnalysis(owner_id=owner_id), db, reader)


@router.put("/saved/{analysis_id}", response_model=SavedAnalysisView)
async def update_saved(
    analysis_id: int, data: SavedInput, reader: Reader = Depends(),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> Any:
    row = _owned(db, analysis_id, owner_id)
    if row.kind != data.kind:
        raise NotFoundError("Saved analysis not found.")
    return await _save(data, row, db, reader)


@router.delete("/saved/{analysis_id}", status_code=204)
def delete_saved(
    analysis_id: int, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> Response:
    row = _owned(db, analysis_id, owner_id)
    if row.kind == "chart":
        for board in _saved(db, owner_id, "board"):
            definition = BoardDefinition.model_validate_json(board.definition_json)
            if row.id in definition.charts:
                definition.charts.remove(row.id)
                board.definition_json = definition.model_dump_json()
    db.delete(row)
    db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------- statement


async def _missing_periods(
    line: ChartSource, year: int, reader: Reader, db: Session, owner_id: int
) -> list[MissingPeriods]:
    """Periods of the year without a document, for expectations about the same documents."""
    wanted = (await scope_params(line.applies_when, reader.registry)).items()
    if not wanted:
        return []
    found: list[MissingPeriods] = []
    for row in db.scalars(
        select(DocumentExpectation).where(DocumentExpectation.owner_id == owner_id)
        .order_by(DocumentExpectation.name)
    ):
        try:
            handler = await expectations.CoverageHandler.build(
                row.definition_json, reader.registry
            )
            params = await scope_params(handler.query, reader.registry)
        except PaperWrenchError:
            continue  # It names a deleted field: its own screen says so.
        # The same documents, or some of them: one correspondent of this type.
        if not wanted <= params.items():
            continue
        counts: dict[str, dict[str, int]] = {}
        for document in await reader.documents(handler.query):
            for entry in handler.stage(document):
                bucket = counts.setdefault(entry.bucket, {})
                bucket[entry.key] = bucket.get(entry.key, 0) + 1
        definition: ExpectationDefinition = handler.definition
        grid = expectations.coverage_grid(
            definition, counts, expectations.today_in(definition),
            expectations.excused_periods(db, row.id),
        )
        labels = await expectations.group_labels(definition, reader.registry)
        for value, cells in zip(expectations.groups_of(definition), grid, strict=True):
            periods = [
                cell.period for cell in cells
                if cell.period.startswith(str(year))
                and cell.state in {CellState.MISSING, CellState.UNDETERMINED}
            ]
            if periods:
                found.append(MissingPeriods(
                    expectation=row.name, periods=periods,
                    group=None if value is None else labels.get(value, str(value)),
                ))
    return found


@router.post("/statements/compute", response_model=StatementResult)
async def compute_statement(
    data: StatementRequest, reader: Reader = Depends(),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> StatementResult:
    lines = data.definition.lines
    library = await reader.check([line.source for line in lines])
    today = _today()
    rows = [
        build_row(
            line, await reader.documents(line.source.applies_when), library, data.year,
            data.definition.day_first, today,
            await _missing_periods(line.source, data.year, reader, db, owner_id),
        )
        for line in lines
    ]
    empty = Chart(
        line_definition(lines[0], data.year, data.definition.day_first), [[]], library, today
    ).result()
    assert empty.previous_start is not None and empty.previous_end is not None
    return StatementResult(
        year=data.year, under_way=data.year == today.year,
        previous_start=empty.previous_start, previous_end=empty.previous_end, rows=rows,
    )


# -------------------------------------------------------------------- watch


def _settings(db: Session, owner_id: int) -> WatchSettings:
    row = db.get(WatchPreference, owner_id)
    return WatchSettings.model_validate_json(row.settings_json) if row else WatchSettings()


def _any_of(fields: list[CustomFieldRef], operator: FilterOperator, value: Any) -> DatasetQuery:
    return DatasetQuery(filters=FilterSet(root=FilterGroup(operator=GroupOperator.AND, children=[
        FilterGroup(operator=GroupOperator.OR, children=[
            FilterCondition(field=field, operator=operator, value=value) for field in fields
        ]),
    ])))


def _covered(
    payee: signals.Payee, scopes: list[dict[str, Any]], types: dict[int, dict[str, Any]],
    correspondents: dict[int, dict[str, Any]],
) -> bool:
    own = {**types.get(payee.document_type or 0, {}), **correspondents[payee.correspondent]}
    return any(scope.items() <= own.items() for scope in scopes)


async def _expected_payees(
    found: list[signals.Payee], reader: Reader, db: Session, owner_id: int
) -> set[signals.Payee]:
    """Payees whose missing documents the expectations already report."""
    scopes: list[dict[str, Any]] = []
    for row in db.scalars(
        select(DocumentExpectation).where(DocumentExpectation.owner_id == owner_id)
    ):
        query = ExpectationDefinition.model_validate_json(row.definition_json).applies_when
        try:
            if scope := await scope_params(query, reader.registry):
                scopes.append(scope)
        except PaperWrenchError:
            continue
    if not scopes:
        return set()

    async def params(name: CoreField, value: int) -> dict[str, Any]:
        return await scope_params(DatasetQuery(filters=FilterSet(root=FilterGroup(children=[
            FilterCondition(
                field=CoreFieldRef(name=name), operator=FilterOperator.EQUALS, value=value
            ),
        ]))), reader.registry)

    types = {
        item: await params(CoreField.DOCUMENT_TYPE, item)
        for item in {payee.document_type for payee in found if payee.document_type is not None}
    }
    correspondents = {
        item: await params(CoreField.CORRESPONDENT, item)
        for item in {payee.correspondent for payee in found}
    }
    return {payee for payee in found if _covered(payee, scopes, types, correspondents)}


@router.get("/watch", response_model=WatchResult)
async def read_watch(
    reader: Reader = Depends(),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> WatchResult:
    """Amounts out of the ordinary, amounts that come back, and dates ahead."""
    library = await reader.library()
    settings = _settings(db, owner_id)
    amounts = [
        item for item in library.definitions.values()
        if item.data_type is CustomFieldDataType.MONETARY
    ]
    dates = [
        item for item in library.definitions.values()
        if item.data_type is CustomFieldDataType.DATE
    ]
    # A filter holds twenty conditions, and nobody reads twenty kinds of amounts.
    watched = [
        CustomFieldRef(field_id=item.id) for item in amounts
        if not settings.amount_fields or item.id in settings.amount_fields
    ][:20]
    followed = [
        CustomFieldRef(field_id=item.id) for item in dates if item.id in settings.date_fields
    ]
    today = _today()
    found: dict[signals.Payee, Any] = {}
    if watched:
        found = signals.payees(
            await reader.documents(_any_of(watched, FilterOperator.HAS_VALUE, None)),
            watched, library,
        )
    coming: list[signals.ComingDate] = []
    if followed:
        coming = signals.coming_dates(
            await reader.documents(
                _any_of(followed, FilterOperator.GREATER_OR_EQUAL, today.isoformat())
            ),
            followed, library, today,
        )
    result = WatchResult(
        settings=settings, today=today, coming=coming,
        amount_choices=[WatchChoice(field_id=item.id, name=item.name) for item in amounts],
        date_choices=[WatchChoice(field_id=item.id, name=item.name) for item in dates],
        unusual=signals.unusual_amounts(found, library, today),
        regular=signals.regular_amounts(
            found, library, today, await _expected_payees([*found], reader, db, owner_id)
        ),
    )
    dismissed = set(db.scalars(
        select(DismissedSignal.fingerprint).where(DismissedSignal.owner_id == owner_id)
    ))
    for signal in [*result.unusual, *result.regular, *result.coming]:
        signal.dismissed = signal.id in dismissed
    return result


@router.put("/watch/settings", status_code=204)
async def save_watch_settings(
    data: WatchSettings, registry: MetadataRegistry = Depends(get_metadata_registry),
    db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id),
) -> Response:
    known = {item.id: item.data_type for item in await registry.all_custom_fields()}
    if any(known.get(item) is not CustomFieldDataType.MONETARY for item in data.amount_fields) or (
        any(known.get(item) is not CustomFieldDataType.DATE for item in data.date_fields)
    ):
        raise PaperWrenchError(
            "A chosen field no longer exists or changed type.",
            status_code=422, code=ErrorCode.ANALYSIS_FIELD_GONE,
        )
    db.merge(WatchPreference(owner_id=owner_id, settings_json=data.model_dump_json()))
    db.commit()
    return Response(status_code=204)


@router.put("/watch/dismissed/{fingerprint}", status_code=204)
def dismiss_signal(
    fingerprint: str, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> Response:
    if len(fingerprint) != 64 or not set(fingerprint) <= set("0123456789abcdef"):
        raise NotFoundError("Signal not found.")
    db.merge(DismissedSignal(owner_id=owner_id, fingerprint=fingerprint))
    db.commit()
    return Response(status_code=204)


@router.delete("/watch/dismissed/{fingerprint}", status_code=204)
def restore_signal(
    fingerprint: str, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> Response:
    row = db.get(DismissedSignal, (owner_id, fingerprint))
    if row is not None:
        db.delete(row)
        db.commit()
    return Response(status_code=204)
