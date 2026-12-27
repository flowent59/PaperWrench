"""Probable duplicates: explained candidates, transitive groups and remembered reviews."""

from __future__ import annotations

import time
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient

from paperwrench.auth import AuthSession
from paperwrench.duplicates.engine import group
from paperwrench.duplicates.engine import normalize_reference
from paperwrench.duplicates.engine import normalize_title
from tests.backend.unit.scan_fixtures import Library
from tests.backend.unit.scan_fixtures import custom
from tests.backend.unit.scan_fixtures import document
from tests.backend.unit.scan_fixtures import finish
from tests.backend.unit.scan_fixtures import got
from tests.backend.unit.scan_fixtures import started

CRITERIA = {
    "combinations": [
        ["correspondent", "reference"], ["correspondent", "amount", "date"], ["title", "date"],
    ],
    "reference_field": custom(1), "amount_field": custom(2),
}


def search(client: TestClient, criteria: dict[str, Any] | None = None) -> str:
    done = finish(client, started(
        client, "/duplicates/scans", {"criteria": criteria or CRITERIA}
    ))
    assert done["status"] == "complete", done
    return f"/duplicates/scans/{done['id']}/groups"


def members(client: TestClient, path: str, **params: Any) -> list[list[int]]:
    return sorted(
        [item["document_id"] for item in got(client, f"{path}/{found['key']}")["members"]]
        for found in got(client, path, **params)["items"]
    )


@pytest.mark.parametrize(("left", "right", "same"), [
    ("Facture ÉLECTRICITÉ n° 12.pdf", "facture electricite n 12", True),
    ("Relevé (2)", "releve", True),
    ("Contrat - copie", "Contrat", True),
    ("Facture 12", "Facture 13", False),
    ("Copie", "copie", True),
])
def test_title_normalization(left: str, right: str, same: bool) -> None:
    assert (normalize_title(left) == normalize_title(right)) is same
    assert normalize_title(left)


def test_reference_normalization_and_transitive_groups() -> None:
    assert normalize_reference("FA-2026/001") == normalize_reference("fa 2026 001")
    assert normalize_reference("FA-1") != normalize_reference("FA-10")
    assert group([[3, 1], [1, 2], [8, 9]]) == [[1, 2, 3], [8, 9]]


def test_grouping_100_000_documents_stays_linear() -> None:
    begin = time.monotonic()
    chain = [[i, i + 1] for i in range(100_000)]
    assert len(group(chain)[0]) == 100_001
    assert time.monotonic() - begin < 10


@respx.mock
def test_candidates_are_grouped_across_pages_with_reasons(client: TestClient) -> None:
    Library(
        document(1, {1: "FA-1", 2: "EUR10.00"}, title="Facture mars", correspondent=1),
        # Same correspondent and amount as 1 on another day: a different invoice.
        document(2, {1: "FA-2", 2: "EUR10.00"}, title="Facture avril", correspondent=1,
                 created="2026-04-01"),
        # Another title, linked to 1 by its reference.
        document(3, {1: "fa 1"}, title="Scan 0042", correspondent=1, created="2026-05-01"),
        # Linked to 3 by title and date only, so to 1 through 3.
        document(4, {}, title="SCAN_0042.pdf", created="2026-05-01"),
        # Missing values never match each other.
        document(5, {1: "", 2: None}, title="A", correspondent=1),
        document(6, {}, title="B", correspondent=1),
        # Same number, other currency.
        document(7, {2: "USD10.00"}, title="C", correspondent=1),
        page_size=2,
    )
    path = search(client)
    page = got(client, path)
    assert (page["total"], page["items"][0]["size"]) == (1, 3)
    assert page["items"][0]["titles"] == ["Facture mars", "Scan 0042", "SCAN_0042.pdf"]
    detail = got(client, f"{path}/{page['items'][0]['key']}")
    assert [item["document_id"] for item in detail["members"]] == [1, 3, 4]
    assert [(item["combination"], item["document_ids"]) for item in detail["reasons"]] == [
        (["correspondent", "reference"], [1, 3]), (["title", "date"], [3, 4]),
    ]
    assert detail["members"][0]["values"]["amount"] == "EUR10.00"
    assert detail["outdated"] is False


