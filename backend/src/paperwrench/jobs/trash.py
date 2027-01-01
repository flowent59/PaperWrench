"""Keep one copy of a duplicate, move the others to the Paperless trash, and back.

Every request is part of a Job recorded before it leaves, runs while the person
waits, and is never sent again. Nothing here can empty the trash. See ADR-0036.
"""

from __future__ import annotations

from collections.abc import Awaitable
from collections.abc import Callable
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import text

from paperwrench.db.base import utcnow
from paperwrench.db.models import FieldKind
from paperwrench.db.models import Job
from paperwrench.db.models import JobOperation
from paperwrench.db.models import JobStatus
from paperwrench.db.models import JobTarget
from paperwrench.db.models import JobType
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.duplicates.disposal import NOTES_KEY
from paperwrench.duplicates.disposal import Additions
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.inspector import CustomChange
from paperwrench.inspector import EditRequest
from paperwrench.inspector import catalog_revision
from paperwrench.jobs.edits import edit_document
from paperwrench.jobs.edits import failure
from paperwrench.jobs.engine import JobEngine
from paperwrench.jobs.store import encoded
from paperwrench.jobs.store import require_job
from paperwrench.jobs.store import trashed_operations
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessConflictError
from paperwrench.paperless.errors import PaperlessNotFoundError
from paperwrench.paperless.models import CustomFieldValueKind
from paperwrench.paperless.models import Document
from paperwrench.paperless.models import DocumentNote
from paperwrench.paperless.mutations import CorePatch
from paperwrench.paperless.mutations import revision
from paperwrench.transformations.model import CoreValue

TRASH_KEY = "core:in_trash"
SOURCE = "duplicates"
#: Apart, because an ordinary rollback cannot remove a note.
NOTES_SOURCE = "notes"


@dataclass(frozen=True)
class _Target:
    document_id: int
    title: str | None
    #: The removal this target takes back.
    undoes: int | None = None


def _value(raw: object) -> CoreValue:
    return CoreValue(kind=CustomFieldValueKind.PRESENT, raw=raw)


def _record(
    kind: JobType, title: str, targets: Sequence[_Target], owner_id: int, *,
    key: str, before: CoreValue | None, intended: CoreValue, undoes_job: int | None = None,
    source: str = SOURCE,
) -> int:
    with session_scope() as session:
        session.execute(text("BEGIN IMMEDIATE"))
        now = utcnow()
        job = Job(
            owner_id=owner_id, type=kind, status=JobStatus.RUNNING, title=title,
            source_kind=source, total_count=len(targets), rollback_of_job_id=undoes_job,
            started_at=now, heartbeat_at=now,
        )
        session.add(job)
        session.flush()
        for position, target in enumerate(targets):
            session.add(JobTarget(
                job_id=job.id, document_id=target.document_id, position=position,
                # Only the title is read back, by the history.
                preview_json=encoded({"title": target.title}),
            ))
            session.add(JobOperation(
                job_id=job.id, document_id=target.document_id, document_title=target.title,
                field_kind=FieldKind.CORE, field_key=key,
                before_value_json=before.model_dump_json() if before else None,
                intended_value_json=intended.model_dump_json(),
                rollback_of_operation_id=target.undoes,
            ))
        return job.id


async def _add_notes(
    keep: Document, notes: Sequence[DocumentNote], client: PaperlessClient, worker: JobEngine,
    owner_id: int,
) -> None:
    joined = _value("\n\n".join(note.note for note in notes))
    job_id = _record(
        JobType.EDIT, "Notes copied", [_Target(keep.id, keep.title)], owner_id,
        key=NOTES_KEY, before=None, intended=joined, source=NOTES_SOURCE,
    )

    async def needed() -> bool:
        return True

    async def send() -> None:
        for position, note in enumerate(notes):
            try:
                await client.add_note(keep.id, note)
            except PaperWrenchError as exc:
                if position == 0:
                    raise
                raise PaperWrenchError("Only some of the notes were copied.") from exc

    try:
        outcome = await worker.send_now(
            job_id, keep.id, client, needed=needed, send=send, key=NOTES_KEY, written=joined
        )
    finally:
        worker.close_unsent(job_id)
    if outcome.status != TargetStatus.SUCCEEDED:
        raise failure(job_id, outcome)


async def _complete(
    keep: Document, additions: Additions, client: PaperlessClient, registry: MetadataRegistry,
    worker: JobEngine, owner_id: int,
) -> None:
    """Write on the document kept what only the copies had. Any doubt raises."""
    if additions.core or additions.custom:
        await edit_document(
            keep.id,
            EditRequest(
                expected_revision=revision(keep),
                catalog_revision=catalog_revision(await registry.all_custom_fields()),
                core=CorePatch(**additions.core),
                custom_changes=[
                    CustomChange(field_id=key, kind="present", value=value)
                    for key, value in additions.custom.items()
                ],
                acknowledge_external_race=True,
            ),
            client, registry, worker, owner_id, source_kind=SOURCE,
        )
    if additions.notes:
        await _add_notes(keep, additions.notes, client, worker, owner_id)


