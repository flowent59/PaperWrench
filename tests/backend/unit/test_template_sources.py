"""Names, date formats and replacements in templates, and excluded documents."""

from __future__ import annotations

from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

from paperwrench.db.models import Job
from paperwrench.db.models import JobTarget
from paperwrench.db.models import TargetStatus
from paperwrench.db.session import session_scope
from paperwrench.errors import PaperWrenchError
from paperwrench.jobs.model import CreateJob
from paperwrench.jobs.store import create_job
from paperwrench.jobs.store import job_view
from paperwrench.jobs.store import retryable_targets
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import Document
from paperwrench.transformations import Transformation
from paperwrench.transformations import evaluate
from paperwrench.transformations import validate
from tests.backend.unit.test_api_documents import _mock_reference_endpoints
from tests.backend.unit.test_jobs import Harness
from tests.backend.unit.test_jobs import harness  # noqa: F401
from tests.backend.unit.test_previews import doc
from tests.backend.unit.test_transformations import core
from tests.backend.unit.test_transformations import custom
from tests.backend.unit.test_transformations import spec

DEFINITIONS = {
    1: CustomField(id=1, name="Échéance", data_type="date"),
    2: CustomField(id=2, name="Note", data_type="string"),
}
NAMES = {"correspondent": {7: "EDF"}, "document_type": {3: "Facture"}, "storage_path": {}}


def template(text: str, options: dict[str, Any] | None = None, **bindings: Any) -> dict[str, Any]:
    return {
        "operation": "template", "field": core("title"), "template": text, "bindings": bindings,
        **({"options": options} if options is not None else {}),
    }


def rendered(document: Document, operation: dict[str, Any]) -> Any:
    change = evaluate(document, spec(operation), DEFINITIONS, NAMES).changes[0]
    return change.issue.code if change.issue else change.intended.raw  # type: ignore[union-attr]


def paper(**fields: Any) -> Document:
    return Document(id=100, title="t", created="2026-12-29", **fields)


def test_references_are_written_by_name() -> None:
    operation = template("{type} {who}", type=core("document_type"), who=core("correspondent"))
    assert rendered(paper(correspondent=7, document_type=3), operation) == "Facture EDF"
    # Never an ID, nor a blank, when the name is not visible.
    assert rendered(paper(correspondent=8, document_type=3), operation) == "TEMPLATE_UNRESOLVED"
    assert rendered(paper(document_type=3), operation) == "TEMPLATE_UNRESOLVED"
    path = template("{p}", {"p": {"fallback": "?"}}, p=core("storage_path"))
    assert rendered(paper(), path) == "?"
    assert rendered(paper(storage_path=5), path) == "TEMPLATE_UNRESOLVED"


@pytest.mark.parametrize("wanted,expected", [
    (None, "2026-12-29"), ("YYYY-MM", "2026-12"), ("DD/MM/YYYY", "29/12/2026"),
    ("YYYY", "2026"), ("YYYYMMDD", "20261229"),
])
def test_date_formats(wanted: str | None, expected: str) -> None:
    options = {"d": {"date_format": wanted}} if wanted else {}
    assert rendered(paper(), template("{d}", options, d=core("created"))) == expected
    entry = [{"field": 1, "value": "2026-12-29"}]
    assert rendered(paper(custom_fields=entry), template("{d}", options, d=custom(1))) == expected


def test_a_date_with_a_time_keeps_the_day_paperless_shows() -> None:
    document = paper(added="2026-12-29T23:30:00.123456+01:00")
    operation = template("{d}", {"d": {"date_format": "DD.MM.YYYY"}}, d=core("added"))
    assert rendered(document, operation) == "29.12.2026"
    broken = template("{d}", {"d": {"date_format": "YYYY", "fallback": "x"}}, d=custom(1))
    assert rendered(paper(custom_fields=[{"field": 1, "value": "hier"}]), broken) == (
        "TEMPLATE_UNRESOLVED"
    )


@pytest.mark.parametrize("fields", [
    [], [{"field": 2, "value": None}], [{"field": 2, "value": ""}],
])
def test_replacement_of_an_empty_source(fields: list[dict[str, Any]]) -> None:
    document = paper(custom_fields=fields)
    assert rendered(document, template("a{n}", n=custom(2))) == "TEMPLATE_UNRESOLVED"
    assert rendered(document, template("a{n}", {"n": {"fallback": ""}}, n=custom(2))) == "a"
    assert rendered(document, template("a{n}", {"n": {"fallback": "{x}"}}, n=custom(2))) == "a{x}"