@respx.mock
def test_identical_files_come_from_paperless_and_hidden_members_stay_hidden(
    client: TestClient,
) -> None:
    library = Library(
        document(1, title="Bail", duplicate_documents=[{"id": 2, "title": "Bail"}, {"id": 77}]),
        document(2, title="Bail", duplicate_documents=[1]),
        document(3, title="Bail"),
    )
    path = search(client)
    key = got(client, path)["items"][0]["key"]
    found = got(client, f"{path}/{key}")["members"]
    assert [item["identical_to"] for item in found] == [[2], [1], []]
    library.hidden = {2}
    detail = got(client, f"{path}/{key}")
    assert detail["outdated"] is True
    assert detail["members"][0]["identical_to"] == []
    assert detail["members"][1] == {
        "document_id": 2, "available": False, "title": None, "original_file_name": None,
        "correspondent": None, "document_type": None, "added": None, "values": {},
        "identical_to": [],
    }
    assert got(client, path)["items"][0]["titles"] == ["Bail", None, "Bail"]


@respx.mock
def test_decisions_survive_scans_until_values_or_criteria_change(
    client: TestClient, auth_record: AuthSession
) -> None:
    library = Library(document(1, title="Bail"), document(2, title="Bail"))
    path = search(client)
    key = got(client, path)["items"][0]["key"]
    review = f"/api/v1{path}/{key}/review"
    for bad in [
        {"decision": "duplicates", "reference_document_id": 3},
        {"decision": "not_duplicates", "reference_document_id": 1},
    ]:
        assert client.put(review, json=bad).status_code == 422
    saved = client.put(review, json={"decision": "duplicates", "reference_document_id": 2})
    assert saved.json() == {
        "state": "duplicates", "decision": "duplicates", "reference_document_id": 2,
    }
    client.put(review, json={"decision": "not_duplicates"})

    path = search(client)
    assert got(client, path)["total"] == 0
    assert got(client, path, state="not_duplicates")["total"] == 1

    for item in library.documents.values():
        item["created"] = "2026-06-01"
    path = search(client)
    [changed] = got(client, path)["items"]
    assert changed["review"] == {
        "state": "changed", "decision": "not_duplicates", "reference_document_id": None,
    }
    client.put(f"/api/v1{path}/{key}/review", json={"decision": "not_duplicates"})
    assert got(client, path)["total"] == 0

    other = search(client, {"combinations": [["title"]]})
    assert got(client, other)["items"][0]["review"]["state"] == "open"

    path = search(client)
    assert client.delete(f"/api/v1{path}/{key}/review").status_code == 204
    assert got(client, path)["items"][0]["review"]["state"] == "open"

    auth_record.paperless_user_id = 2
    assert client.get(f"/api/v1{path}").status_code == 404
    assert client.get(f"/api/v1{path}/{key}").status_code == 404


@respx.mock
def test_too_broad_groups_are_reported_not_compared(client: TestClient) -> None:
    Library(*(document(i, title="Relevé") for i in range(1, 53)))
    path = search(client)
    [found] = got(client, path)["items"]
    assert (found["size"], found["oversized"]) == (52, True)
    assert client.get(f"/api/v1{path}/{found['key']}").status_code == 422


@respx.mock
def test_no_candidate_and_invalid_criteria(client: TestClient) -> None:
    Library(document(1, title="A"), document(2, title="B"))
    assert got(client, search(client))["items"] == []
    for criteria in [
        {"combinations": [["amount"]], "amount_field": custom(2)},
        {"combinations": [["correspondent", "date"]]},
        {"combinations": [["reference"]]},
        {"combinations": [["title"], ["title"]]},
        {"combinations": [["reference"]], "reference_field": custom(2)},
        {"combinations": [["title"]], "date_field": custom(1)},
        {"combinations": []},
    ]:
        response = client.post("/api/v1/duplicates/scans", json={"criteria": criteria})
        assert response.status_code == 422, criteria
