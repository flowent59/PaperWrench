"""Whole-scope schema checks: violations, uniqueness and safe corrections."""

from __future__ import annotations

from typing import Any

from sqlalchemy import delete
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy import update
from sqlalchemy.orm import Session

from paperwrench.db.models import QualityScanEntry as Row
from paperwrench.filters import build_catalog
from paperwrench.filters.model import DatasetQuery
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.scans.model import Entry
from paperwrench.scans.service import digest
from paperwrench.schemas.model import CompareOperator
from paperwrench.schemas.model import CompareRule
from paperwrench.schemas.model import EqualsRule
from paperwrench.schemas.model import PatternRule
from paperwrench.schemas.model import RuleStatus
from paperwrench.schemas.model import SchemaDefinition
from paperwrench.schemas.model import SchemaRule
from paperwrench.schemas.model import UniqueRule
from paperwrench.schemas.service import evaluate_document
from paperwrench.schemas.service import matches_format
from paperwrench.schemas.service import unique_values
from paperwrench.schemas.service import validate_rules
from paperwrench.transformations import evaluate
from paperwrench.transformations.model import CopyOperation
from paperwrench.transformations.model import ExplicitTargets
from paperwrench.transformations.model import NormalizeOperation
from paperwrench.transformations.model import Operation
from paperwrench.transformations.model import ResultStatus
from paperwrench.transformations.model import SetOperation
from paperwrench.transformations.model import Transformation

#: Longest observed text kept in a finding.
MAX_OBSERVED = 500


def rule_bucket(index: int) -> str:
    return f"rule:{index}"


def _key_bucket(index: int) -> str:
    return f"unique:{index}"


def candidate_fixes(rule: SchemaRule) -> dict[str, Operation]:
    """Operations whose result follows from the rule alone. Nothing is guessed.

    A monetary literal has no currency and a missing value has no source, so
    neither gets a proposal.
    """
    if isinstance(rule, EqualsRule):
        if rule.field_type == "monetary":
            return {}
        return {"set": SetOperation(field=rule.field, value=rule.value)}
    if isinstance(rule, CompareRule) and rule.operator is CompareOperator.EQUALS:
        return {
            "copy": CopyOperation(
                operation="copy", field=rule.field, source_field=rule.other_field
            )
        }
    if isinstance(rule, PatternRule):
        return {
            mode: NormalizeOperation(operation="normalize", field=rule.field, mode=mode)
            for mode in ("trim", "spaces", "upper", "lower")
        }
    return {}


def find_fix(rule: SchemaRule, document: Document, definitions: dict[int, CustomField]) -> str:
    """The first operation that makes this document satisfy the rule, or ``""``."""
    if document.user_can_change is not True:
        return ""
    for name, operation in candidate_fixes(rule).items():
        spec = Transformation(
            targets=ExplicitTargets(document_ids=[document.id]), operations=[operation]
        )
        change = evaluate(document, spec, definitions).changes[0]
        if change.status is not ResultStatus.CHANGE or change.intended is None:
            continue
        if isinstance(rule, PatternRule) and not matches_format(rule, change.intended.raw):
            continue
        return name
    return ""


class SchemaHandler:
    def __init__(self, schema: SchemaDefinition, definitions: dict[int, CustomField]) -> None:
        self.schema = schema
        self.definitions = definitions

    @classmethod
    async def build(cls, definition: str, registry: MetadataRegistry) -> SchemaHandler:
        schema = SchemaDefinition.model_validate_json(definition)
        validate_rules(schema.rules, await build_catalog(registry))
        return cls(schema, {field.id: field for field in await registry.all_custom_fields()})

    @property
    def query(self) -> DatasetQuery:
        return self.schema.applies_when

    def stage(self, document: Document) -> list[Entry]:
        entries: list[Entry] = []
        for result in evaluate_document(self.schema, document, self.definitions).rules:
            rule = self.schema.rules[result.rule_index]
            if isinstance(rule, UniqueRule):
                values = unique_values(rule, document, self.definitions)
                if values is None:
                    continue
                result.status = RuleStatus.FAIL
                result.code = "NOT_UNIQUE"
                result.actual = [value[:MAX_OBSERVED] for value in values]
                # Only a violation if another document shares the key: see finish().
                entries.append(Entry(
                    _key_bucket(result.rule_index), document.id, digest(values),
                    payload=result.model_dump_json(),
                ))
            elif result.status is RuleStatus.FAIL:
                if isinstance(result.actual, str):
                    result.actual = result.actual[:MAX_OBSERVED]
                entries.append(Entry(
                    rule_bucket(result.rule_index), document.id,
                    tag=find_fix(rule, document, self.definitions),
                    payload=result.model_dump_json(),
                ))
        return entries

    def finish(self, session: Session, scan_id: str) -> dict[str, Any]:
        for index, rule in enumerate(self.schema.rules):
            if not isinstance(rule, UniqueRule):
                continue
            staged = (Row.scan_id == scan_id, Row.bucket == _key_bucket(index))
            shared = (
                select(Row.key).where(*staged).group_by(Row.key).having(func.count() > 1)
            )
            session.execute(
                delete(Row).where(*staged, Row.key.not_in(shared))
                .execution_options(synchronize_session=False)
            )
            session.execute(
                update(Row).where(*staged).values(bucket=rule_bucket(index))
                .execution_options(synchronize_session=False)
            )
        counts: dict[str, int] = {row[0]: row[1] for row in session.execute(
            select(Row.bucket, func.count()).where(Row.scan_id == scan_id).group_by(Row.bucket)
        )}
        return {
            "violations": [
                counts.get(rule_bucket(index), 0) for index in range(len(self.schema.rules))
            ],
            "documents": session.scalar(
                select(func.count(Row.document_id.distinct())).where(Row.scan_id == scan_id)
            ),
        }


__all__ = ["SchemaHandler", "candidate_fixes", "find_fix", "rule_bucket"]
