"""Moving a document to the trash and back, against a real Paperless."""

from __future__ import annotations

import httpx
import pytest

from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.errors import PaperlessNotFoundError
from paperwrench.paperless.models import DocumentNote

pytestmark = pytest.mark.live


async def test_trash_and_restore_keep_everything(
    live_client: PaperlessClient, raw_live: httpx.AsyncClient
) -> None:
    rights = await live_client.deletion_rights()
    assert rights.user_id is not None and rights.can_delete is True
    page = await live_client.list_documents(params={"ordering": "id"}, page_size=25)
    chosen = next(item for item in page.results if item.custom_fields)
    path = f"/api/documents/{chosen.id}/"
    await live_client.add_note(chosen.id, DocumentNote(note="PaperWrench live test"))
    try:
        before = await live_client.get_document(chosen.id)
        assert "PaperWrench live test" in [note.note for note in before.notes]

        await live_client.trash_document(chosen.id)
        try:
            with pytest.raises(PaperlessNotFoundError):
                await live_client.get_document(chosen.id)
            listed = await live_client.list_documents(params={"id__in": str(chosen.id)})
            assert listed.count == 0
        finally:
            await live_client.restore_document(chosen.id)

        after = await live_client.get_document(chosen.id)
        assert (after.title, after.tags, after.custom_fields, after.notes) == (
            before.title, before.tags, before.custom_fields, before.notes,
        )
        with pytest.raises(PaperWrenchError) as gone:
            await live_client.restore_document(chosen.id)
        assert gone.value.code == ErrorCode.TRASH_EMPTIED
    finally:
        for note in (await raw_live.get(path)).json()["notes"]:
            if note["note"] == "PaperWrench live test":
                await raw_live.delete(f"{path}notes/", params={"id": note["id"]})
