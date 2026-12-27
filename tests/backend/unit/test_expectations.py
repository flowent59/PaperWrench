"""Expected periods, deadlines, groups and exceptions."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient

from paperwrench.auth import AuthSession
from paperwrench.expectations import service
from paperwrench.expectations.engine import period_key
from paperwrench.expectations.engine import periods
from paperwrench.expectations.model import Frequency
from tests.backend.unit.scan_fixtures import Library
from tests.backend.unit.scan_fixtures import core
from tests.backend.unit.scan_fixtures import custom
from tests.backend.unit.scan_fixtures import document
from tests.backend.unit.scan_fixtures import finish
from tests.backend.unit.scan_fixtures import got
from tests.backend.unit.scan_fixtures import started


def definition(**extra: Any) -> dict[str, Any]:
    return {
        "frequency": "monthly", "start": "2026-01-01", "period_field": core("created"),
        "grace_days": 10, "timezone": "Europe/Paris", **extra,
    }


def check(client: TestClient, **extra: Any) -> tuple[int, dict[str, Any]]:
    created = started(client, "/expectations", {
        "name": f"Relevé {len(client.get('/api/v1/expectations').json())}",
        "definition": definition(**extra),
    })
    done = finish(client, started(client, f"/expectations/{created['id']}/scans"))
    assert done["status"] == "complete", done
    return created["id"], got(client, f"/expectations/{created['id']}/coverage")


def states(row: dict[str, Any]) -> dict[str, str]:
    return {cell["period"]: cell["state"] for cell in row["cells"]}


@pytest.fixture
def today(monkeypatch: pytest.MonkeyPatch) -> list[date]:
    current = [date(2026, 11, 5)]
    monkeypatch.setattr(service, "today_in", lambda _: current[0])
    return current


def test_calendar_limits() -> None:
    day = date(2028, 3, 1)
    months = periods(date(2027, 12, 31), None, Frequency.MONTHLY, 5, day)
    assert [item.key for item in months] == ["2027-12", "2028-01", "2028-02", "2028-03"]
    assert (months[2].end, months[2].due) == (date(2028, 2, 29), date(2028, 3, 5))
    quarters = periods(date(2026, 11, 1), date(2027, 4, 1), Frequency.QUARTERLY, 0, day)
    assert [(item.key, item.start, item.end) for item in quarters] == [
        ("2026-Q4", date(2026, 10, 1), date(2026, 12, 31)),
        ("2027-Q1", date(2027, 1, 1), date(2027, 3, 31)),
        ("2027-Q2", date(2027, 4, 1), date(2027, 6, 30)),
    ]
    assert [item.key for item in periods(
        date(2026, 6, 1), date(2027, 1, 1), Frequency.YEARLY, 0, day
    )] == ["2026", "2027"]
    assert period_key(date(2026, 3, 31), Frequency.QUARTERLY) == "2026-Q1"


@respx.mock
def test_only_september_is_missing_after_its_deadline(
    client: TestClient, today: list[date]
) -> None:
    months = [1, 2, 3, 4, 5, 6, 7, 8, 10]
    Library(
        *(document(m, created=f"2026-{m:02d}-28") for m in months),
        document(50, created="2026-08-02"), document(51, created="2025-12-31"), page_size=3,
    )
    expectation, page = check(client)
    found = states(page["rows"][0])
    assert [key for key, state in found.items() if state == "missing"] == ["2026-09"]
    assert found["2026-11"] == "upcoming"
    assert page["rows"][0]["cells"][7]["count"] == 2
    assert page["out_of_range"] == 1
    listed = got(client, f"/expectations/{expectation}/documents", period="2026-08", group=0)
    assert [item["document_id"] for item in listed["items"]] == [8, 50]

    # Deadlines move with the calendar, without a new scan. The due day is included.
    today[0] = date(2026, 10, 10)
    coverage = f"/expectations/{expectation}/coverage"
    assert states(got(client, coverage)["rows"][0])["2026-09"] == "upcoming"
    today[0] = date(2026, 10, 11)
    assert states(got(client, coverage)["rows"][0])["2026-09"] == "missing"


@respx.mock
def test_exception_can_be_added_and_cancelled(client: TestClient, today: list[date]) -> None:
    Library(document(1, created="2026-10-01"))
    expectation, _ = check(client, start="2026-09-01")
    url = f"/api/v1/expectations/{expectation}/exceptions"
    body = {"period": "2026-09", "reason": "Compte ouvert en octobre"}
    assert client.put(url, json=body).status_code == 204
    cell = got(client, f"/expectations/{expectation}/coverage")["rows"][0]["cells"][0]
    assert (cell["state"], cell["reason"]) == ("excused", "Compte ouvert en octobre")
    assert client.post(f"{url}/cancel", json={"period": "2026-09"}).status_code == 204
    page = got(client, f"/expectations/{expectation}/coverage")
    assert states(page["rows"][0])["2026-09"] == "missing"
    for bad in [{"period": "2020-01"}, {"period": "2026-09", "group": "inconnu"}]:
        assert client.put(url, json=bad).status_code == 422


@respx.mock
def test_groups_without_documents_and_uncertain_periods(
    client: TestClient, today: list[date]
) -> None:
    library = Library(
        document(1, {5: "joint", 3: "2026-09-30"}),
        document(2, {5: "joint", 3: "2026-10-31"}),
    )
    grouping = {
        "group_by": custom(5), "expected_groups": ["joint", "livret"],
        "period_field": custom(3), "start": "2026-09-01", "end": "2026-10-31", "grace_days": 0,
    }
    _, page = check(client, **grouping)
    joint, livret = page["rows"]
    assert (joint["label"], livret["label"]) == ("Compte joint", "Livret")
    assert set(states(joint).values()) == {"covered"}
    assert set(states(livret).values()) == {"missing"}
    assert page["totals"]["missing"] == 2

    # An undated document of the group could be any of its missing ones.
    library.documents[3] = document(3, {5: "livret"})
    _, page = check(client, **grouping)
    assert set(states(page["rows"][1]).values()) == {"undetermined"}
    assert (page["undated"], page["rows"][1]["undated"]) == (1, 1)

    # A dated document without a group only makes its own period uncertain.
    library.documents[3] = document(3, {3: "2026-10-01"})
    expectation, page = check(client, **grouping)
    assert states(page["rows"][1]) == {"2026-09": "missing", "2026-10": "undetermined"}
    assert page["ungrouped"] == 1
    listed = got(client, f"/expectations/{expectation}/documents", period="2026-10")
    assert [item["document_id"] for item in listed["items"]] == [3]


@respx.mock
def test_unexpected_groups_permissions_and_edits(
    client: TestClient, auth_record: AuthSession, today: list[date]
) -> None:
    library = Library(
        document(1, {1: "A"}, created="2026-10-01"), document(2, {1: "B"}, created="2026-10-01")
    )
    grouping = {"group_by": custom(1), "expected_groups": ["A"], "start": "2026-10-01"}
    expectation, page = check(client, **grouping)
    assert page["other_groups"] == [{"value": "B", "label": "B", "count": 1}]
    library.hidden = {1}
    listed = got(client, f"/expectations/{expectation}/documents", period="2026-10", group=0)
    assert listed["items"] == [
        {"document_id": 1, "available": False, "title": None, "period_value": None}
    ]
    client.put(f"/api/v1/expectations/{expectation}", json={
        "name": "Relevé", "definition": definition(**grouping, end="2026-12-31"),
    })
    page = got(client, f"/expectations/{expectation}/coverage")
    assert page["outdated"] is True
    assert len(page["periods"]) == 2

    auth_record.paperless_user_id = 2
    assert client.get("/api/v1/expectations").json() == []
    for method, path in [
        ("GET", "/coverage"), ("GET", "/documents?period=2026"), ("POST", "/scans"),
        ("DELETE", ""),
    ]:
        url = f"/api/v1/expectations/{expectation}{path}"
        assert client.request(method, url).status_code == 404, path
    auth_record.paperless_user_id = 1
    assert client.delete(f"/api/v1/expectations/{expectation}").status_code == 204


@respx.mock
@pytest.mark.parametrize("extra", [
    {"end": "2025-12-31"},
    {"timezone": "Mars/Olympus"},
    {"group_by": custom(5)},
    {"group_by": custom(5), "expected_groups": ["Compte joint"]},
    {"group_by": custom(5), "expected_groups": ["joint", "joint"]},
    {"group_by": core("correspondent"), "expected_groups": ["1"]},
    {"group_by": custom(2), "expected_groups": ["EUR1.00"]},
    {"period_field": custom(1)},
    {"start": "0001-01-01"},
    {"start": "1990-01-01"},
])
def test_invalid_definitions(client: TestClient, extra: dict[str, Any]) -> None:
    Library()
    response = client.post(
        "/api/v1/expectations", json={"name": "Test", "definition": definition(**extra)}
    )
    assert response.status_code == 422, response.text