def test_options_are_checked_and_absent_from_older_operations() -> None:
    wrong_type = template("{n}", {"n": {"date_format": "YYYY"}}, n=custom(2))
    unknown = template("{n}", {"other": {"fallback": ""}}, n=custom(2))
    for operation in (wrong_type, unknown):
        issues = validate(spec(operation), DEFINITIONS)
        assert [issue.code for issue in issues] == ["INVALID_TEMPLATE"]
    with pytest.raises(ValidationError):
        spec(template("{d}", {"d": {"date_format": "%Y"}}, d=core("created")))
    # An approved schedule compares this text.
    assert "options" not in spec(template("{n}", n=custom(2))).model_dump_json()
    kept = spec(template("{n}", {"n": {"fallback": "-"}}, n=custom(2)))
    assert Transformation.model_validate_json(kept.model_dump_json()) == kept


@respx.mock
def test_one_document_evaluation_reads_only_the_names_it_needs(client: TestClient) -> None:
    _mock_reference_endpoints(correspondents=[{"id": 7, "name": "EDF"}])
    respx.get("http://paperless.test/api/documents/1/").mock(
        return_value=httpx.Response(200, json=doc(1, correspondent=7))
    )
    body = spec(template("{who}", who=core("correspondent"))).model_dump(mode="json")
    result = client.post("/api/v1/transformations/documents/1/evaluate", json=body).json()
    assert result["changes"][0]["intended"]["raw"] == "EDF"
    paths = {call.request.url.path for call in respx.calls}
    assert "/api/correspondents/" in paths and "/api/storage_paths/" not in paths


async def test_a_job_uses_names_and_refuses_one_renamed_since_the_preview(
    harness: Harness,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from paperwrench.paperless.models import Correspondent

    people = [Correspondent(id=7, name="EDF"), Correspondent(id=8, name="Orange")]

    async def listed() -> list[Correspondent]:
        return people

    refresh = harness.registry.refresh

    async def refreshed(kind: Any = None) -> None:
        if kind != "correspondent":
            await refresh(kind)

    monkeypatch.setattr(harness.registry, "all_correspondents", listed)
    monkeypatch.setattr(harness.registry, "refresh", refreshed)
    harness.documents[1]["correspondent"] = 7
    harness.documents[2]["correspondent"] = 8
    body = spec(template("{who}", who=core("correspondent"))).model_dump(mode="json")
    body["targets"]["document_ids"] = [1, 2]
    request = await harness.confirmation(body)
    people[1] = Correspondent(id=8, name="Sosh")
    job_id = create_job(request)
    await harness.run()

    assert harness.documents[1]["title"] == "EDF"
    assert harness.documents[2]["title"] != "Sosh"
    assert job_view(job_id).counts["conflict"] == 1


async def excluded_request(harness: Harness) -> CreateJob:  # noqa: F811
    harness.documents[1]["custom_fields"] = [{"field": 1, "value": "Juillet"}]
    harness.documents[2]["custom_fields"] = []
    body = spec(template("{n}", n=custom(1))).model_dump(mode="json")
    body["targets"]["document_ids"] = [1, 2, 9]
    return await harness.confirmation(body)


async def test_documents_in_error_are_excluded_only_when_asked(
    harness: Harness,  # noqa: F811
) -> None:
    request = await excluded_request(harness)
    with pytest.raises(PaperWrenchError):
        create_job(request)

    job_id = create_job(request.model_copy(update={"exclude_errors": True}))
    await harness.run()

    assert harness.documents[1]["title"] == "Juillet"
    with session_scope() as db:
        targets = {
            row.document_id: (row.status, row.error, row.attempts)
            for row in db.scalars(select(JobTarget).where(JobTarget.job_id == job_id))
        }
        job = db.get(Job, job_id)
        assert job is not None
        assert list(db.scalars(retryable_targets(job))) == [2]
        assert job.status == "partial"
    assert targets[1][0] == TargetStatus.SUCCEEDED
    assert targets[2] == (TargetStatus.FAILED, "TEMPLATE_UNRESOLVED", 0)
    assert targets[9] == (TargetStatus.MISSING, "DOCUMENT_UNAVAILABLE", 0)
    assert [r.url.path for r in harness.requests if r.method == "PATCH"] == ["/api/documents/1/"]


async def test_a_preview_with_nothing_but_errors_cannot_be_applied(
    harness: Harness,  # noqa: F811
) -> None:
    body = spec(template("{n}", n=custom(1))).model_dump(mode="json")
    body["targets"]["document_ids"] = [9]
    request = await harness.confirmation(body)
    with pytest.raises(PaperWrenchError):
        create_job(request.model_copy(update={"exclude_errors": True}))
