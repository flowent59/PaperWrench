"""Extraction from real OCR text, on the guarded disposable Paperless only."""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from sqlalchemy.orm import Session

from paperwrench.config import Settings
from paperwrench.jobs.store import job_view
from paperwrench.jobs.store import operation_page
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from tests.backend.live.test_jobs_live import confirm
from tests.backend.live.test_jobs_live import execute
from tests.backend.live.test_rollback_live import rollback
from tests.backend.unit.test_previews import spec
from tests.backend.unit.test_transformations import custom

pytestmark = pytest.mark.live


async def prepare(
    client: PaperlessClient, raw: httpx.AsyncClient, document_id: int
) -> tuple[int, dict[str, Any]]:
    """Give the document a text with one total and an attached, empty amount."""
    amount = await MetadataRegistry(client).custom_field_by_name("Montant")
    response = await raw.patch(
        f"/api/documents/{document_id}/",
        json={
            "content": "Facture F-77\nTotal TTC : 1 234,56 €\n",
            "custom_fields": [{"field": amount.id, "value": None}],
        },
    )
    response.raise_for_status()
    return amount.id, spec(
        {
            "operation": "extract",
            "field": custom(amount.id),
            "source": "content",
            "pattern": {
                "pattern": r"Total TTC\s*:\s*([\d ]+,\d{2})",
                "conversion": {
                    "kind": "monetary",
                    "currency": "EUR",
                    "decimal": "comma",
                    "thousands": "space",
                },
            },
        },
        ids=[document_id],
    )


async def test_extraction_preview_apply_and_rollback_live(
    live_client: PaperlessClient,
    raw_live: httpx.AsyncClient,
    live_settings: Settings,
    session: Session,
    scratch_document: int,
) -> None:
    amount, body = await prepare(live_client, raw_live, scratch_document)
    job_id = await confirm(live_client, body)
    before = await live_client.get_document(scratch_document)
    assert before.custom_field_map[amount] is None, "a preview must not write"

    await execute(live_client, live_settings, session)
    assert job_view(job_id).status == "completed", job_view(job_id).model_dump_json()
    written = await live_client.get_document(scratch_document)
    assert written.custom_field_map[amount] == "EUR1234.56"
    assert operation_page(job_id, 1, 25, scratch_document).items[0].rollback_candidate

    rollback_id = await rollback(live_client, job_id)
    await execute(live_client, live_settings, session)
    assert job_view(rollback_id).status == "completed", job_view(rollback_id).model_dump_json()
    restored = await live_client.get_document(scratch_document)
    assert restored.custom_field_map[amount] is None
    assert restored.content == before.content


async def test_text_changed_after_preview_is_not_written_live(
    live_client: PaperlessClient,
    raw_live: httpx.AsyncClient,
    live_settings: Settings,
    session: Session,
    scratch_document: int,
) -> None:
    amount, body = await prepare(live_client, raw_live, scratch_document)
    job_id = await confirm(live_client, body)
    response = await raw_live.patch(
        f"/api/documents/{scratch_document}/", json={"content": "Total TTC : 99,00 €"}
    )
    response.raise_for_status()

    await execute(live_client, live_settings, session)
    assert job_view(job_id).counts["conflict"] == 1, job_view(job_id).model_dump_json()
    current = await live_client.get_document(scratch_document)
    assert current.custom_field_map[amount] is None
