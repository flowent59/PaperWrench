"""Quality page counts are explicitly scoped to evaluated documents."""

from __future__ import annotations

from pydantic import BaseModel
from pydantic import Field

from paperwrench.filters.model import DatasetQuery
from paperwrench.schemas.model import RuleResult
from paperwrench.schemas.model import SchemaRule
from paperwrench.transformations.model import Operation


class QualityFinding(BaseModel):
    document_id: int
    title: str
    rule: RuleResult


class QualityRuleSummary(BaseModel):
    rule_index: int
    violation_count: int
    exact_query: DatasetQuery | None
    page_document_ids: list[int]


class QualityPage(BaseModel):
    schema_id: int
    schema_name: str
    items: list[QualityFinding]
    rules: list[QualityRuleSummary]
    page: int
    page_size: int
    page_count: int
    dataset_total: int
    evaluated_count: int
    violation_count: int


class ScanFinding(BaseModel):
    """A violation as scanned. Values are hidden once the document is unavailable."""

    document_id: int
    title: str | None
    available: bool
    rule: RuleResult
    #: Other documents with the same values, for a uniqueness rule.
    related_document_ids: list[int] = Field(default_factory=list)
    related_count: int = 0


class ScanFindingPage(BaseModel):
    #: The rules that were scanned, which a later edit does not change.
    rules: list[SchemaRule]
    #: The schema was edited after this scan.
    outdated: bool
    items: list[ScanFinding]
    page: int
    page_size: int
    total: int
    page_count: int


class CorrectionProposal(BaseModel):
    operation: Operation
    #: Documents this operation brings into conformance, all pages included.
    total: int
    #: The first of them, ready for one preview.
    document_ids: list[int]


class CorrectionPlan(BaseModel):
    violations: int
    proposals: list[CorrectionProposal]
