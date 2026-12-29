"""Consistent SQLite snapshots kept next to the database.

``VACUUM INTO`` copies one read transaction, so Jobs keep writing meanwhile,
and leaves out pages freed by a purge.
"""

from __future__ import annotations

import re
import shutil
import sqlite3
import threading
from contextlib import closing
from datetime import UTC
from datetime import datetime
from datetime import timedelta
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from paperwrench.db.base import utcnow
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.logging import get_logger

logger = get_logger(__name__)

BackupKind = Literal["auto", "manual"]

DIRECTORY = "backups"
_NAME = re.compile(r"^paperwrench-(auto|manual)-(\d{8}T\d{6}Z)\.db$")
_STAMP = "%Y%m%dT%H%M%SZ"
#: After a failed scheduled backup.
RETRY_AFTER = timedelta(hours=1)


class BackupFile(BaseModel):
    name: str
    kind: BackupKind
    created_at: datetime
    bytes: int


class BackupError(PaperWrenchError):
    status_code = 503
    code = ErrorCode.BACKUP_FAILED


class BackupService:
    """One backup at a time, and a separate rotation for each kind.

    Separate rotations keep a user who asks for many backups from pushing the
    scheduled ones out.
    """

    def __init__(self, database: Path | None, *, interval_hours: int, keep: int) -> None:
        self._database = database
        self.interval_hours = interval_hours
        self.keep = keep
        self._lock = threading.Lock()
        #: Code of the last failure, cleared by the next success.
        self.last_error: str | None = None
        self._failed_at: datetime | None = None

    @property
    def available(self) -> bool:
        return self._database is not None

    def _directory(self) -> Path:
        if self._database is None:
            raise BackupError("Backups need a SQLite file.")
        return self._database.parent / DIRECTORY

    def files(self) -> list[BackupFile]:
        """Newest first. Files this service did not name are ignored."""
        if self._database is None:
            return []
        found = []
        try:
            for path in self._directory().iterdir():
                match = _NAME.match(path.name)
                if match is None:
                    continue
                found.append(BackupFile(
                    name=path.name,
                    kind="auto" if match[1] == "auto" else "manual",
                    created_at=datetime.strptime(match[2], _STAMP).replace(tzinfo=UTC),
                    bytes=path.stat().st_size,
                ))
        except OSError:
            # No directory yet, or a file rotated meanwhile.
            pass
        return sorted(found, key=lambda item: (item.created_at, item.name), reverse=True)

    def late(self) -> bool:
        """A scheduled backup is missing."""
        if not self.interval_hours or not self.available:
            return False
        latest = next((item for item in self.files() if item.kind == "auto"), None)
        every = timedelta(hours=self.interval_hours)
        return latest is None or utcnow() - latest.created_at >= every

    def due(self) -> bool:
        """Late, and not already refused a moment ago."""
        waiting = self._failed_at is not None and utcnow() - self._failed_at < RETRY_AFTER
        return not waiting and self.late()

    def create(self, kind: BackupKind) -> BackupFile:
        if not self._lock.acquire(blocking=False):
            raise BackupError(
                "A backup is already running.", status_code=409, code=ErrorCode.BACKUP_BUSY
            )
        try:
            created = self._write(kind)
        except Exception as exc:
            error = exc if isinstance(exc, BackupError) else BackupError("The backup failed.")
            self.last_error = str(error.code)
            self._failed_at = utcnow()
            # The type only: a message could hold a path or a value.
            logger.error("backup_failed", kind=kind, code=str(error.code), error=type(exc).__name__)
            raise error from exc
        finally:
            self._lock.release()
        self.last_error = None
        self._failed_at = None
        logger.info("backup_created", kind=kind, name=created.name, bytes=created.bytes)
        self._rotate(kind)
        return created

    def _write(self, kind: BackupKind) -> BackupFile:
        directory = self._directory()
        assert self._database is not None
        directory.mkdir(mode=0o700, exist_ok=True)
        for leftover in directory.glob("*.partial"):
            leftover.unlink()
        needed = self._database.stat().st_size
        if shutil.disk_usage(directory).free < needed + needed // 10:
            raise BackupError(
                "Not enough free space for a backup.",
                status_code=507,
                code=ErrorCode.BACKUP_NO_SPACE,
            )
        now = utcnow().replace(microsecond=0)
        target = directory / f"paperwrench-{kind}-{now.strftime(_STAMP)}.db"
        if target.exists():
            raise BackupError(
                "A backup was just made.", status_code=409, code=ErrorCode.BACKUP_BUSY
            )
        partial = target.with_suffix(".partial")
        try:
            # Created first so the copy is never readable by others.
            partial.touch(mode=0o600)
            with closing(sqlite3.connect(self._database, timeout=30)) as source:
                source.execute("VACUUM INTO ?", (str(partial),))
            with closing(sqlite3.connect(partial)) as copy:
                if copy.execute("PRAGMA quick_check(1)").fetchone() != ("ok",):
                    raise BackupError("The copy did not pass its check.")
            partial.rename(target)
        finally:
            partial.unlink(missing_ok=True)
        return BackupFile(name=target.name, kind=kind, created_at=now, bytes=target.stat().st_size)

    def _rotate(self, kind: BackupKind) -> None:
        directory = self._directory()
        for old in [item for item in self.files() if item.kind == kind][self.keep:]:
            try:
                (directory / old.name).unlink()
            except OSError as exc:
                logger.warning("backup_rotation_failed", error=type(exc).__name__)
