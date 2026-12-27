"""Read-only schema violations: one page at a time, or over the whole scope."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Query
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy.orm import Session

from paperwrench.api.deps import get_metadata_registry
from paperwrench.api.deps import get_owner_id
from paperwrench.api.deps import get_paperless_client
from paperwrench.api.v1.documents import build_query_params
from paperwrench.api.v1.schemas import _definition
from paperwrench.api.v1.schemas import _row
from paperwrench.db.models import QualityScanEntry
from paperwrench.db.session import get_db
from paperwrench.errors import NotFoundError
from paperwrench.filters import DatasetPageRequest
from paperwrench.filters import build_catalog
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.quality.model import CorrectionPlan
from paperwrench.quality.model import CorrectionProposal
from paperwrench.quality.model import QualityFinding
from paperwrench.quality.model import QualityPage
from paperwrench.quality.model import QualityRuleSummary
from paperwrench.quality.model import ScanFinding
from paperwrench.quality.model import ScanFindingPage
from paperwrench.quality.scan import candidate_fixes
from paperwrench.quality.scan import rule_bucket
from paperwrench.quality.service import exact_rule_query
from paperwrench.scans import service as scans
from paperwrench.scans.model import ScanKind
from paperwrench.scans.model import ScanView
from paperwrench.schemas.model import RuleResult
from paperwrench.schemas.model import RuleStatus
from paperwrench.schemas.model import SchemaDefinition
from paperwrench.schemas.service import evaluate_document
from paperwrench.schemas.service import validate_rules

router = APIRouter(prefix="/quality", tags=["quality"])


@router.get("/schemas/{schema_id}", response_model=QualityPage)
async def quality_page(
    schema_id: int,
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=25, le=100),
    db: Session = Depends(get_db),
    client: PaperlessClient = Depends(get_paperless_client),
    registry: MetadataRegistry = Depends(get_metadata_registry),
    owner_id: int = Depends(get_owner_id),
) -> QualityPage:
    schema = _definition(_row(db, schema_id, owner_id))
    catalog = await build_catalog(registry)
    validate_rules(schema.rules, catalog)
    definitions = {field.id: field for field in await registry.all_custom_fields()}
    request = DatasetPageRequest(
        **schema.applies_when.model_dump(exclude_none=True), page=page, page_size=page_size
    )
    params = await build_query_params(request, registry=registry)
    batch = await client.list_documents(params=params, page=page, page_size=page_size)
    evaluated = [evaluate_document(schema, document, definitions) for document in batch.results]
    findings = [
        QualityFinding(document_id=document.document_id, title=document.title, rule=rule)
        for document in evaluated
        for rule in document.rules
        if rule.status is RuleStatus.FAIL
    ]
    summaries = [
        QualityRuleSummary(
            rule_index=index,
            violation_count=sum(1 for item in findings if item.rule.rule_index == index),
            exact_query=exact_rule_query(schema, rule, catalog),
            page_document_ids=sorted(
                {item.document_id for item in findings if item.rule.rule_index == index}
            ),
        )
        for index, rule in enumerate(schema.rules)
    ]
    return QualityPage(
        schema_id=schema_id,
        schema_name=schema.name,
        items=findings,
        rules=summaries,
        page=page,
        page_size=page_size,
        page_count=(batch.count + page_size - 1) // page_size,
        dataset_total=batch.count,
        evaluated_count=len(evaluated),
        violation_count=len(findings),
    )


FINDINGS_PER_PAGE = 25
MAX_RELATED = 20
#: A preview reads explicit IDs one by one, within its time limit.
MAX_CORRECTED = 500


@router.post("/schemas/{schema_id}/scans", response_model=ScanView, status_code=201)
def start_schema_scan(
    schema_id: int, db: Session = Depends(get_db), owner_id: int = Depends(get_owner_id)
) -> ScanView:
    definition = _definition(_row(db, schema_id, owner_id)).model_dump_json()
    return scans.start(
        db, owner_id, ScanKind.SCHEMA, schema_id, definition, scans.digest(definition)
    )


@router.get("/scans/{scan_id}/findings", response_model=ScanFindingPage)
async def scan_findings(
    scan_id: str,
    rule_index: int = Query(ge=0),
    page: int = Query(1, ge=1),
    client: PaperlessClient = Depends(get_paperless_client),
    db: Session = Depends(get_db),
    owner_id: int = Depends(get_owner_id),
) -> ScanFindingPage:
    scan = scans.completed(db, scan_id, owner_id, ScanKind.SCHEMA)
    schema = SchemaDefinition.model_validate_json(scan.definition_json)
    entries = QualityScanEntry
    matching = (entries.scan_id == scan_id, entries.bucket == rule_bucket(rule_index))
    total = db.scalar(select(func.count()).select_from(entries).where(*matching)) or 0
    rows = db.scalars(
        select(entries).where(*matching).order_by(entries.key, entries.document_id)
        .offset((page - 1) * FINDINGS_PER_PAGE).limit(FINDINGS_PER_PAGE)
    ).all()
    visible = await scans.read_visible(client, [row.document_id for row in rows])
    items: list[ScanFinding] = []
    for row in rows:
        rule = RuleResult.model_validate_json(row.payload_json or "{}")
        document = visible.get(row.document_id)
        if document is None:
            rule = rule.model_copy(update={"actual": None, "expected": None})
        related: list[int] = []
        related_count = 0
        if row.key:
            others = (*matching, entries.key == row.key, entries.document_id != row.document_id)
            related = list(db.scalars(
                select(entries.document_id).where(*others)
                .order_by(entries.document_id).limit(MAX_RELATED)
            ))
            related_count = db.scalar(
                select(func.count()).select_from(entries).where(*others)
            ) or 0
        items.append(ScanFinding(
            document_id=row.document_id, title=document.title if document else None,
            available=document is not None, rule=rule,
            related_document_ids=related, related_count=related_count,
        ))
    current = _definition(_row(db, scan.target_id, owner_id)).model_dump_json()
    return ScanFindingPage(
        rules=schema.rules, outdated=current != scan.definition_json, items=items,
        page=page, page_size=FINDINGS_PER_PAGE, total=total,
        page_count=(total + FINDINGS_PER_PAGE - 1) // FINDINGS_PER_PAGE,
    )


@router.get("/scans/{scan_id}/corrections", response_model=CorrectionPlan)
def scan_corrections(
    scan_id: str,
    rule_index: int = Query(ge=0),
    db: Session = Depends(get_db),
    owner_id: int = Depends(get_owner_id),
) -> CorrectionPlan:
    """Operations to review in a normal preview. This route changes nothing."""
    scan = scans.completed(db, scan_id, owner_id, ScanKind.SCHEMA)
    rules = SchemaDefinition.model_validate_json(scan.definition_json).rules
    if rule_index >= len(rules):
        raise NotFoundError("Rule not found in this scan.")
    entries = QualityScanEntry
    matching = (entries.scan_id == scan_id, entries.bucket == rule_bucket(rule_index))
    counts: dict[str, int] = {row[0]: row[1] for row in db.execute(
        select(entries.tag, func.count()).where(*matching).group_by(entries.tag)
    )}
    return CorrectionPlan(
        violations=sum(counts.values()),
        proposals=[
            CorrectionProposal(
                operation=operation, total=counts[name],
                document_ids=list(db.scalars(
                    select(entries.document_id).where(*matching, entries.tag == name)
                    .order_by(entries.document_id).limit(MAX_CORRECTED)
                )),
            )
            for name, operation in candidate_fixes(rules[rule_index]).items()
            if counts.get(name)
        ],
    )
