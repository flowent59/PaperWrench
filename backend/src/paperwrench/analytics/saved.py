"""Saved charts, boards and statements: the questions, never an answer."""

from __future__ import annotations

from typing import Annotated
from typing import Literal

from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import StringConstraints
from pydantic import field_validator

from paperwrench.analytics.chart_model import ChartDefinition
from paperwrench.analytics.statements import StatementDefinition

MAX_BOARD = 24

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]


class BoardDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    #: Saved charts, in the order they are shown.
    charts: list[int] = Field(default_factory=list, max_length=MAX_BOARD)

    @field_validator("charts")
    @classmethod
    def once(cls, value: list[int]) -> list[int]:
        if len(set(value)) != len(value):
            raise ValueError("A chart appears once on a board.")
        return value


class _Input(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name


class ChartInput(_Input):
    kind: Literal["chart"] = "chart"
    definition: ChartDefinition


class BoardInput(_Input):
    kind: Literal["board"] = "board"
    definition: BoardDefinition


class StatementInput(_Input):
    kind: Literal["statement"] = "statement"
    definition: StatementDefinition


SavedInput = Annotated[
    ChartInput | BoardInput | StatementInput, Field(discriminator="kind")
]


class SavedChart(ChartInput):
    id: int


class SavedBoard(BoardInput):
    id: int


class SavedStatement(StatementInput):
    id: int


SavedAnalysisView = Annotated[
    SavedChart | SavedBoard | SavedStatement, Field(discriminator="kind")
]
