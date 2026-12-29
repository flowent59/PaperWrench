"""Storage, backups and history retention, shown in the settings page.

PaperWrench has no administrator. Retention therefore only touches the caller's
own history, and a backup, which holds everybody's data, stays on the server:
no route serves or deletes one.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter
from fastapi import Depends
from fastapi import Query
from fastapi import Request
from fastapi import Response
from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy import text
from sqlalchemy.orm import Session

from paperwrench.api.deps import get_owner_id
from paperwrench.db.models import HistoryRetention
from paperwrench.db.models import Job
from paperwrench.db.session import get_db
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.maintenance.backup import BackupFile
from paperwrench.maintenance.backup import BackupService
from paperwrench.maintenance.retention import MAX_DAYS
from paperwrench.maintenance.retention import MIN_DAYS
from paperwrench.maintenance.retention import count_purgeable

router = APIRouter(prefix="/maintenance", tags=["maintenance"])

Days = Annotated[int, Field(ge=MIN_DAYS, le=MAX_DAYS)]


class BackupsView(BaseModel):
    available: bool
    #: Zero when no backup is scheduled.
    interval_hours: int
    keep: int
    last_error: str | None
    items: list[BackupFile]


class StorageView(BaseModel):
    database_bytes: int
    #: Part of the database left free by deletions and used again first.
    reusable_bytes: int
    jobs: int
    retention_days: int | None
    backups: BackupsView


class RetentionPreview(BaseModel):
    days: int
    jobs: int


class RetentionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    #: Null keeps the history forever.
    days: Days | None
    #: The count that was shown. Forgetting more than that needs a new look.
    expected_jobs: int = Field(default=0, ge=0)


def _backups(request: Request) -> BackupService:
    service: BackupService = request.app.state.backups
    return service


def _pragma(db: Session, name: str) -> int:
    return int(db.scalar(text(f"PRAGMA {name}")) or 0)


@router.get("", response_model=StorageView, summary="Storage, backups and retention")
def storage(
    response: Response,
    owner_id: int = Depends(get_owner_id),
    backups: BackupService = Depends(_backups),
    db: Session = Depends(get_db),
) -> StorageView:
    response.headers["Cache-Control"] = "no-store"
    page = _pragma(db, "page_size")
    setting = db.get(HistoryRetention, owner_id)
    return StorageView(
        database_bytes=page * _pragma(db, "page_count"),
        reusable_bytes=page * _pragma(db, "freelist_count"),
        jobs=db.scalar(select(func.count()).select_from(Job).where(Job.owner_id == owner_id)) or 0,
        retention_days=setting.days if setting is not None else None,
        backups=BackupsView(
            available=backups.available,
            interval_hours=backups.interval_hours,
            keep=backups.keep,
            last_error=backups.last_error,
            items=backups.files(),
        ),
    )


@router.post("/backups", response_model=BackupFile, status_code=201, summary="Back up now")
def create_backup(backups: BackupService = Depends(_backups)) -> BackupFile:
    return backups.create("manual")


@router.get(
    "/retention/preview", response_model=RetentionPreview, summary="Count what a duration forgets"
)
def preview_retention(
    response: Response,
    days: Annotated[int, Query(ge=MIN_DAYS, le=MAX_DAYS)],
    owner_id: int = Depends(get_owner_id),
    db: Session = Depends(get_db),
) -> RetentionPreview:
    response.headers["Cache-Control"] = "no-store"
    return RetentionPreview(days=days, jobs=count_purgeable(db, owner_id, days))


@router.put("/retention", response_model=RetentionInput, summary="Set how long history is kept")
def set_retention(
    body: RetentionInput,
    owner_id: int = Depends(get_owner_id),
    db: Session = Depends(get_db),
) -> RetentionInput:
    setting = db.get(HistoryRetention, owner_id)
    if body.days is None:
        if setting is not None:
            db.delete(setting)
    else:
        jobs = count_purgeable(db, owner_id, body.days)
        if jobs > body.expected_jobs:
            raise PaperWrenchError(
                "More jobs would be forgotten than were shown.",
                status_code=409,
                code=ErrorCode.CONFLICT,
            )
        if setting is None:
            db.add(HistoryRetention(owner_id=owner_id, days=body.days))
        else:
            setting.days = body.days
    db.commit()
    return body