async def _send_in_order(
    job_id: int, targets: Sequence[_Target], client: PaperlessClient, worker: JobEngine, *,
    needed: Callable[[int], Awaitable[bool]], send: Callable[[int], Awaitable[None]],
    in_trash: bool, go_on: bool,
) -> None:
    try:
        for target in targets:
            document_id = target.document_id

            async def check(document_id: int = document_id) -> bool:
                return await needed(document_id)

            async def act(document_id: int = document_id) -> None:
                await send(document_id)

            outcome = await worker.send_now(
                job_id, document_id, client, needed=check, send=act,
                key=TRASH_KEY, written=_value(in_trash),
            )
            if outcome.error is not None and not go_on:
                break
    finally:
        worker.close_unsent(job_id)


def _gone() -> PaperWrenchError:
    return PaperWrenchError(
        "The document to keep is no longer available; nothing more was removed.",
        status_code=409, code=ErrorCode.DUPLICATE_KEEP_GONE,
    )


async def _still_there(client: PaperlessClient, document_id: int) -> Document:
    try:
        document = await client.get_document(document_id)
    except PaperlessNotFoundError as exc:
        raise _gone() from exc
    if document.deleted_at is not None:
        raise _gone()
    return document


async def move_copies_to_trash(
    keep: tuple[int, str], copies: Sequence[tuple[int, str]],
    additions: Callable[[Document, list[Document]], Additions] | None,
    client: PaperlessClient, registry: MetadataRegistry, worker: JobEngine, owner_id: int,
) -> int:
    """Remove reviewed copies, each given with the revision the person saw.

    Nothing is sent if any document changed. The document kept is read again
    before each removal, and the first problem leaves the other copies alone.
    """
    worker.check_available()
    async with worker.trash_lock:
        kept = await _still_there(client, keep[0])
        found: list[Document] = []
        for document_id, _ in copies:
            try:
                found.append(await client.get_document(document_id))
            except PaperlessNotFoundError as exc:
                raise _changed() from exc
        for document, (_, expected) in zip([kept, *found], [keep, *copies], strict=True):
            if document.deleted_at is not None or revision(document) != expected:
                raise _changed()
        if additions is not None:
            await _complete(
                kept, additions(kept, found), client, registry, worker, owner_id
            )
        targets = [_Target(document.id, document.title) for document in found]
        job_id = _record(
            JobType.TRASH, "Duplicates moved to the trash", targets, owner_id,
            key=TRASH_KEY, before=_value(False), intended=_value(True),
        )
        reviewed = dict(copies)

        async def needed(document_id: int) -> bool:
            await _still_there(client, keep[0])
            if revision(await client.get_document(document_id)) != reviewed[document_id]:
                raise PaperlessConflictError("The copy changed since it was reviewed.")
            return True

        await _send_in_order(
            job_id, targets, client, worker, needed=needed, send=client.trash_document,
            in_trash=True, go_on=False,
        )
        return job_id


def _changed() -> PaperWrenchError:
    return PaperWrenchError(
        "A document changed since it was shown; nothing was removed.",
        status_code=409, code=ErrorCode.DUPLICATE_CHANGED,
    )


async def put_back(
    job_id: int, document_ids: Sequence[int] | None, client: PaperlessClient, worker: JobEngine,
    owner_id: int,
) -> int:
    """Take documents this account moved to the trash back out of it."""
    worker.check_available()
    async with worker.trash_lock:
        with session_scope() as session:
            original = require_job(session, job_id, owner_id)
            targets = [
                _Target(item.document_id, item.document_title, item.id)
                for item in session.scalars(trashed_operations(job_id))
                if document_ids is None or item.document_id in document_ids
            ] if original.type == JobType.TRASH else []
        if not targets:
            raise PaperWrenchError(
                "This Job has nothing left to put back.", status_code=409, code=ErrorCode.CONFLICT
            )
        restoration = _record(
            JobType.RESTORE, "Documents taken out of the trash", targets, owner_id,
            key=TRASH_KEY, before=_value(True), intended=_value(False), undoes_job=job_id,
        )

        async def needed(document_id: int) -> bool:
            """Someone may have put it back in Paperless."""
            try:
                return (await client.get_document(document_id)).deleted_at is not None
            except PaperlessNotFoundError:
                return True

        await _send_in_order(
            restoration, targets, client, worker, needed=needed, send=client.restore_document,
            in_trash=False, go_on=True,
        )
        return restoration
