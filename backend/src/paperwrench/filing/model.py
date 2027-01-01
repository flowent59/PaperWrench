"""Contracts of filing. Everything is a proposal until the ordinary preview is applied."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated
from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import model_validator

from paperwrench.organization.model import MAX_ITEMS
from paperwrench.organization.model import ItemKind
from paperwrench.organization.model import Label
from paperwrench.organization.model import Language
from paperwrench.organization.model import Reading
from paperwrench.suggestions.model import MAX_FIELDS
from paperwrench.suggestions.model import AcceptedValue
from paperwrench.transformations.model import Targets

#: Documents of one round. The rest is for the next one.
MAX_DOCUMENTS = 5000
#: Names offered to the model, the most used first: a small one is lost beyond that.
MAX_NAMES = 100
PAGE_SIZE = 20

Id = Annotated[int, Field(gt=0)]


class FilingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    targets: Targets
    #: What is asked about each document.
    types: bool = True
    tags: bool = True
    field_ids: list[Id] = Field(default_factory=list, max_length=MAX_FIELDS)
    #: Also propose another type or value where there is one. Tags are only ever added.
    replace: bool = False

    @model_validator(mode="after")
    def asks_something(self) -> FilingRequest:
        if not (self.types or self.tags or self.field_ids):
            raise ValueError("Choose what to fill")
        if len(set(self.field_ids)) != len(self.field_ids):
            raise ValueError("Each field may appear only once")
        return self


class FilingStatus(StrEnum):
    WAITING = "waiting"
    PROPOSED = "proposed"
    #: Read, without anything certain enough to propose.
    UNSURE = "unsure"
    FAILED = "failed"


class FilingSource(StrEnum):
    AI = "ai"
    #: Deposited by an assistant connected through MCP.
    ASSISTANT = "assistant"


class FilingView(BaseModel):
    source: FilingSource
    types: bool
    tags: bool
    field_ids: list[int]
    replace: bool
    waiting: int = 0
    proposed: int = 0
    unsure: int = 0
    failed: int = 0
    #: Documents that the preview would change, refusals left out.
    kept: int = 0


class Started(BaseModel):
    filing: FilingView
    #: Documents of the selection, of which those with nothing to fill are left out.
    matched: int


class SampleText(BaseModel):
    document_id: int
    title: str | None
    text: str


class Hint(BaseModel):
    """One proposed name, with the words of the document that suggest it."""

    id: int
    evidence: str


class FieldHint(BaseModel):
    field_id: int
    value: str | int | bool
    evidence: str
    #: Not read in the document: shown, never ticked in advance.
    doubtful: bool = False


class Proposal(BaseModel):
    document_type: Hint | None = None
    tags: list[Hint] = Field(default_factory=list)
    fields: list[FieldHint] = Field(default_factory=list)
    #: What the model calls a document that no existing name suits.
    unnamed: Reading | None = None
    #: Fields created since this document was read: only they are asked next.
    new_fields: list[int] = Field(default_factory=list)

    @property
    def names(self) -> bool:
        return self.document_type is not None or bool(self.tags)

    @property
    def empty(self) -> bool:
        return self.document_type is None and not self.tags and not self.fields


class Choice(BaseModel):
    """What would be written. Starts as the proposal; the person corrects or refuses it."""

    model_config = ConfigDict(extra="forbid")
    kept: bool = True
    document_type: Id | None = None
    tag_ids: list[Id] = Field(default_factory=list, max_length=50)
    values: list[AcceptedValue] = Field(default_factory=list, max_length=MAX_FIELDS)

    @model_validator(mode="after")
    def unique(self) -> Choice:
        fields = [item.field_id for item in self.values]
        if len(set(fields)) != len(fields) or len(set(self.tag_ids)) != len(self.tag_ids):
            raise ValueError("Each name may appear only once")
        return self

    @property
    def empty(self) -> bool:
        return self.document_type is None and not self.tag_ids and not self.values


class Current(BaseModel):
    """What the document has now."""

    document_type: int | None
    tag_ids: list[int]


class FilingItem(BaseModel):
    document_id: int
    #: Null when the document can no longer be opened.
    title: str | None
    status: FilingStatus
    error_code: str | None
    current: Current | None
    proposal: Proposal
    choice: Choice


class FilingPage(BaseModel):
    items: list[FilingItem]
    total: int
    page_count: int


class ReadNext(BaseModel):
    model_config = ConfigDict(extra="forbid")
    #: The provider the user agreed to.
    host: str = Field(min_length=1, max_length=300)
    model: str = Field(min_length=1, max_length=200)
    #: Missing names are proposed in the language of the interface.
    language: Language = "en"


class Example(BaseModel):
    document_id: int
    title: str | None


class MissingName(BaseModel):
    """A name that several documents of the round call for."""

    kind: ItemKind
    name: str
    #: Custom fields only.
    data_type: str | None
    #: Paperless has it, but the two readings did not agree on it.
    existing_id: int | None
    documents: int
    examples: list[Example] = Field(default_factory=list)


class AcceptedName(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: ItemKind
    #: The name as it was proposed, then as the person wants it.
    proposed: Label
    name: Label
    data_type: Literal["string", "monetary", "date"] | None = None


class AcceptNames(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[AcceptedName] = Field(min_length=1, max_length=MAX_ITEMS)
