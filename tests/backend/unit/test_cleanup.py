"""Close names, and the checks made before an item is deleted."""

from typing import Any

import httpx
import httpx2
import pytest
import respx
from fastapi.testclient import TestClient

from paperwrench.cleanup.names import close_names

API = "http://paperless.test/api"


@pytest.mark.parametrize(("left", "right"), [
    ("EDF", "E.D.F."),
    ("EDF", "edf SA"),
    ("Impots", "Impôts"),
    ("Assurance auto", "auto  assurance"),
    ("Assurance", "Assurances"),
    ("Mutuelle", "Mutulele"),
    ("Jean-Paul", "Jean Paul"),
    ("Facture 2024", "factures 2024"),
])
def test_close_names(left: str, right: str) -> None:
    assert close_names({1: left, 2: "Something else", 3: right}) == [[1, 3]]


@pytest.mark.parametrize(("left", "right"), [
    ("Facture 2024", "Facture 2025"),
    ("Lot 1", "Lot 11"),
    ("Free", "Tree"),
    ("SA", "SAS"),
    ("!", "?"),
    ("Banque", "Assurance"),
])
def test_different_names(left: str, right: str) -> None:
    assert close_names({1: left, 2: right}) == []


def _item(item_id: int, name: str, **values: Any) -> dict[str, Any]:
    return {"id": item_id, "name": name, "match": "", "matching_algorithm": 1,
            "document_count": 0, "user_can_change": True, "is_inbox_tag": False,
            "children": [], **values}


def _page(*items: Any) -> httpx.Response:
    return httpx.Response(200, json={"count": len(items), "next": None, "results": list(items)})


def _paperless(item: dict[str, Any], *, admin: bool = True) -> respx.Route:
    """An unused tag 7, deletable unless a test says otherwise."""
    respx.get(f"{API}/ui_settings/").mock(return_value=httpx.Response(
        200, json={"user": {"id": 1, "is_superuser": admin}}))
    respx.get(f"{API}/tags/7/").mock(return_value=httpx.Response(200, json=item))
    for path in ("trash", "workflows", "mail_rules"):
        respx.get(f"{API}/{path}/").mock(return_value=_page())
    return respx.delete(f"{API}/tags/7/").mock(return_value=httpx.Response(204))


def _delete(client: TestClient, name: str = "Old") -> httpx2.Response:
    response: httpx2.Response = client.post(
        "/api/v1/cleanup/tags/7/delete", json={"name": name}
    )
    return response


@respx.mock
def test_view_lists_unused_and_close_items(client: TestClient) -> None:
    respx.get(f"{API}/ui_settings/").mock(return_value=httpx.Response(403))
    respx.get(f"{API}/tags/").mock(return_value=_page(
        _item(1, "Insurance", document_count=4, matching_algorithm=6),
        _item(2, "insurances"),
        _item(3, "Inbox", is_inbox_tag=True),
        _item(4, "Parent", children=[_item(5, "Child")]),
        _item(5, "Child", document_count=None),
    ))
    body = client.get("/api/v1/cleanup/tags").json()
    assert body["counts_complete"] is False
    assert body["unused"] == [2]
    assert body["close"] == [[1, 2]]
    assert [item["automatic"] for item in body["items"]] == [True, False, False, False, False]
    assert client.get("/api/v1/cleanup/storage-paths").status_code == 422


@respx.mock
def test_an_unused_item_is_deleted_once(client: TestClient) -> None:
    route = _paperless(_item(7, "Old"))
    # Keys that look alike but do not name the tag.
    respx.get(f"{API}/workflows/").mock(return_value=_page(
        {"id": 7, "actions": [{"assign_tags": [8], "remove_all_tags": True,
                               "assign_correspondent": 7}]}))
    respx.get(f"{API}/mail_rules/").mock(return_value=_page({"assign_tag_from": 7}))
    assert _delete(client).status_code == 204
    assert route.call_count == 1


@respx.mock
@pytest.mark.parametrize(("change", "code"), [
    ({"document_count": 1}, "CLEANUP_STILL_USED"),
    ({"document_count": None}, "CLEANUP_STILL_USED"),
    ({"name": "New"}, "CLEANUP_CHANGED"),
    ({"is_inbox_tag": True}, "CLEANUP_INBOX_TAG"),
    ({"children": [{"id": 8}]}, "CLEANUP_HAS_CHILDREN"),
    ({"user_can_change": False}, "PAPERLESS_FORBIDDEN"),
])
def test_an_item_that_matters_is_kept(
    client: TestClient, change: dict[str, Any], code: str
) -> None:
    route = _paperless({**_item(7, "Old"), **change})
    assert _delete(client).json()["error"]["code"] == code
    assert not route.called


@respx.mock
def test_counts_seen_by_a_limited_account_are_not_trusted(client: TestClient) -> None:
    route = _paperless(_item(7, "Old"), admin=False)
    assert _delete(client).json()["error"]["code"] == "CLEANUP_NOT_ADMIN"
    assert not route.called


@respx.mock
@pytest.mark.parametrize(("path", "value", "code"), [
    ("trash", {"id": 1, "tags": [3, 7]}, "CLEANUP_IN_TRASH"),
    ("workflows", {"triggers": [{"filter_has_any_tags": [7]}]}, "CLEANUP_IN_WORKFLOW"),
    ("workflows", {"actions": [{"assign_tags": [7]}]}, "CLEANUP_IN_WORKFLOW"),
    ("mail_rules", {"assign_tags": [7]}, "CLEANUP_IN_WORKFLOW"),
])
def test_uses_outside_documents_are_found(
    client: TestClient, path: str, value: dict[str, Any], code: str
) -> None:
    route = _paperless(_item(7, "Old"))
    respx.get(f"{API}/{path}/").mock(return_value=_page(value))
    assert _delete(client).json()["error"]["code"] == code
    assert not route.called


@respx.mock
def test_a_lost_answer_is_not_repeated(client: TestClient) -> None:
    route = _paperless(_item(7, "Old"))
    route.mock(side_effect=httpx.ReadTimeout("lost"))
    assert _delete(client).json()["error"]["code"] == "PAPERLESS_UNREACHABLE"
    assert route.call_count == 1
