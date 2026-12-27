"""Whole-scope schema scans: resuming, uniqueness, permissions and corrections."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import func
from sqlalchemy import select
from sqlalchemy import update

from paperwrench.auth import AuthSession
from paperwrench.db.base import utcnow
from paperwrench.db.models import QualityScan
from paperwrench.db.models import QualityScanEntry
from paperwrench.db.session import session_scope
from paperwrench.scans import service
from tests.backend.unit.scan_fixtures import BASE
from tests.backend.unit.scan_fixtures import Library
from tests.backend.unit.scan_fixtures import custom
from tests.backend.unit.scan_fixtures import document
from tests.backend.unit.scan_fixtures import finish
from tests.backend.unit.scan_fixtures import got
from tests.backend.unit.scan_fixtures import started
from tests.backend.unit.test_previews import confirmation
from tests.backend.unit.test_previews import create
from tests.backend.unit.test_saved_rules import wait_for_job

UNIQUE = {
    "kind": "unique", "field": {"source": "core", "name": "correspondent"},
    "field_type": "reference", "with_fields": [{"field": custom(1), "field_type": "text"}],
}
PATTERN = {"kind": "pattern", "field": custom(1), "field_type": "text", "pattern": r"FA-\d+"}


def schema(client: TestClient, *rules: dict[str, Any], name: str = "Factures") -> int:
    body: dict[str, Any] = {
        "name": name, "description": None, "applies_when": {}, "rules": list(rules),
    }
    return int(started(client, "/schemas", body)["id"])


def scan(client: TestClient, schema_id: int) -> dict[str, Any]:
    return finish(client, started(client, f"/quality/schemas/{schema_id}/scans"))


def entries() -> int:
    with session_scope() as session:
        return session.scalar(select(func.count()).select_from(QualityScanEntry)) or 0


@respx.mock
def test_uniqueness_is_found_across_pages_and_ignores_missing_values(client: TestClient) -> None:
    library = Library(
        document(1, {1: "FA-1"}, correspondent=7),
        document(2, {1: "FA-1"}, correspondent=8),
        document(3, {1: ""}, correspondent=7),
        document(4, {}, correspondent=7),
        document(5, {1: ""}, correspondent=7),
        document(6, {1: "FA-1"}, correspondent=7),
        page_size=2,
    )
    schema_id = schema(client, UNIQUE)
    done = scan(client, schema_id)
    assert (done["status"], done["matched"], done["evaluated"]) == ("complete", 6, 6)
    assert done["summary"] == {"violations": [2], "documents": 2}
    assert library.pages == [1, 2, 3]
    page = got(client, f"/quality/scans/{done['id']}/findings", rule_index=0)
    assert [
        (item["document_id"], item["related_document_ids"], item["rule"]["code"])
        for item in page["items"]
    ] == [(1, [6], "NOT_UNIQUE"), (6, [1], "NOT_UNIQUE")]
    assert page["items"][0]["rule"]["actual"] == ["7", "FA-1"]
    assert page["outdated"] is False


@respx.mock
def test_interrupted_scan_resumes_at_the_next_page(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service, "STEP_SECONDS", 0)
    library = Library(*(document(i) for i in range(1, 6)), page_size=2)
    schema_id = schema(client, {"kind": "required", "field": custom(1), "field_type": "text"})
    running = started(client, f"/quality/schemas/{schema_id}/scans")
    url = f"/api/v1/scans/{running['id']}/advance"
    step = client.post(url).json()
    assert (step["status"], step["evaluated"], step["matched"]) == ("running", 2, 5)
    refused = client.get(
        f"/api/v1/quality/scans/{running['id']}/findings", params={"rule_index": 0}
    )
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "SCAN_INCOMPLETE")

    with respx.mock:
        respx.get(BASE).mock(side_effect=httpx.ConnectError("down"))
        assert client.post(url).status_code == 502
    latest = got(client, "/scans/latest", kind="schema", target_id=schema_id)
    assert (latest["status"], latest["evaluated"]) == ("running", 2)

    done = finish(client, running)
    assert (done["status"], done["summary"]["violations"]) == ("complete", [5])
    assert library.pages == [1, 2, 3]
    # A finished scan is not read again.
    assert client.post(url).json()["status"] == "complete"
    assert library.pages == [1, 2, 3]


@respx.mock
def test_library_changed_during_the_scan_is_refused(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service, "STEP_SECONDS", 0)
    library = Library(*(document(i) for i in range(1, 5)), page_size=2)
    schema_id = schema(client, {"kind": "required", "field": custom(1), "field_type": "text"})
    running = started(client, f"/quality/schemas/{schema_id}/scans")
    client.post(f"/api/v1/scans/{running['id']}/advance")
    library.documents[9] = document(9)
    failed = finish(client, running)
    assert (failed["status"], failed["error_code"]) == ("failed", "SCAN_CHANGED")
    assert entries() == 0

    # Same count, but page 2 repeats a document of page 1.
    del library.documents[9]
    running = started(client, f"/quality/schemas/{schema_id}/scans")
    client.post(f"/api/v1/scans/{running['id']}/advance")
    order = [library.documents[key] for key in (3, 2, 1, 4)]
    library.documents = {item["id"]: item for item in order}
    assert finish(client, running)["error_code"] == "SCAN_CHANGED"


@respx.mock
def test_limits_and_concurrent_steps(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    Library(*(document(i) for i in range(1, 4)))
    schema_id = schema(client, {"kind": "required", "field": custom(1), "field_type": "text"})
    monkeypatch.setattr(service, "MAX_DOCUMENTS", 2)
    assert scan(client, schema_id)["error_code"] == "SCAN_TOO_LARGE"
    monkeypatch.setattr(service, "MAX_DOCUMENTS", 100)
    monkeypatch.setattr(service, "MAX_ENTRIES", 2)
    assert scan(client, schema_id)["error_code"] == "SCAN_TOO_MANY_RESULTS"
    # A page another request already stored is not stored twice.
    running = started(client, f"/quality/schemas/{schema_id}/scans")
    with session_scope() as session:
        session.execute(update(QualityScan).values(next_page=2))
    assert service._store(running["id"], 1, 3, [], [], None, False) is False  # type: ignore[arg-type]


@respx.mock
def test_titles_and_values_follow_current_permissions(
    client: TestClient, auth_record: AuthSession
) -> None:
    library = Library(document(1, {1: "secret A"}), document(2, {1: "secret B"}))
    schema_id = schema(client, PATTERN)
    done = scan(client, schema_id)
    library.hidden = {2}
    first, second = got(client, f"/quality/scans/{done['id']}/findings", rule_index=0)["items"]
    assert (first["title"], first["rule"]["actual"]) == ("Document 1", "secret A")
    assert (second["available"], second["title"], second["rule"]["actual"]) == (False, None, None)

    auth_record.paperless_user_id = 2
    for method, path in [
        ("GET", f"quality/scans/{done['id']}/findings?rule_index=0"),
        ("GET", f"quality/scans/{done['id']}/corrections?rule_index=0"),
        ("POST", f"scans/{done['id']}/advance"),
        ("DELETE", f"scans/{done['id']}"),
        ("POST", f"quality/schemas/{schema_id}/scans"),
    ]:
        assert client.request(method, f"/api/v1/{path}").status_code == 404, path


@respx.mock
def test_corrections_are_proposed_only_when_the_rule_gives_the_value(client: TestClient) -> None:
    Library(
        document(1, {1: " fa-1 ", 7: "X"}),
        document(2, {1: " FA-2 ", 7: "X"}),
        document(3, {1: "fa-3", 7: "FA-3"}),
        document(4, {1: "facture 4", 2: "EUR1.00", 4: 1}),
        document(5, {1: " FA-5"}, user_can_change=False),
    )
    schema_id = schema(
        client, PATTERN,
        {"kind": "equals", "field": custom(4), "field_type": "integer", "value": 2},
        {"kind": "equals", "field": custom(2), "field_type": "monetary", "value": "2.00"},
        {"kind": "required", "field": custom(2), "field_type": "monetary"},
        {"kind": "compare", "field": custom(7), "field_type": "text", "operator": "equals",
         "other_field": custom(1), "other_type": "text"},
    )
    done = scan(client, schema_id)

    def plan(index: int) -> list[tuple[str, Any, list[int]]]:
        found = got(client, f"/quality/scans/{done['id']}/corrections", rule_index=index)
        return [
            (item["operation"]["operation"], item["operation"].get("mode"), item["document_ids"])
            for item in found["proposals"]
        ]

    # Document 1 needs two operations and 4 has no safe one. 5 is read-only.
    assert plan(0) == [("normalize", "trim", [2]), ("normalize", "upper", [3])]
    assert plan(1) == [("set", None, [1, 2, 3, 4])]
    assert plan(2) == plan(3) == []
    assert plan(4) == [("copy", None, [1, 2, 3])]
    assert client.get(
        f"/api/v1/quality/scans/{done['id']}/corrections", params={"rule_index": 5}
    ).status_code == 404


@respx.mock
def test_correction_goes_through_preview_job_and_rollback(client: TestClient) -> None:
    library = Library(document(1, {1: "fa-1", 2: "EUR5.00"}))
    done = scan(client, schema(client, PATTERN))
    [proposal] = got(
        client, f"/quality/scans/{done['id']}/corrections", rule_index=0
    )["proposals"]
    body = {
        "targets": {"source": "ids", "document_ids": proposal["document_ids"]},
        "operations": [proposal["operation"]],
    }
    preview = create(client, body)
    assert preview["changed"] == 1
    assert library.documents[1]["custom_fields"][0]["value"] == "fa-1"

    library.writable = True
    applied = client.post("/api/v1/jobs", json={
        "preview_id": preview["id"], **confirmation(preview, body),
        "acknowledge_external_race": True,
    })
    assert applied.status_code == 201, applied.text
    assert wait_for_job(client, applied.json()["id"])["status"] == "completed"
    values = {item["field"]: item["value"] for item in library.documents[1]["custom_fields"]}
    assert values == {1: "FA-1", 2: "EUR5.00"}

    back = client.post(f"/api/v1/jobs/{applied.json()['id']}/rollback-preview").json()
    reverted = client.post(f"/api/v1/jobs/{applied.json()['id']}/rollback", json={
        "preview_id": back["id"], "preview_token": back["preview_token"],
        "target_fingerprint": back["target_fingerprint"],
        "result_fingerprint": back["result_fingerprint"],
        "version": 1, "acknowledge": True, "acknowledge_external_race": True,
    })
    assert wait_for_job(client, reverted.json()["id"])["status"] == "completed"
    values = {item["field"]: item["value"] for item in library.documents[1]["custom_fields"]}
    assert values == {1: "fa-1", 2: "EUR5.00"}


@respx.mock
def test_scans_are_replaced_expire_and_leave_with_their_schema(client: TestClient) -> None:
    Library(document(1))
    schema_id = schema(client, {"kind": "required", "field": custom(1), "field_type": "text"})
    first, second = scan(client, schema_id), scan(client, schema_id)
    assert client.post(f"/api/v1/scans/{first['id']}/advance").status_code == 404
    client.put(f"/api/v1/schemas/{schema_id}", json={
        "name": "Factures", "description": None, "applies_when": {}, "rules": [PATTERN],
    })
    page = got(client, f"/quality/scans/{second['id']}/findings", rule_index=0)
    assert (page["outdated"], page["rules"][0]["kind"]) == (True, "required")
    with session_scope() as session:
        session.execute(update(QualityScan).values(expires_at=utcnow() - timedelta(seconds=1)))
    assert client.get(
        "/api/v1/scans/latest", params={"kind": "schema", "target_id": schema_id}
    ).json() is None
    service.cleanup()
    assert entries() == 0
    scan(client, schema_id)
    client.delete(f"/api/v1/schemas/{schema_id}")
    with session_scope() as session:
        assert session.scalar(select(func.count()).select_from(QualityScan)) == 0
