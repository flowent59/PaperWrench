"""Figures of charts: dates, periods, currencies, comparisons and their documents."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient

from paperwrench.api.v1 import analytics
from paperwrench.auth import AuthSession
from tests.backend.unit.scan_fixtures import Library
from tests.backend.unit.scan_fixtures import core
from tests.backend.unit.scan_fixtures import custom
from tests.backend.unit.scan_fixtures import document

AMOUNT, DUE, QUANTITY, NET, WRITTEN = 2, 3, 4, 8, 1


@pytest.fixture(autouse=True)
def today(monkeypatch: pytest.MonkeyPatch) -> list[date]:
    current = [date(2026, 9, 10)]
    monkeypatch.setattr(analytics, "_today", lambda: current[0])
    return current


def chart(field: int | None = AMOUNT, **extra: Any) -> dict[str, Any]:
    source = {"field": custom(field) if field else None, **extra.pop("source", {})}
    return {"sources": [source], **extra}


def compute(client: TestClient, definition: dict[str, Any]) -> dict[str, Any]:
    response = client.post("/api/v1/analytics/charts/compute", json=definition)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    assert result["matched"] == result["counted"] + sum(result["excluded"].values())
    return result


def documents(client: TestClient, definition: dict[str, Any], **wanted: Any) -> list[int]:
    response = client.post(
        "/api/v1/analytics/charts/documents", json={"definition": definition, **wanted}
    )
    assert response.status_code == 200, response.text
    return [item["document_id"] for item in response.json()]


def values(series: dict[str, Any]) -> dict[str, float]:
    return {
        point["period"]: float(point["value"])
        for point in series["points"] if point["value"] is not None
    }


@respx.mock
def test_old_documents_imported_together_keep_their_own_month(client: TestClient) -> None:
    added = "2026-09-01T10:00:00Z"
    Library(
        document(1, {AMOUNT: "EUR10.00"}, created="2024-12-31", added=added),
        document(2, {AMOUNT: "EUR20.00"}, created="2025-01-01", added=added),
        document(3, {AMOUNT: "EUR5.50"}, created="2025-03-09", added=added),
        document(4, {AMOUNT: "EUR-2.00"}, created="2025-03-31", added=added),
    )
    definition = chart(range={"kind": "all"})
    result = compute(client, definition)
    [series] = result["series"]
    assert [slot["key"] for slot in result["slots"]] == ["2024-12", "2025-01", "2025-02", "2025-03"]
    # February has no document: empty, and not zero.
    assert series["points"][2] == {"period": "2025-02", "value": None, "count": 0, "change": None}
    assert values(series) == {"2024-12": 10, "2025-01": 20, "2025-03": 3.5}
    assert float(series["points"][1]["change"]["value"]) == 10
    assert series["points"][1]["change"]["percent"] == 100
    assert series["points"][3]["change"] is None
    assert documents(client, definition, series=series["key"], period="2025-03") == [3, 4]
    assert documents(client, definition) == [1, 2, 3, 4]

    by_arrival = compute(client, chart(
        range={"kind": "all"}, source={"period_field": core("added")}
    ))
    assert values(by_arrival["series"][0]) == {"2026-09": 33.5}
    yearly = compute(client, chart(range={"kind": "all"}, group_by="yearly"))
    assert values(yearly["series"][0]) == {"2024": 10, "2025": 23.5}


@respx.mock
def test_ranges_count_what_they_leave_out(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR1.00"}, created="2025-09-30"),
        document(2, {AMOUNT: "EUR2.00"}, created="2025-10-01"),
        document(3, {AMOUNT: "EUR4.00"}, created="2026-09-30"),
        document(4, {AMOUNT: "EUR8.00"}, created=None),
    )

    def total(**wanted: Any) -> float:
        result = compute(client, chart(range=wanted))
        return float(result["series"][0]["total"])

    latest = compute(client, chart())
    assert (latest["start"], latest["end"]) == ("2025-10-01", "2026-09-30")
    assert len(latest["slots"]) == 12
    assert latest["slots"][-1]["current"] is True
    assert latest["excluded"]["out_of_range"] == 1
    assert latest["excluded"]["no_period"] == 1
    assert documents(client, chart(), excluded="no_period") == [4]
    assert total(kind="year", year=2025) == 3
    assert total(kind="this_year") == 4
    assert total(kind="between", start="2025-09-30", end="2025-10-01") == 3
    assert total(kind="all") == 7


@respx.mock
def test_currencies_never_mix_and_unreadable_values_are_set_aside(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR10.00"}), document(2, {AMOUNT: "CHF7.00"}),
        document(3, {AMOUNT: "eur1.00"}), document(4, {AMOUNT: None}), document(5),
        document(6, {AMOUNT: "ten"}), document(7, {AMOUNT: "0.50"}),
    )
    result = compute(client, chart(range={"kind": "all"}))
    assert {item["unit"]["currency"]: float(item["total"]) for item in result["series"]} == {
        None: 0.5, "CHF": 7, "EUR": 11,
    }
    assert result["excluded"]["no_value"] == 2
    assert result["excluded"]["invalid_value"] == 1


@respx.mock
def test_written_periods_are_read_or_left_to_check(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR10.00", WRITTEN: "Avril 2026"}, created="2026-06-01"),
        document(2, {AMOUNT: "EUR20.00", WRITTEN: "Mai 2026"}, created="2026-06-01"),
        document(3, {AMOUNT: "EUR40.00", WRITTEN: "bientôt"}, created="2026-06-01"),
        document(4, {AMOUNT: "EUR80.00", WRITTEN: "2026"}, created="2026-06-01"),
    )
    source = {"period_field": custom(WRITTEN)}
    monthly = compute(client, chart(source=source))
    assert values(monthly["series"][0]) == {"2026-04": 10, "2026-05": 20}
    assert monthly["excluded"]["no_period"] == 2
    yearly = compute(client, chart(source=source, group_by="yearly", range={"kind": "this_year"}))
    assert values(yearly["series"][0]) == {"2026": 110}


@respx.mock
def test_every_calculation_and_a_plain_count(client: TestClient) -> None:
    Library(
        document(1, {QUANTITY: 4}, created="2026-01-20"),
        document(2, {QUANTITY: 1}, created="2026-01-10"),
        document(3, {QUANTITY: 0}, created="2026-01-15"),
        document(4, created="2026-01-01"),
    )
    expected = {"sum": 5, "average": 5 / 3, "minimum": 0, "maximum": 4, "last": 4}
    for calculation, value in expected.items():
        result = compute(client, chart(QUANTITY, calculation=calculation))
        assert values(result["series"][0])["2026-01"] == pytest.approx(value)
    counted = compute(client, chart(None, calculation="count"))
    assert values(counted["series"][0])["2026-01"] == 4
    assert values(counted["series"][0])["2026-02"] == 0


@respx.mock
def test_one_line_per_correspondent_and_the_smallest_together(client: TestClient) -> None:
    Library(*(
        document(i, {AMOUNT: f"EUR{i}.00"}, correspondent=i) for i in range(1, 12)
    ), document(20, {AMOUNT: "EUR100.00"}, correspondent=None))
    definition = chart(split_by="correspondent", display="share", range={"kind": "all"})
    result = compute(client, definition)
    assert len(result["series"]) == 8
    assert result["series"][0]["key"].endswith(":none")
    others = result["series"][-1]
    assert others["others"] is True
    assert float(others["total"]) == 1 + 2 + 3 + 4 + 5
    assert sum(item["share"] for item in result["series"]) == pytest.approx(100)
    assert documents(client, definition, series=others["key"]) == [1, 2, 3, 4, 5]


@respx.mock
def test_years_side_by_side(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR10.00"}, created="2025-04-02"),
        document(2, {AMOUNT: "EUR15.00"}, created="2026-04-20"),
        document(3, {AMOUNT: "EUR1.00"}, created="2012-04-20"),
    )
    definition = chart(compare_years=True, range={"kind": "all"})
    result = compute(client, definition)
    assert len(result["slots"]) == 12
    assert [item["label"] for item in result["series"]] == ["2025", "2026"]
    assert result["excluded"]["out_of_range"] == 1
    later = result["series"][1]
    assert values(later) == {"2026-04": 15}
    assert later["points"][3]["change"]["percent"] == 50
    assert documents(client, definition, series=later["key"], period="2026-04") == [2]


@respx.mock
def test_two_sources_show_their_gap_and_who_stands_alone(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR10.00", NET: "EUR8.00"}, created="2026-01-02"),
        document(2, {AMOUNT: "EUR10.00"}, created="2026-02-02"),
    )
    result = compute(client, {
        "sources": [{"field": custom(AMOUNT)}, {"field": custom(NET)}],
        "range": {"kind": "all"},
    })
    [row] = result["gaps"]
    assert [(item["value"] and float(item["value"]), item["only"]) for item in row["values"]] == [
        (2, None), (None, 0),
    ]


@respx.mock
def test_dividing_uses_totals_and_sets_missing_divisors_aside(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR10.00", QUANTITY: 100}),
        document(2, {AMOUNT: "EUR50.00", QUANTITY: 200}),
        document(3, {AMOUNT: "EUR50.00", QUANTITY: 0}),
        document(4, {AMOUNT: "EUR50.00"}),
    )
    result = compute(client, chart(source={"divided_by": custom(QUANTITY)}))
    assert float(result["series"][0]["total"]) == pytest.approx(0.2)
    assert result["series"][0]["unit"] == {"kind": "money", "currency": "EUR"}
    assert result["excluded"]["no_divisor"] == 2
    ratio = compute(client, chart(source={"divided_by": custom(NET)}))
    assert ratio["series"] == []


@respx.mock
def test_running_total_starts_again_each_year(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR5.00"}, created="2025-11-02"),
        document(2, {AMOUNT: "EUR1.00"}, created="2026-01-02"),
        document(3, {AMOUNT: "EUR2.00"}, created="2026-03-02"),
    )
    definition = chart(cumulative=True, display="line")
    series = compute(client, definition)["series"][0]
    assert values(series) == {"2025-11": 5, "2025-12": 5, "2026-01": 1, "2026-02": 1, "2026-03": 3}
    assert documents(client, definition, period="2026-03") == [2, 3]


@respx.mock
def test_a_single_figure_is_compared_with_the_same_days_before(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR10.00"}, created="2025-09-10"),
        document(2, {AMOUNT: "EUR90.00"}, created="2025-09-11"),
        document(3, {AMOUNT: "EUR15.00"}, created="2026-02-01"),
    )
    result = compute(client, chart(display="number", range={"kind": "this_year"}))
    assert result["slots"] == []
    assert (result["previous_start"], result["previous_end"]) == ("2025-01-01", "2025-09-10")
    assert float(result["series"][0]["previous"]) == 10
    assert result["series"][0]["change"]["percent"] == 50
    whole = compute(client, chart(display="number", range={"kind": "year", "year": 2026}))
    assert whole["previous_end"] == "2025-09-10"


@respx.mock
def test_charts_of_a_board_read_the_documents_once(
    client: TestClient, auth_record: AuthSession
) -> None:
    library = Library(*(document(i, {AMOUNT: "EUR1.00"}) for i in range(1, 251)))
    compute(client, chart())
    compute(client, chart(group_by="yearly", range={"kind": "all"}))
    assert library.pages == [1, 2, 3]
    library.documents[1]["custom_fields"] = []
    assert client.post(
        "/api/v1/analytics/charts/compute?fresh=true", json=chart()
    ).json()["counted"] == 249
    auth_record.document_cache.ttl_seconds = -1
    compute(client, chart())
    assert len(library.pages) == 9


@respx.mock
def test_only_filled_numbers_are_offered(client: TestClient) -> None:
    Library(
        document(1, {AMOUNT: "EUR1.00", QUANTITY: None, WRITTEN: "Avril 2026"}),
        document(2, {AMOUNT: "EUR1.00", NET: "EUR1.00", DUE: "2026-01-01"}),
    )
    found = client.post("/api/v1/analytics/fields", json={}).json()
    assert [(item["field"]["display_name"], item["filled"]) for item in found["fields"]] == [
        ("Montant", 2), ("Net", 1),
    ]
    assert found["documents"] == 2


@respx.mock
@pytest.mark.parametrize(("definition", "code"), [
    (chart(99), "ANALYSIS_FIELD_GONE"),
    (chart(WRITTEN), "ANALYSIS_FIELD_GONE"),
    (chart(source={"period_field": custom(AMOUNT)}), "ANALYSIS_FIELD_GONE"),
    (chart(range={"kind": "all"}), "ANALYSIS_TOO_MANY_PERIODS"),
    (chart(calculation="count"), "VALIDATION_ERROR"),
    (chart(display="share"), "VALIDATION_ERROR"),
    (chart(range={"kind": "between", "start": "2026-02-01", "end": "2026-01-01"}),
     "VALIDATION_ERROR"),
])
def test_impossible_charts_are_refused(
    client: TestClient, definition: dict[str, Any], code: str
) -> None:
    Library(
        document(1, {AMOUNT: "EUR1.00"}, created="1001-01-01"), document(2, {AMOUNT: "EUR1.00"}),
    )
    response = client.post("/api/v1/analytics/charts/compute", json=definition)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == code


# -------------------------------------------------------------------- saved


def save(client: TestClient, kind: str, name: str, definition: dict[str, Any]) -> Any:
    return client.post(
        "/api/v1/analytics/saved", json={"kind": kind, "name": name, "definition": definition}
    )


@respx.mock
def test_saved_charts_and_boards_are_private_and_hold_no_value(
    client: TestClient, auth_record: AuthSession
) -> None:
    Library(document(1, {AMOUNT: "EUR123.45"}))
    first = save(client, "chart", ' Assurance "auto" ', chart()).json()
    second = save(client, "chart", "Salaire", chart(target={"value": "1000", "currency": "EUR"}))
    assert first["name"] == 'Assurance "auto"'
    assert save(client, "chart", "Salaire", chart()).status_code == 409
    board = save(
        client, "board", "Budget", {"charts": [second.json()["id"], first["id"]]}
    ).json()
    assert save(client, "board", "Autre", {"charts": [999]}).status_code == 404
    compute(client, first["definition"])
    listed = client.get("/api/v1/analytics/saved")
    assert "123.45" not in listed.text
    assert len(listed.json()) == 3

    path = f"/api/v1/analytics/saved/{board['id']}"
    wrong = {"kind": "chart", "name": "x", "definition": chart()}
    assert client.put(path, json=wrong).status_code == 404
    auth_record.paperless_user_id = 2
    assert client.get("/api/v1/analytics/saved").json() == []
    assert client.delete(path).status_code == 404
    renamed = {"kind": "board", "name": "x", "definition": {"charts": []}}
    assert client.put(path, json=renamed).status_code == 404
    assert save(client, "board", "Vol", {"charts": [first["id"]]}).status_code == 404
    auth_record.paperless_user_id = 1

    assert client.delete(f"/api/v1/analytics/saved/{first['id']}").status_code == 204
    [left] = [
        item for item in client.get("/api/v1/analytics/saved").json() if item["kind"] == "board"
    ]
    assert left["definition"]["charts"] == [second.json()["id"]]


# ---------------------------------------------------------------- statement


@respx.mock
def test_a_statement_adds_up_the_documents_it_lists(client: TestClient) -> None:
    library = Library(
        *(document(m, {AMOUNT: f"EUR{m}.10"}, created=f"2025-{m:02d}-15", document_type=3)
          for m in range(1, 12)),
        document(20, {AMOUNT: "EUR50.00"}, created="2024-05-01", document_type=3),
        document(21, {}, created="2025-05-01", document_type=3),
        document(22, {}, created="2023-05-01", document_type=3),
    )
    assert library
    query = {"filters": {"root": {"kind": "group", "operator": "and", "children": [
        {"kind": "condition", "field": core("document_type"), "operator": "equals", "value": 3},
    ]}}}
    line = {"name": "Salaires", "source": {"field": custom(AMOUNT), "applies_when": query}}
    definition = {"lines": [line]}
    assert save(client, "statement", "Impôts", definition).status_code == 201

    def row() -> dict[str, Any]:
        response = client.post(
            "/api/v1/analytics/statements/compute", json={"definition": definition, "year": 2025}
        )
        assert response.status_code == 200, response.text
        assert response.json()["under_way"] is False
        found: dict[str, Any] = response.json()["rows"][0]
        return found

    found = row()
    [total] = found["totals"]
    assert float(total["total"]) == pytest.approx(
        sum(float(item["value"]) for item in found["documents"])
    )
    assert float(total["previous"]) == 50
    assert [item["document_id"] for item in found["to_check"]["no_value"]] == [21]
    assert found["missing"] == []

    client.post("/api/v1/expectations", json={"name": "Bulletins", "definition": {
        "applies_when": query, "frequency": "monthly", "start": "2024-01-01",
        "period_field": core("created"),
    }})
    client.post("/api/v1/expectations", json={"name": "Tout", "definition": {
        "frequency": "monthly", "start": "2024-01-01", "period_field": core("created"),
    }})
    found = row()
    assert found["missing"] == [
        {"expectation": "Bulletins", "group": None, "periods": ["2025-12"]}
    ]
    assert found["incomplete"] is True
