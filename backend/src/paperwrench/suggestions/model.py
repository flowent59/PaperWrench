"""Suggestion contracts. A suggestion is a proposal to review, never a write."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated
from typing import Any

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import model_validator

from paperwrench.jobs.model import CreateRollback
from paperwrench.transformations.model import Targets

#: Documents proposed for one round. Each one is a separate, stoppable request.
MAX_DOCUMENTS = 10
MAX_FIELDS = 10

FieldIds = Annotated[list[Annotated[int, Field(gt=0)]], Field(min_length=1, max_length=MAX_FIELDS)]


class SuggestionStatus(BaseModel):
    """What the browser may know about the provider. The key is never part of it."""

    enabled: bool
    host: str | None = None
    model: str | None = None
    masking: bool = True
    max_characters: int = 0
    remaining_today: int = 0


class CandidateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    targets: Targets
    field_ids: FieldIds


class Candidate(BaseModel):
    document_id: int
    title: str | None
    field_ids: list[int]
    #: Exactly what would be sent about this document.
    text: str
    shortened: bool
    masked: int


class Candidates(BaseModel):
    #: Size of the whole selection, of which ``examined`` documents were read.
    total: int
    examined: int
    items: list[Candidate]


class SuggestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    field_ids: FieldIds
    #: The provider the user agreed to. A changed configuration needs a new agreement.
    host: str = Field(min_length=1, max_length=300)
    model: str = Field(min_length=1, max_length=200)


class Rejection(StrEnum):
    """Why an answer of the model is not shown as a suggestion."""

    NOT_FOUND = "not_found"
    NO_EVIDENCE = "no_evidence"
    INVALID_VALUE = "invalid_value"
    MISMATCH = "mismatch"


class Suggestion(BaseModel):
    field_id: int
    value: Any = None
    #: Words of the document the model relied on, checked to be really there.
    evidence: str | None = None
    #: The value itself can be read in the evidence, not only deduced from it.
    literal: bool = False
    rejection: Rejection | None = None


class DocumentSuggestions(BaseModel):
    document_id: int
    revision: str
    items: list[Suggestion]


class AcceptedValue(BaseModel):
    model_config = ConfigDict(extra="forbid")
    field_id: int = Field(gt=0)
    value: str | int | bool


class AcceptedDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document_id: int = Field(gt=0)
    revision: str = Field(min_length=1, max_length=64)
    values: list[AcceptedValue] = Field(min_length=1, max_length=MAX_FIELDS)

    @model_validator(mode="after")
    def unique_fields(self) -> AcceptedDocument:
        if len({item.field_id for item in self.values}) != len(self.values):
            raise ValueError("Each field may appear only once")
        return self


class AcceptedSuggestions(BaseModel):
    """The values a person ticked. They go through the ordinary preview."""

    model_config = ConfigDict(extra="forbid")
    documents: list[AcceptedDocument] = Field(min_length=1, max_length=MAX_DOCUMENTS)

    @model_validator(mode="after")
    def unique_documents(self) -> AcceptedSuggestions:
        if len({item.document_id for item in self.documents}) != len(self.documents):
            raise ValueError("Each document may appear only once")
        return self


class ApplySuggestions(CreateRollback):
    """Same confirmation as a rollback: a staged preview, never caller-supplied values."""
