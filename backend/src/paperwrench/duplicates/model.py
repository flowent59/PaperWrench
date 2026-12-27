"""Duplicate search criteria, groups and review contracts."""

from __future__ import annotations

from enum import StrEnum
from typing import Any
from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import model_validator

from paperwrench.filters.model import CoreField
from paperwrench.filters.model import CoreFieldRef
from paperwrench.filters.model import CustomFieldRef
from paperwrench.filters.model import DatasetQuery
from paperwrench.filters.model import FieldRef

#: A larger group says the criteria are too broad, not that 51 files are copies.
MAX_GROUP = 50


class Criterion(StrEnum):
    CORRESPONDENT = "correspondent"
    REFERENCE = "reference"
    DATE = "date"
    AMOUNT = "amount"
    TITLE = "title"


class DuplicateCriteria(BaseModel):
    """Two documents are candidates when they share every value of one combination."""

    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    combinations: list[list[Criterion]] = Field(min_length=1, max_length=5)
    reference_field: CustomFieldRef | None = None
    amount_field: CustomFieldRef | None = None
    date_field: FieldRef = Field(default_factory=lambda: CoreFieldRef(name=CoreField.CREATED))

    @model_validator(mode="after")
    def selective(self) -> DuplicateCriteria:
        used = {item for combination in self.combinations for item in combination}
        if (Criterion.REFERENCE in used and self.reference_field is None) or (
            Criterion.AMOUNT in used and self.amount_field is None
        ):
            raise ValueError("Choose the field that holds the reference or the amount.")
        seen: set[frozenset[Criterion]] = set()
        for combination in self.combinations:
            chosen = frozenset(combination)
            if len(chosen) != len(combination) or chosen in seen:
                raise ValueError("Combinations and their criteria must be different.")
            seen.add(chosen)
            # A shared amount, date or correspondent alone is ordinary.
            if not chosen & {Criterion.REFERENCE, Criterion.TITLE} and not chosen >= {
                Criterion.AMOUNT, Criterion.DATE,
            }:
                raise ValueError("Each combination needs a reference, a title, or amount and date.")
        return self


class DuplicateSearch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: DatasetQuery = Field(default_factory=DatasetQuery)
    criteria: DuplicateCriteria


Decision = Literal["duplicates", "not_duplicates"]
#: ``changed``: a decision exists, but the compared values moved since.
ReviewState = Literal["open", "changed", "duplicates", "not_duplicates"]


class GroupReview(BaseModel):
    state: ReviewState
    decision: Decision | None = None
    reference_document_id: int | None = None


class GroupReason(BaseModel):
    combination: list[Criterion]
    document_ids: list[int]


class GroupSummary(BaseModel):
    key: str
    size: int
    oversized: bool
    #: First titles still visible to this user; ``None`` when unavailable.
    titles: list[str | None]
    review: GroupReview


class GroupPage(BaseModel):
    items: list[GroupSummary]
    page: int
    page_size: int
    total: int
    page_count: int
    counts: dict[str, int]


class NamedReference(BaseModel):
    id: int
    #: ``None`` when this user cannot see the object.
    name: str | None


class GroupMember(BaseModel):
    document_id: int
    available: bool
    title: str | None = None
    original_file_name: str | None = None
    correspondent: NamedReference | None = None
    document_type: NamedReference | None = None
    added: str | None = None
    #: Observed value of each criterion, before normalization.
    values: dict[Criterion, Any] = Field(default_factory=dict)
    #: Members Paperless itself reports as the same file.
    identical_to: list[int] = Field(default_factory=list)


class GroupDetail(BaseModel):
    key: str
    size: int
    members: list[GroupMember]
    reasons: list[GroupReason]
    review: GroupReview
    #: A member changed or became unavailable since the scan.
    outdated: bool


class ReviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Decision
    reference_document_id: int | None = None

    @model_validator(mode="after")
    def reference_only_for_duplicates(self) -> ReviewInput:
        if self.decision == "not_duplicates" and self.reference_document_id is not None:
            raise ValueError("Different documents have no reference.")
        return self
