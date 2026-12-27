"""Duplicate scan staging and private review decisions.

Compared values are stored as digests. Titles and metadata are read again from
Paperless with the current user's rights each time a group is shown.
"""

from __future__ import annotations

from collections.abc import Iterator
from itertools import groupby
from typing import Any

from sqlalchemy import delete
from sqlalchemy import func
from sqlalchemy import insert
from sqlalchemy import select
from sqlalchemy.orm import Session

from paperwrench.db.models import DuplicateGroup
from paperwrench.db.models import QualityScanEntry as Row
from paperwrench.duplicates.engine import NORMALIZATION_VERSION
from paperwrench.duplicates.engine import group
from paperwrench.duplicates.engine import observed_values
from paperwrench.duplicates.model import DuplicateCriteria
from paperwrench.duplicates.model import DuplicateSearch
from paperwrench.filters import build_catalog
from paperwrench.filters.catalog import FieldCatalog
from paperwrench.filters.catalog import FieldType
from paperwrench.filters.model import DatasetQuery
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.scans.model import Entry
from paperwrench.scans.service import digest
from paperwrench.schemas.service import resolve
from paperwrench.schemas.service import resolve_date

VALUES = "values"
MEMBER = "member"


def block_bucket(index: int) -> str:
    return f"block:{index}"


def validate_criteria(criteria: DuplicateCriteria, catalog: FieldCatalog) -> None:
    if criteria.reference_field is not None:
        resolve(criteria.reference_field, FieldType.TEXT, catalog)
    if criteria.amount_field is not None:
        resolve(criteria.amount_field, FieldType.MONETARY, catalog)
    resolve_date(criteria.date_field, catalog)


def criteria_fingerprint(criteria: DuplicateCriteria) -> str:
    """Identity of what is compared. Labels, order and scope are not part of it."""
    return digest({
        "version": criteria.version,
        "normalization": NORMALIZATION_VERSION,
        "combinations": sorted(sorted(item) for item in criteria.combinations),
        "reference": criteria.reference_field and criteria.reference_field.key,
        "amount": criteria.amount_field and criteria.amount_field.key,
        "date": criteria.date_field.key,
    })


def values_digest(
    document: Document, criteria: DuplicateCriteria, definitions: dict[int, CustomField]
) -> str:
    used = {item for combination in criteria.combinations for item in combination}
    values = observed_values(document, criteria, definitions)
    return digest({item: values[item][1] for item in used})


def members_digest(values: dict[int, str]) -> str:
    return digest(sorted(values.items()))


class DuplicateHandler:
    def __init__(self, search: DuplicateSearch, definitions: dict[int, CustomField]) -> None:
        self.search = search
        self.definitions = definitions

    @classmethod
    async def build(cls, definition: str, registry: MetadataRegistry) -> DuplicateHandler:
        search = DuplicateSearch.model_validate_json(definition)
        validate_criteria(search.criteria, await build_catalog(registry))
        return cls(search, {field.id: field for field in await registry.all_custom_fields()})

    @property
    def query(self) -> DatasetQuery:
        return self.search.query

    def stage(self, document: Document) -> list[Entry]:
        criteria = self.search.criteria
        values = observed_values(document, criteria, self.definitions)
        entries: list[Entry] = []
        for index, combination in enumerate(criteria.combinations):
            shared = {item: values[item][1] for item in combination}
            # A missing value never brings documents together.
            if None not in shared.values():
                entries.append(Entry(block_bucket(index), document.id, digest(shared)))
        if entries:
            entries.append(Entry(
                VALUES, document.id, values_digest(document, criteria, self.definitions)
            ))
        return entries

    def finish(self, session: Session, scan_id: str) -> dict[str, Any]:
        indexes = range(len(self.search.criteria.combinations))
        for index in indexes:
            staged = (Row.scan_id == scan_id, Row.bucket == block_bucket(index))
            shared = select(Row.key).where(*staged).group_by(Row.key).having(func.count() > 1)
            session.execute(
                delete(Row).where(*staged, Row.key.not_in(shared))
                .execution_options(synchronize_session=False)
            )

        def blocks() -> Iterator[list[int]]:
            rows = session.execute(
                select(Row.bucket, Row.key, Row.document_id)
                .where(Row.scan_id == scan_id, Row.bucket.in_([block_bucket(i) for i in indexes]))
                .order_by(Row.bucket, Row.key)
                .execution_options(yield_per=1000)
            )
            for _, found in groupby(rows, key=lambda row: (row.bucket, row.key)):
                yield [row.document_id for row in found]

        groups = group(blocks())
        values = {row[0]: row[1] for row in session.execute(
            select(Row.document_id, Row.key)
            .where(Row.scan_id == scan_id, Row.bucket == VALUES)
        )}
        group_rows: list[dict[str, Any]] = []
        member_rows: list[dict[str, Any]] = []
        for members in groups:
            key = digest(members)
            group_rows.append({
                "scan_id": scan_id, "group_key": key, "size": len(members),
                "values_fingerprint": members_digest({item: values[item] for item in members}),
            })
            member_rows += [
                {"scan_id": scan_id, "bucket": MEMBER, "document_id": item, "key": key, "tag": ""}
                for item in members
            ]
        session.execute(delete(Row).where(Row.scan_id == scan_id, Row.bucket == VALUES))
        if group_rows:
            session.execute(insert(DuplicateGroup), group_rows)
            session.execute(insert(Row), member_rows)
        return {"groups": len(group_rows), "documents": len(member_rows)}


__all__ = [
    "MEMBER", "DuplicateHandler", "block_bucket", "criteria_fingerprint", "members_digest",
    "validate_criteria", "values_digest",
]
