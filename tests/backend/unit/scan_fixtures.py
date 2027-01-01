"""A mocked Paperless library that scans can walk page by page."""

from __future__ import annotations

import json
from typing import Any

import httpx
import respx
from fastapi.testclient import TestClient

from tests.backend.unit.test_api_documents import _mock_reference_endpoints

BASE = "http://paperless.test/api/documents/"
FIELDS: list[dict[str, Any]] = [
    {"id": 1, "name": "Référence", "data_type": "string"},
    {"id": 2, "name": "Montant", "data_type": "monetary"},
    {"id": 3, "name": "Échéance", "data_type": "date"},
    {"id": 4, "name": "Quantité", "data_type": "integer"},
    {"id": 5, "name": "Compte", "data_type": "select", "extra_data": {"select_options": [
        {"id": "joint", "label": "Compte joint"}, {"id": "livret", "label": "Livret"},
    ]}},
    {"id": 6, "name": "Payé", "data_type": "boolean"},
    {"id": 7, "name": "Référence bis", "data_type": "string"},
    {"id": 8, "name": "Net", "data_type": "monetary"},
]


def core(name: str) -> dict[str, Any]:
    return {"source": "core", "name": name}


def custom(field_id: int) -> dict[str, Any]:
    return {"source": "custom_field", "field_id": field_id}


def document(
    document_id: int, values: dict[int, Any] | None = None, **extra: Any
) -> dict[str, Any]:
    return {
        "id": document_id, "title": f"Document {document_id}", "created": "2026-01-15",
        "user_can_change": True, **extra,
        "custom_fields": [{"field": key, "value": value} for key, value in (values or {}).items()],
    }


class Library:
    """Documents in creation order. ``hidden`` ones left this user's view."""

    def __init__(self, *documents: dict[str, Any], page_size: int = 100) -> None:
        self.documents = {item["id"]: item for item in documents}
        self.page_size = page_size
        self.hidden: set[int] = set()
        self.pages: list[int] = []
        _mock_reference_endpoints(custom_fields=FIELDS)
        #: Only a Job may write. Scans and reviews never do.
        self.writable = False
        self.trash: dict[int, dict[str, Any]] = {}
        #: Writes in order, as ``METHOD path``.
        self.writes: list[str] = []
        #: Answers that replace the ordinary one, once the write is done or not.
        self.refusals: dict[str, httpx.Response | Exception] = {}
        self.user: dict[str, Any] = {
            "user": {"id": 1, "is_superuser": False}, "permissions": ["delete_document"],
        }
        respx.get("http://paperless.test/api/ui_settings/").mock(
            side_effect=lambda _: httpx.Response(200, json=self.user)
        )
        respx.route(method__in=["PATCH", "POST", "PUT", "DELETE"]).mock(side_effect=self._write)
        respx.get(BASE).mock(side_effect=self._list)
        respx.get(url__regex=rf"{BASE}(?P<pk>\d+)/$").mock(side_effect=self._read)

    def _list(self, request: httpx.Request) -> httpx.Response:
        assert "content" not in request.url.params["fields"].split(",")
        if wanted := request.url.params.get("id__in"):
            found = [
                self.documents[key] for key in map(int, wanted.split(","))
                if key in self.documents and key not in self.hidden
            ]
            return httpx.Response(200, json={"count": len(found), "next": None, "results": found})
        assert request.url.params["ordering"] == "added"
        page = int(request.url.params["page"])
        self.pages.append(page)
        items = [item for key, item in self.documents.items() if key not in self.hidden]
        end = page * self.page_size
        return httpx.Response(200, json={
            "count": len(items), "previous": None,
            "next": "http://elsewhere/next" if end < len(items) else None,
            "results": items[end - self.page_size : end],
        })

    def _write(self, request: httpx.Request) -> httpx.Response:
        assert self.writable, "Attempted to modify Paperless"
        path = request.url.path.removeprefix("/api/").rstrip("/")
        self.writes.append(f"{request.method} {path}")
        refusal = self.refusals.get(self.writes[-1])
        if isinstance(refusal, httpx.Response):
            return refusal
        answer = self._written(request, path)
        if refusal is not None:
            raise refusal
        return answer

    def _written(self, request: httpx.Request, path: str) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        if path == "trash":
            assert body["action"] == "restore", "The trash must never be emptied"
            if not set(body["documents"]) <= set(self.trash):
                return httpx.Response(400, json={"documents": ["Not deleted"]})
            for key in body["documents"]:
                self.documents[key] = self.trash.pop(key)
            return httpx.Response(200, json={"result": "OK"})
        key = int(path.split("/")[1])
        if key not in self.documents:
            return httpx.Response(404, json={"detail": "Not found"})
        found = self.documents[key]
        if request.method == "DELETE":
            self.trash[key] = self.documents.pop(key)
            return httpx.Response(204)
        if path.endswith("/notes"):
            found["notes"] = [*found.get("notes", []), body]
            found["modified"] = f"2026-12-31T00:00:{len(found['notes']):02d}Z"
            return httpx.Response(200, json=found["notes"])
        assert request.method == "PATCH"
        self.documents[key] = {**found, **body}
        return httpx.Response(200, json=self.documents[key])

    def _read(self, _: httpx.Request, pk: str) -> httpx.Response:
        if int(pk) in self.hidden or int(pk) not in self.documents:
            return httpx.Response(404, json={"detail": "Not found"})
        return httpx.Response(200, json=self.documents[int(pk)])


def finish(client: TestClient, scan: dict[str, Any]) -> dict[str, Any]:
    """Advance until the scan stops, as the page does."""
    for _ in range(50):
        response = client.post(f"/api/v1/scans/{scan['id']}/advance")
        assert response.status_code == 200, response.text
        scan = dict(response.json())
        if scan["status"] != "running":
            return scan
    raise AssertionError("The scan did not end")


def started(client: TestClient, path: str, body: Any = None) -> dict[str, Any]:
    response = client.post(f"/api/v1{path}", json=body)
    assert response.status_code == 201, response.text
    return dict(response.json())


def got(client: TestClient, path: str, **params: Any) -> dict[str, Any]:
    response = client.get(f"/api/v1{path}", params=params)
    assert response.status_code == 200, response.text
    return dict(response.json())
