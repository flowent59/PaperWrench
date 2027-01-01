"""Contracts of the organization assistant. Everything here is a proposal to review."""

from __future__ import annotations

import re
from enum import StrEnum
from typing import Annotated
from typing import Literal

from pydantic import AfterValidator
from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field

from paperwrench.paperless.models import CustomFieldDataType

#: Documents read for one proposal. Each one is a separate, stoppable request.
MAX_SAMPLE = 60
MAX_DETAILS = 5
MAX_ITEMS = 60
MAX_LABEL = 60


def clean(label: str) -> str:
    """One line without control characters. An empty result is not a name."""
    text = " ".join(re.sub(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e]", " ", label).split())
    if not text:
        raise ValueError("empty name")
    return text


Label = Annotated[str, Field(min_length=1, max_length=MAX_LABEL), AfterValidator(clean)]
Language = Literal["en", "fr"]


class ItemKind(StrEnum):
    TYPE = "document_type"
    TAG = "tag"
    FIELD = "custom_field"


class DetailFormat(StrEnum):
    TEXT = "text"
    AMOUNT = "amount"
    DATE = "date"

    @property
    def data_type(self) -> CustomFieldDataType:
        return {
            DetailFormat.TEXT: CustomFieldDataType.STRING,
            DetailFormat.AMOUNT: CustomFieldDataType.MONETARY,
            DetailFormat.DATE: CustomFieldDataType.DATE,
        }[self]


class Overview(BaseModel):
    """The state of the base, without any AI."""

    documents: int
    without_type: int
    #: Tags carried by a single document, inbox tags left out.
    tags_used_once: int
    close_names: int


class SampleItem(BaseModel):
    document_id: int
    title: str | None
    #: Exactly what would be sent about this document.
    text: str
    shortened: bool
    masked: int


class Sample(BaseModel):
    #: Documents of the whole base, of which ``items`` is a varied part.
    total: int
    items: list[SampleItem]


class Agreed(BaseModel):
    model_config = ConfigDict(extra="forbid")
    #: The provider the user agreed to. A changed configuration needs a new agreement.
    host: str = Field(min_length=1, max_length=300)
    model: str = Field(min_length=1, max_length=200)
    #: The names are proposed in the language of the interface.
    language: Language


class Detail(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Label
    format: DetailFormat


class Reading(BaseModel):
    """What the model said about one document: labels, never a value or a passage."""

    model_config = ConfigDict(extra="forbid")
    document_id: int = Field(gt=0)
    kind: Label | None = None
    subject: Label | None = None
    details: list[Detail] = Field(default_factory=list, max_length=MAX_DETAILS)


Readings = Annotated[list[Reading], Field(min_length=1, max_length=MAX_SAMPLE)]


class ProposalRequest(Agreed):
    readings: Readings


class PlanItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: ItemKind
    name: Label
    #: Custom fields only.
    data_type: CustomFieldDataType | None = None
    #: The item of this name that Paperless already has.
    existing_id: int | None = None
    #: Documents of the sample it stands on, counted here and not by the model.
    documents: int = Field(default=0, ge=0, le=MAX_SAMPLE)
    #: Other words the documents were read with.
    seen_as: list[Label] = Field(default_factory=list, max_length=5)
    #: False once the user has set it aside.
    kept: bool = True


class Proposal(BaseModel):
    items: list[PlanItem]


class Draft(BaseModel):
    """What is kept between two visits."""

    model_config = ConfigDict(extra="forbid")
    source: Literal["ai", "starter", "assistant"]
    #: Documents of the base when the sample was chosen.
    total: int = Field(default=0, ge=0)
    read: int = Field(default=0, ge=0, le=MAX_SAMPLE)
    items: list[PlanItem] = Field(min_length=1, max_length=MAX_ITEMS)


class NewItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: ItemKind
    name: Label
    data_type: Literal["string", "monetary", "date"] | None = None


class CreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[NewItem] = Field(min_length=1, max_length=MAX_ITEMS)


class CreationStatus(StrEnum):
    CREATED = "created"
    EXISTS = "exists"
    #: This Paperless account may not create it.
    FORBIDDEN = "forbidden"
    #: Paperless refused the name.
    REFUSED = "refused"
    #: Paperless stopped answering: created or not, asking again is safe.
    UNKNOWN = "unknown"


class Creation(BaseModel):
    kind: ItemKind
    name: str
    status: CreationStatus


class CreationResult(BaseModel):
    items: list[Creation]
