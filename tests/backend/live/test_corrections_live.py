"""Pause, stop and CSV corrections, on the guarded disposable Paperless only."""

from __future__ import annotations

import csv
import io

import httpx
import pytest
from sqlalchemy.orm import Session

from paperwrench.config import Settings
from paperwrench.corrections import service
from paperwrench.corrections.model import ApplyImport
from paperwrench.corrections.model import ExportRequest
from paperwrench.corrections.model import ImportReport
from paperwrench.db.lock import acquire_lock
from paperwrench.db.models import JobStatus
from paperwrench.jobs import store
from paperwrench.jobs.engine import JobEngine
from paperwrench.jobs.model import CreateRollback
from paperwrench.jobs.rollback import create_rollback
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.previews.model import CreatedPreview
from paperwrench.previews.service import PreviewService
from tests.backend.live.test_jobs_live import confirm
from tests.backend.unit.test_previews import spec
from tests.backend.unit.test_transformations import core
from tests.backend.unit.test_transformations import custom

pytestmark = pytest.mark.live

OWNER = 1


def confirmation(preview: CreatedPreview) -> dict[str, object]:
    return {
        "preview_id": preview.id, "preview_token": preview.preview_token,
        "target_fingerprint": preview.target_fingerprint,
        "result_fingerprint": preview.result_fingerprint, "version": 1,
        "acknowledge": True, "acknowledge_external_race": True,
    }


async def test_pause_resume_and_stop_live(
    live_client: PaperlessClient, raw_live: httpx.AsyncClient, live_settings: Settings,
    session: Session, scratch_document: int,
) -> None:
    acquire_lock(session, "control-live")
    worker = JobEngine(live_client, MetadataRegistry(live_client), live_settings, "control-live")
    path = f"/api/documents/{scratch_document}/"
    before = (await raw_live.get(path)).json()["title"]
    job_id = await confirm(live_client, spec(
        {"operation": "set", "field": core("title"), "value": "Repris"}, ids=[scratch_document],
    ))
    target = worker._claim()
    assert target is not None
    store.pause(job_id)
    await worker.execute(*target)
    assert store.job_view(job_id).status == JobStatus.PAUSED
    assert (await raw_live.get(path)).json()["title"] == before
    worker.resume(job_id)
    while target := worker._claim():
        await worker.execute(*target)
    assert store.job_view(job_id).status == JobStatus.COMPLETED
    stopped = await confirm(live_client, spec(ids=[scratch_document]))
    store.stop(stopped)
    assert store.job_view(stopped).status == JobStatus.CANCELLED and worker._claim() is None
    assert (await raw_live.get(path)).json()["title"] == "Repris"


async def test_csv_round_trip_and_rollback_live(
    live_client: PaperlessClient, raw_live: httpx.AsyncClient, live_settings: Settings,
    session: Session, scratch_document: int, golden_custom_field_ids: dict[str, int],
) -> None:
    acquire_lock(session, "csv-live")
    registry, previews = MetadataRegistry(live_client), PreviewService()
    worker = JobEngine(live_client, registry, live_settings, "csv-live")
    period, amount = (golden_custom_field_ids[name] for name in ("Période concernée", "Montant"))
    checked = golden_custom_field_ids["Validé"]
    path = f"/api/documents/{scratch_document}/"
    seeded = await raw_live.patch(path, json={
        "title": '=SOMME(A1); "été"',
        "custom_fields": [
            {"field": period, "value": "mars 2024"}, {"field": amount, "value": "EUR10.00"},
            {"field": checked, "value": False},
        ],
    })
    seeded.raise_for_status()
    _, content = await service.export(
        ExportRequest.model_validate({
            "targets": {"source": "ids", "document_ids": [scratch_document]},
            "columns": [core("title"), core("created"), core("tags"), custom(period),
                        custom(amount), custom(checked)],
            "delimiter": ";",
        }), live_client, registry, OWNER,
    )
    rows = list(csv.reader(io.StringIO(content.decode("utf-8-sig"), newline=""), delimiter=";"))
    assert rows[1][3] == '\'=SOMME(A1); "été"' and rows[1][6] == "'mars 2024"

    async def imported(values: list[list[str]]) -> ImportReport:
        output = io.StringIO(newline="")
        csv.writer(output, delimiter=";").writerows(values)
        return await service.read_import(
            output.getvalue().encode(), "dmy", live_client, registry, previews, OWNER
        )

    untouched = await imported(rows)
    assert (untouched.unchanged, untouched.changed, untouched.issues) == (1, 0, [])
    rows[1][4], rows[1][6], rows[1][7], rows[1][8] = "29/02/2024", "<absent>", "EUR12.50", "VRAI"
    report = await imported(rows)
    assert report.changed == 1 and report.preview is not None, report
    assert (await raw_live.get(path)).json()["custom_fields"] == seeded.json()["custom_fields"]
    job_id = service.create_import_job(ApplyImport(**confirmation(report.preview)), OWNER)
    worker.bind(job_id, OWNER, live_client, registry)
    while target := worker._claim():
        await worker.execute(*target)
    assert store.job_view(job_id).status == JobStatus.COMPLETED
    stored = (await raw_live.get(path)).json()
    assert {f["field"]: f["value"] for f in stored["custom_fields"]} == {
        amount: "EUR12.50", checked: True,
    }
    assert stored["created"] == "2024-02-29" and stored["title"] == seeded.json()["title"]
    # The file is spent: the documents moved on.
    assert (await imported(rows)).changed == 0

    undo = await previews.create(
        None, live_client, registry, rollback_of_job_id=job_id, owner_id=OWNER
    )
    rollback_id = create_rollback(job_id, CreateRollback(**confirmation(undo)), OWNER)
    worker.bind(rollback_id, OWNER, live_client, registry)
    while target := worker._claim():
        await worker.execute(*target)
    restored = (await raw_live.get(path)).json()
    assert {f["field"]: f["value"] for f in restored["custom_fields"]} == {
        f["field"]: f["value"] for f in seeded.json()["custom_fields"]
    }
    assert restored["created"] == seeded.json()["created"]
