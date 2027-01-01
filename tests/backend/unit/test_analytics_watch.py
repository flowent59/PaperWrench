"""Amounts out of the ordinary, amounts that come back, and dates ahead."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from datetime import timedelta
from random import Random
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient

from paperwrench.api.v1 import analytics
from paperwrench.auth import AuthSession
from tests.backend.unit.scan_fixtures import Library
from tests.backend.unit.scan_fixtures import core
from tests.backend.unit.scan_fixtures import document
from tests.backend.unit.scan_fixtures import got

TODAY = date(2026, 12, 20)
AMOUNT, DUE = 2, 3


@pytest.fixture(autouse=True)
def today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(analytics, "_today", lambda: TODAY)


def bills(
    first_id: int, amounts: Sequence[float], *, correspondent: int = 7, step: int = 1,
    last: tuple[int, int] = (2026, 12),
) -> list[dict[str, Any]]:
    """One document every ``step`` months, the last one in ``last``."""
    end = last[0] * 12 + last[1] - 1
    months = [end - step * (len(amounts) - 1 - index) for index in range(len(amounts))]
    return [
        document(
            first_id + index, {AMOUNT: f"EUR{amount:.2f}"}, correspondent=correspondent,
            created=date(month // 12, month % 12 + 1, 5 + index % 3).isoformat(),
        )
        for index, (month, amount) in enumerate(zip(months, amounts, strict=True))
    ]


def watch(client: TestClient) -> dict[str, Any]:
    return got(client, "/analytics/watch", fresh=True)


@respx.mock
def test_a_much_higher_bill_is_shown_once_with_its_comparison(client: TestClient) -> None:
    Library(*bills(1, [30, 30, 31, 30, 30, 30, 80, 80, 80]))
    found = watch(client)
    [signal] = found["unusual"]
    assert (signal["document_id"], float(signal["value"]), float(signal["usual"])) == (7, 80, 30)
    assert [item["document_id"] for item in signal["compared"]] == [1, 2, 3, 4, 5, 6]


@respx.mock
def test_too_few_documents_say_nothing(client: TestClient) -> None:
    Library(*bills(1, [30, 30, 30, 30, 90]), document(50, {AMOUNT: "EUR900.00"}))
    assert watch(client)["unusual"] == []


@respx.mock
def test_a_dismissed_signal_returns_only_with_new_values(
    client: TestClient, auth_record: AuthSession
) -> None:
    library = Library(*bills(1, [30, 30, 30, 30, 30, 90]))
    signal = watch(client)["unusual"][0]
    path = f"/api/v1/analytics/watch/dismissed/{signal['id']}"
    assert client.put(path).status_code == 204
    assert watch(client)["unusual"][0]["dismissed"] is True
    auth_record.paperless_user_id = 2
    assert watch(client)["unusual"][0]["dismissed"] is False
    auth_record.paperless_user_id = 1
    library.documents[6]["custom_fields"] = [{"field": AMOUNT, "value": "EUR95.00"}]
    assert watch(client)["unusual"][0]["dismissed"] is False
    library.documents[6]["custom_fields"] = [{"field": AMOUNT, "value": "EUR90.00"}]
    assert client.delete(path).status_code == 204
    assert watch(client)["unusual"][0]["dismissed"] is False
    assert client.put("/api/v1/analytics/watch/dismissed/nope").status_code == 404


@respx.mock
def test_regular_amounts_their_cost_their_rise_and_their_end(client: TestClient) -> None:
    Library(
        *bills(1, [10] * 8 + [12] * 5, correspondent=7),
        *bills(20, [300, 310, 340], correspondent=8, step=12, last=(2026, 3)),
        *bills(30, [50] * 8, correspondent=9, last=(2026, 6)),
        *bills(40, [90, 20, 30, 100], correspondent=10, step=3, last=(2026, 11)),
        *bills(50, [5, 5], correspondent=11),
    )
    found = {item["document_ids"][-1]: item for item in watch(client)["regular"]}
    assert set(found) == {1, 20, 30, 40}
    monthly, yearly, stopped, quarterly = found[1], found[20], found[30], found[40]
    assert monthly["rhythm"] == "monthly"
    assert float(monthly["yearly_total"]) == 7 * 10 + 5 * 12
    assert float(monthly["change"]["after"]) == 12
    assert monthly["change"]["percent"] == pytest.approx(20)
    assert (yearly["rhythm"], yearly["stopped"]) == ("yearly", False)
    assert float(yearly["change"]["before"]) == 310
    assert stopped["stopped"] is True
    # A bill that moves each time has no price to compare.
    assert (quarterly["rhythm"], quarterly["change"]) == ("quarterly", None)


@respx.mock
def test_expected_documents_stay_in_their_own_screen(client: TestClient) -> None:
    Library(*bills(30, [50] * 8, last=(2026, 6)))
    assert watch(client)["regular"][0]["stopped"] is True
    client.post("/api/v1/expectations", json={"name": "Factures", "definition": {
        "applies_when": {"filters": {"root": {"kind": "group", "operator": "and", "children": [
            {"kind": "condition", "field": core("correspondent"), "operator": "equals",
             "value": 7},
        ]}}},
        "frequency": "monthly", "start": "2024-01-01", "period_field": core("created"),
    }})
    assert watch(client)["regular"][0]["stopped"] is False


@respx.mock
def test_coming_dates_of_the_chosen_field(client: TestClient) -> None:
    Library(
        document(1, {DUE: "2027-02-01"}), document(2, {DUE: "2026-12-20"}),
        document(3, {DUE: "2026-12-19"}), document(4, {DUE: None}),
    )
    found = watch(client)
    assert found["coming"] == []
    assert [item["name"] for item in found["date_choices"]] == ["Échéance"]
    wrong = {"amount_fields": [], "date_fields": [AMOUNT]}
    assert client.put("/api/v1/analytics/watch/settings", json=wrong).status_code == 422
    chosen = {"amount_fields": [], "date_fields": [DUE]}
    assert client.put("/api/v1/analytics/watch/settings", json=chosen).status_code == 204
    assert [item["document_id"] for item in watch(client)["coming"]] == [2, 1]


@respx.mock
def test_false_signals_stay_rare(client: TestClient, capsys: pytest.CaptureFixture[str]) -> None:
    """Ordinary bills over two years: stable, seasonal, credited, with a new price, and receipts."""
    random = Random(7)
    library: list[dict[str, Any]] = []
    for group in range(250):
        kind = group % 5
        amounts: list[float] = []
        for month in range(24):
            amount = 40 * (1 + random.uniform(-0.05, 0.05))
            if kind == 1:  # Heating: three times more in winter.
                amount *= 3 if month % 12 in {0, 1, 2, 10, 11} else 1
            if kind == 2 and month % 9 == 4:
                amount = -amount
            if kind == 3 and month >= 17:
                amount *= 1.2
            if kind == 4:  # Nothing is usual in a shop.
                amount = random.uniform(4, 120)
            amounts.append(amount)
        library += bills(1 + group * 24, amounts, correspondent=group + 1)
    Library(*library, page_size=5000)
    found = watch(client)
    recent = sum(
        TODAY - date.fromisoformat(item["created"]) <= timedelta(days=366) for item in library
    )
    rate = len(found["unusual"]) / recent
    with capsys.disabled():
        print(f"\nfalse signals: {len(found['unusual'])} of {recent} documents ({rate:.2%})")
    assert rate < 0.01
