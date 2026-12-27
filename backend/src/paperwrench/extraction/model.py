"""Closed extraction language: one pattern, one capture group, one conversion."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated
from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import model_validator

MAX_PATTERN_LENGTH = 500
MAX_TEXT_LENGTH = 1_000_000
MAX_MATCHES = 20
MAX_CAPTURE_LENGTH = 1_000

DecimalSeparator = Literal["comma", "dot"]
ThousandsSeparator = Literal["none", "space", "dot", "comma", "apostrophe"]
DateOrder = Literal["dmy", "mdy", "ymd", "my", "ym"]
MonthNames = Literal["fr", "en"]


class TextConversion(BaseModel):
    """Keep the captured text, with surrounding and repeated spaces removed."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["text"] = "text"


class IntegerConversion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["integer"] = "integer"
    thousands: ThousandsSeparator = "none"


class MonetaryConversion(BaseModel):
    """The currency and separators are declared, never read from the document."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["monetary"] = "monetary"
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    decimal: DecimalSeparator
    thousands: ThousandsSeparator = "none"

    @model_validator(mode="after")
    def distinct_separators(self) -> MonetaryConversion:
        if self.thousands == self.decimal:
            raise ValueError("Decimal and thousands separators must differ")
        return self


class DateConversion(BaseModel):
    """``my`` and ``ym`` read a period and store the first day of its month."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["date"] = "date"
    order: DateOrder
    month_names: MonthNames | None = None


Conversion = Annotated[
    TextConversion | IntegerConversion | MonetaryConversion | DateConversion,
    Field(discriminator="kind"),
]


class ExtractionPattern(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    pattern: str = Field(min_length=1, max_length=MAX_PATTERN_LENGTH)
    group: int = Field(default=1, ge=1, le=20)
    ignore_case: bool = False
    # Several matches are ambiguous. Opting in accepts them only when every one
    # of them converts to the same value, such as a reference on each page.
    accept_identical: bool = False
    conversion: Conversion


class ExtractionStatus(StrEnum):
    NONE = "none"
    UNIQUE = "unique"
    MULTIPLE = "multiple"
    ERROR = "error"


class ExtractionErrorCode(StrEnum):
    INVALID_PATTERN = "INVALID_PATTERN"
    TEXT_TOO_LONG = "TEXT_TOO_LONG"
    CAPTURE_EMPTY = "CAPTURE_EMPTY"
    CAPTURE_TOO_LONG = "CAPTURE_TOO_LONG"
    CONVERSION_FAILED = "CONVERSION_FAILED"


class ExtractionMatch(BaseModel):
    """One occurrence. Its text is for display only and must not be logged."""

    start: int
    end: int
    text: str
    value: str | int | None = None
    error: ExtractionErrorCode | None = None


class ExtractionOutcome(BaseModel):
    """``value`` is set only when ``status`` is ``unique``."""

    status: ExtractionStatus
    value: str | int | None = None
    matches: list[ExtractionMatch] = Field(default_factory=list)
    #: More occurrences exist than ``matches`` lists.
    truncated: bool = False
    error: ExtractionErrorCode | None = None
