"""Scan contracts and limits shared by quality, duplicates and expectations."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any
from typing import Protocol

from pydantic import BaseModel
from sqlalchemy.orm import Session

from paperwrench.filters.model import DatasetQuery
from paperwrench.paperless.models import Document

PAGE_SIZE = 100
MAX_DOCUMENTS = 100_000
MAX_ENTRIES = 500_000
#: One request reads pages for about this long, then returns the progress.
STEP_SECONDS = 5.0
TTL_DAYS = 7
#: Documents read one by one to show a result page.
MAX_VISIBLE = 50


class ScanKind(StrEnum):
    SCHEMA = "schema"
    DUPLICATES = "duplicates"
    EXPECTATION = "expectation"


class ScanStatus(StrEnum):
    #: Unfinished: advancing again resumes at the next page.
    RUNNING = "running"
    COMPLETE = "complete"
    FAILED = "failed"


class ScanView(BaseModel):
    id: str
    kind: ScanKind
    target_id: int
    status: ScanStatus
    matched: int | None
    evaluated: int
    error_code: str | None
    summary: dict[str, Any]
    created_at: datetime
    updated_at: datetime
    expires_at: datetime


@dataclass(frozen=True)
class Entry:
    bucket: str
    document_id: int
    key: str = ""
    tag: str = ""
    payload: str | None = None


class ScanHandler(Protocol):
    """What one kind of scan records about each document, and how it concludes."""

    @property
    def query(self) -> DatasetQuery: ...

    def stage(self, document: Document) -> list[Entry]: ...

    def finish(self, session: Session, scan_id: str) -> dict[str, Any]: ...
