"""A yearly statement: totals of one year, each with the documents it adds up."""

from __future__ import annotations

from datetime import date
from typing import Annotated
from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import StringConstraints
from pydantic import model_validator

from paperwrench.analytics.chart_model import Calculation
from paperwrench.analytics.chart_model import ChartDefinition
from paperwrench.analytics.chart_model import ChartRange
from paperwrench.analytics.chart_model import ChartSource
from paperwrench.analytics.chart_model import CountedDocument
from paperwrench.analytics.chart_model import Display
from paperwrench.analytics.chart_model import Excluded
from paperwrench.analytics.chart_model import RangeKind
from paperwrench.analytics.chart_model import Series
from paperwrench.analytics.charts import Chart
from paperwrench.analytics.charts import Library
from paperwrench.paperless.models import Document

#: Set aside for a reason a person can repair, so the total may be wrong.
REPAIRABLE = (Excluded.NO_PERIOD, Excluded.NO_VALUE, Excluded.INVALID_VALUE)


class StatementLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    source: ChartSource
    calculation: Calculation = Calculation.SUM

    @model_validator(mode="after")
    def readable(self) -> StatementLine:
        if self.source.divided_by is not None:
            raise ValueError("A statement adds up one field per line.")
        if (self.source.field is None) != (self.calculation is Calculation.COUNT):
            raise ValueError("A calculation needs a field, and a count has none.")
        return self


class StatementDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    lines: list[StatementLine] = Field(min_length=1, max_length=30)
    day_first: bool | None = None


class StatementRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    definition: StatementDefinition
    year: int = Field(ge=1900, le=2100)


class MissingPeriods(BaseModel):
    """Documents that an expectation says should be there."""

    expectation: str
    group: str | None
    periods: list[str]


class StatementRow(BaseModel):
    name: str
    #: One total per currency.
    totals: list[Series]
    documents: list[CountedDocument]
    to_check: dict[Excluded, list[CountedDocument]]
    missing: list[MissingPeriods]
    incomplete: bool


class StatementResult(BaseModel):
    year: int
    #: The year is not over: compared with the same days of the year before.
    under_way: bool
    previous_start: date
    previous_end: date
    rows: list[StatementRow]


def line_definition(line: StatementLine, year: int, day_first: bool | None) -> ChartDefinition:
    return ChartDefinition(
        sources=[line.source], calculation=line.calculation, display=Display.NUMBER,
        range=ChartRange(kind=RangeKind.YEAR, year=year), day_first=day_first,
    )


def statement_row(
    line: StatementLine, chart: Chart, missing: list[MissingPeriods]
) -> StatementRow:
    to_check = {reason: found for reason in REPAIRABLE if (found := chart.documents(
        excluded=reason
    ))}
    return StatementRow(
        name=line.name, totals=chart.result().series, documents=chart.documents(),
        to_check=to_check, missing=missing, incomplete=bool(to_check or missing),
    )


def build_row(
    line: StatementLine, documents: list[Document], library: Library, year: int,
    day_first: bool | None, today: date, missing: list[MissingPeriods],
) -> StatementRow:
    return statement_row(
        line, Chart(line_definition(line, year, day_first), [documents], library, today), missing
    )
