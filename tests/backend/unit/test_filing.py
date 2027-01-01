"""Filing documents: what is asked, believed, kept between two visits, and written."""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any

import httpx
import pytest
import respx
from sqlalchemy import func
from sqlalchemy import select

from paperwrench.config import Settings
from paperwrench.db.base import utcnow
from paperwrench.db.models import Filing
from paperwrench.db.models import FilingDocument
from paperwrench.db.models import JobStatus
from paperwrench.db.session import session_scope
from paperwrench.errors import PaperWrenchError
from paperwrench.filing import missing
from paperwrench.filing import reading
from paperwrench.filing import service
from paperwrench.filing.model import AcceptedName
from paperwrench.filing.model import Choice
from paperwrench.filing.model import FilingRequest
from paperwrench.filing.model import FilingStatus
from paperwrench.filing.model import FilingView
from paperwrench.filing.model import Proposal
from paperwrench.filing.model import ReadNext
from paperwrench.filing.service import FilingService
from paperwrench.jobs import store
from paperwrench.organization.model import CreateRequest
from paperwrench.organization.model import Creation
from paperwrench.organization.model import CreationResult
from paperwrench.organization.model import CreationStatus
from paperwrench.organization.model import ItemKind
from paperwrench.organization.model import Reading
from paperwrench.paperless.models import CustomField
from paperwrench.paperless.models import DocumentType
from paperwrench.paperless.models import Tag
from paperwrench.suggestions.model import ApplySuggestions
from paperwrench.suggestions.service import SuggestionService
from tests.backend.unit.test_ai_suggestions import CHAT
from tests.backend.unit.test_ai_suggestions import CONTENT
from tests.backend.unit.test_ai_suggestions import DEFINITIONS
from tests.backend.unit.test_ai_suggestions import OWNER
from tests.backend.unit.test_ai_suggestions import ai_settings
from tests.backend.unit.test_ai_suggestions import item
from tests.backend.unit.test_ai_suggestions import reply
from tests.backend.unit.test_jobs import Harness
from tests.backend.unit.test_jobs import harness  # noqa: F401 - shared fixture
from tests.backend.unit.test_previews import doc

AGREED = ReadNext(host="ai.example.test", model="tiny")
NO_TYPE = item(None, None)
INVOICE = item("Facture", "Facture de mars 2024")


@pytest.fixture
def base(harness: Harness, monkeypatch: pytest.MonkeyPatch) -> Harness:  # noqa: F811
    """A library with two types, three tags (one of them the inbox) and four documents."""
    async def types() -> list[DocumentType]:
        return [DocumentType(id=1, name="Facture"), DocumentType(id=2, name="Contrat")]

    async def tags() -> list[Tag]:
        return [Tag(id=1, name="Banque"), Tag(id=2, name="Maison"),
                Tag(id=3, name="À traiter", is_inbox_tag=True)]

    monkeypatch.setattr(harness.registry, "all_document_types", types)
    monkeypatch.setattr(harness.registry, "all_tags", tags)
    harness.documents.clear()
    harness.documents.update({
        1: doc(1, content=CONTENT, document_type=None, tags=[3], custom_fields=[]),
        2: doc(2, content=CONTENT, document_type=2, tags=[], custom_fields=[]),
        3: doc(3, content=CONTENT, document_type=None, tags=[], custom_fields=[],
               user_can_change=False),
        4: doc(4, content="  ", document_type=None, tags=[], custom_fields=[]),
    })
    return harness


@pytest.fixture
def ai(settings: Settings) -> FilingService:
    return FilingService(SuggestionService(ai_settings(settings)))


async def begin(base: Harness, owner: int = OWNER, **changes: Any) -> FilingView:
    request = FilingRequest.model_validate({
        "targets": {"source": "ids", "document_ids": sorted(base.documents)}, "tags": False,
        **changes,
    })
    return (await service.start(request, owner, base.client, base.registry)).filing


async def read(ai: FilingService, base: Harness, owner: int = OWNER) -> FilingView:
    await ai.read_next(AGREED, owner, base.client, base.registry)
    found = service.view(owner)
    assert found is not None
    return found


def waiting(owner: int = OWNER) -> list[int]:
    with session_scope() as session:
        return list(session.scalars(select(FilingDocument.document_id).where(
            FilingDocument.owner_id == owner, FilingDocument.status == FilingStatus.WAITING
        ).order_by(FilingDocument.position)))


async def staged(base: Harness) -> Any:
    return await service.preview(OWNER, "tiny", base.client, base.registry, base.previews)


def confirmed(preview: Any) -> ApplySuggestions:
    return ApplySuggestions(
        preview_id=preview.id, preview_token=preview.preview_token,
        target_fingerprint=preview.target_fingerprint,
        result_fingerprint=preview.result_fingerprint, version=1, acknowledge=True,
        acknowledge_external_race=True,
    )


# ------------------------------------------------------------- what is believed


def believed(asked: reading.Asked, **answer: Any) -> Any:
    return reading.read(json.dumps(answer), asked, CONTENT)


def test_only_existing_names_tied_to_the_text_are_proposed() -> None:
    asked = reading.Asked(
        types={1: "Facture", 2: "Contrat"}, tags={1: "Banque", 2: "Maison"},
        fields=[DEFINITIONS[1]],
    )
    found = believed(
        asked, type=item("facture", "Facture  de MARS 2024"), tag=item("Banque", "Total TTC"),
        field_1=item("mars 2024", "Facture de mars 2024"),
    )
    assert found.document_type.id == 1
    assert [(tag.id, tag.evidence) for tag in found.tags] == [(1, "Total TTC")]
    assert [(entry.field_id, entry.value) for entry in found.fields] == [(1, "mars 2024")]
    for tag in (item("Maison", "jamais écrit"), item("Impôts", "Total TTC"),
                item(reading.NONE, "Total TTC"), item("Banque", None), "Banque"):
        guessed = believed(asked, type=item("Reçu", "Total TTC"), tag=tag,
                           field_1=item("avril 2024", "Facture de mars 2024"))
        assert guessed.empty
    assert reading.read("not json", asked, CONTENT) is None


def test_the_quoted_words_win_over_the_answer() -> None:
    asked = reading.Asked(types={1: "Facture", 2: "Contrat", 3: "Mars"})
    assert believed(asked, type=item("Contrat", "Facture de")).document_type.id == 1
    # Two names in the passage say nothing more than the answer does.
    assert believed(asked, type=item("Contrat", "Facture de mars")).document_type.id == 2


def test_a_name_is_compared_with_the_free_answer() -> None:
    asked = reading.Asked(types={1: "Facture", 2: "Bulletin de salaire", 3: "Relevé de notes"},
                          tags={1: "Banque", 2: "Maison"}, fields=[DEFINITIONS[1]])

    def after(type_: str, tag: str, kind: str | None, subject: str | None) -> Any:
        first = believed(asked, type=item(type_, "Total TTC"), tag=item(tag, "Total TTC"),
                         field_1=item("mars 2024", "mars 2024"))
        label = Reading(document_id=1, kind=kind, subject=subject)
        found = reading.checked(first, asked, label, CONTENT)
        assert found.fields == first.fields
        return found.document_type and found.document_type.id, [tag.id for tag in found.tags]

    # Written in the document, whatever the free answer.
    assert after("Facture", "Banque", "Devis", None) == (1, [])
    # Neither written nor said: a wrong name is worse than none.
    assert after("Bulletin de salaire", "Maison", "Devis", "Impôts") == (None, [])
    assert after("Relevé de notes", reading.NONE, "Relevé", None) == (3, [])
    # Said freely, and known: that one.
    assert after("Facture", "Banque", "Bulletins de salaire", "maison") == (2, [2])
    first = believed(asked, type=item("Relevé de notes", "Total TTC"))
    assert reading.checked(first, asked, None, CONTENT).empty


def test_two_names_that_read_the_same_are_never_chosen() -> None:
    asked = reading.Asked(types={1: "Facture", 2: "FACTURE"})
    assert believed(asked, type=INVOICE).empty


# ------------------------------------------------------------------- the round


async def test_a_round_keeps_only_what_can_be_filled(base: Harness) -> None:
    found = await begin(base)
    assert waiting() == [1, 4]
    assert (found.waiting, found.types, found.replace) == (2, True, False)
    await begin(base, replace=True)
    assert waiting() == [1, 2, 4]
    # Tags can be added to any document.
    await begin(base, types=False, tags=True, targets={"source": "dataset", "query": {}})
    assert waiting() == [1, 2, 4]
    for unusable in (3, 99):
        with pytest.raises(PaperWrenchError):
            await begin(base, field_ids=[unusable])


@respx.mock
async def test_reading_resumes_where_it_stopped(base: Harness, ai: FilingService) -> None:
    sent = respx.post(CHAT).respond(200, json=reply(type=INVOICE))
    base.documents[5] = doc(5, content=CONTENT, document_type=None, custom_fields=[], tags=[])
    await begin(base)
    samples = await ai.sample(OWNER, base.client)
    assert "[masked]" in samples[0].text and not sent.called

    first = await read(ai, base)
    assert (first.waiting, first.proposed, first.kept) == (2, 1, 1)
    asked = json.loads(json.loads(sent.calls[0].request.content)["messages"][1]["content"])
    assert asked["types"] == ["Facture", "Contrat"] and "tags" not in asked
    free = json.loads(json.loads(sent.calls[1].request.content)["messages"][1]["content"])
    assert list(free) == ["document"] and free["document"] == asked["document"]
    assert "jean@example.org" not in asked["document"]

    # Without text, nothing is sent: the document can be tried again later.
    second = await read(ai, base)
    assert (second.failed, sent.call_count) == (1, 2)
    third = await read(ai, base)
    assert (third.waiting, third.proposed, sent.call_count) == (0, 2, 4)
    await read(ai, base)
    assert sent.call_count == 4
    # Two questions about one document count once.
    assert ai._ai.status().remaining_today == 98
    service.read_again(OWNER)
    assert waiting() == [4]


@respx.mock
async def test_each_outcome_has_its_own_list(base: Harness, ai: FilingService) -> None:
    answers = respx.post(CHAT)
    await begin(base, targets={"source": "ids", "document_ids": [1]})
    answers.respond(200, json=reply(type=NO_TYPE))
    assert (await read(ai, base)).unsure == 1
    unsure = await service.page(OWNER, FilingStatus.UNSURE, 1, base.client)
    assert unsure.items[0].choice == Choice() and unsure.items[0].current is not None

    await begin(base, targets={"source": "ids", "document_ids": [1]})
    answers.respond(200, json={"choices": [{"message": {"content": "?"}}]})
    assert (await read(ai, base)).failed == 1
    failed = await service.page(OWNER, FilingStatus.FAILED, 1, base.client)
    assert failed.items[0].error_code == "AI_INVALID_ANSWER"

    # A provider that cannot answer concerns every document: this one stays to be read.
    await begin(base, targets={"source": "ids", "document_ids": [1]})
    answers.respond(500)
    with pytest.raises(PaperWrenchError):
        await read(ai, base)
    assert waiting() == [1]


@respx.mock
async def test_an_answer_to_a_replaced_round_is_dropped(base: Harness) -> None:
    await begin(base)
    with session_scope() as session:
        row = session.get(Filing, OWNER)
        assert row is not None
        old = row.round_id
    await begin(base)
    assert not service.record(OWNER, old, 1, Proposal())
    assert waiting() == [1, 4]


async def test_a_round_belongs_to_one_person_and_is_forgotten(base: Harness) -> None:
    await begin(base)
    other = OWNER + 1
    assert service.view(other) is None
    for refused in (
        service.page(other, FilingStatus.PROPOSED, 1, base.client),
        service.choose(other, 1, Choice(), base.registry),
        service.preview(other, "tiny", base.client, base.registry, base.previews),
    ):
        with pytest.raises(PaperWrenchError) as caught:
            await refused
        assert caught.value.status_code == 404
    service.discard(other)
    assert waiting() == [1, 4]
    with session_scope() as session:
        row = session.get(Filing, OWNER)
        assert row is not None
        row.updated_at = utcnow() - timedelta(days=service.KEPT_DAYS + 1)
    assert service.view(OWNER) is None
    with session_scope() as session:
        assert session.scalar(select(func.count()).select_from(FilingDocument)) == 0


# ------------------------------------------------------------ review and apply


@respx.mock
async def test_choices_are_checked_then_written_once_confirmed(
    base: Harness, ai: FilingService
) -> None:
    respx.post(CHAT).respond(200, json=reply(
        type=INVOICE, tag=item("Banque", "Total TTC"),
        field_1=item("mars 2024", "Facture de mars 2024"),
    ))
    await begin(base, tags=True, field_ids=[1],
                targets={"source": "ids", "document_ids": [1, 2]})
    await read(ai, base)
    both = await read(ai, base)
    assert (both.proposed, both.kept) == (2, 2)
    for wrong in (
        {"document_type": 9}, {"tag_ids": [9]}, {"values": [{"field_id": 9, "value": "x"}]},
        {"values": [{"field_id": 1, "value": 12}]},
    ):
        with pytest.raises(PaperWrenchError):
            await service.choose(OWNER, 1, Choice.model_validate(wrong), base.registry)
    await service.choose(OWNER, 2, Choice(kept=False, document_type=1), base.registry)
    await service.choose(OWNER, 1, Choice.model_validate({
        "document_type": 2, "tag_ids": [2], "values": [{"field_id": 1, "value": "avril 2024"}],
    }), base.registry)
    filing = service.view(OWNER)
    assert filing is not None and filing.kept == 1

    preview = await staged(base)
    assert (preview.changed, preview.ai_model) == (1, "tiny")
    assert all(request.method == "GET" for request in base.requests)
    job_id = service.create_filing_job(confirmed(preview), OWNER)
    base.worker.bind(job_id, OWNER, base.client, base.registry)
    await base.run()
    assert store.job_view(job_id).status == JobStatus.COMPLETED
    done = base.documents[1]
    assert (done["document_type"], sorted(done["tags"])) == (2, [2, 3])
    assert done["custom_fields"] == [{"field": 1, "value": "avril 2024"}]
    assert base.documents[2]["document_type"] == 2 and base.documents[2]["tags"] == []
    left = service.view(OWNER)
    assert left is not None and (left.proposed, left.kept) == (1, 0)


@respx.mock
async def test_what_is_filled_meanwhile_is_not_replaced(base: Harness, ai: FilingService) -> None:
    respx.post(CHAT).respond(200, json=reply(type=INVOICE))
    one = {"source": "ids", "document_ids": [1]}
    await begin(base, targets=one)
    await read(ai, base)
    base.documents[1]["document_type"] = 2
    assert (await staged(base)).changed == 0
    await begin(base, targets=one, replace=True)
    await read(ai, base)
    preview = await staged(base)
    assert preview.changed == 1


# ----------------------------------------------------------- names that are missing

QUOTE = {"kind": "Devis", "subject": "Travaux",
         "details": [{"name": "Total TTC", "value": "1 234,50 €"}]}


def unknown(request: httpx.Request) -> httpx.Response:
    """No existing name suits; a question about new fields finds the amount."""
    asked = json.loads(json.loads(request.content)["messages"][1]["content"])
    if "types" in asked or "tags" in asked:
        return httpx.Response(200, json=reply(type=NO_TYPE, tag=NO_TYPE))
    if "fields" in asked:
        return httpx.Response(200, json=reply(field_9=item("1 234,50 €", "Total TTC : 1 234,50 €")))
    return httpx.Response(200, json=reply(**QUOTE))


@pytest.fixture
def creating(base: Harness, monkeypatch: pytest.MonkeyPatch) -> Harness:
    """Three documents that fit no name, in a library where names can be created."""
    types = [DocumentType(id=1, name="Facture")]
    tags = [Tag(id=1, name="Banque")]
    fields = list(DEFINITIONS.values())

    async def all_types() -> list[DocumentType]:
        return types

    async def all_tags() -> list[Tag]:
        return tags

    async def all_fields() -> list[CustomField]:
        return fields

    async def create(request: CreateRequest, *_: Any) -> CreationResult:
        done = []
        for new in request.items:
            if new.kind == "document_type":
                types.append(DocumentType(id=8, name=new.name))
            elif new.kind == "custom_field":
                fields.append(DEFINITIONS[2].model_copy(update={
                    "id": 9, "name": new.name, "data_type": new.data_type}))
            else:
                tags.append(Tag(id=4, name=new.name))
            done.append(Creation(
                kind=new.kind, name=new.name, status=CreationStatus.CREATED
            ))
        return CreationResult(items=done)

    monkeypatch.setattr(base.registry, "all_document_types", all_types)
    monkeypatch.setattr(base.registry, "all_tags", all_tags)
    monkeypatch.setattr(base.registry, "all_custom_fields", all_fields)
    monkeypatch.setattr(missing, "create", create)
    base.documents.clear()
    base.documents.update({
        number: doc(number, content=CONTENT, document_type=None, tags=[], custom_fields=[])
        for number in (1, 2, 3)
    })
    return base


@respx.mock
async def test_missing_names_are_created_then_proposed(
    creating: Harness, ai: FilingService
) -> None:
    sent = respx.post(CHAT).mock(side_effect=unknown)
    base = creating
    await begin(base, tags=True)
    for _ in range(3):
        found = await read(ai, base)
    assert (found.unsure, found.kept) == (3, 0)
    # One question about names, then one apart: the document counts once.
    assert sent.call_count == 6 and ai._ai.status().remaining_today == 97
    # Filed by hand since: it no longer calls for a type.
    await service.choose(OWNER, 3, Choice(document_type=1), base.registry)

    names = await missing.missing(OWNER, base.client, base.registry)
    assert [(x.kind, x.name, x.existing_id, x.documents, x.data_type) for x in names] == [
        ("document_type", "Devis", None, 2, None), ("tag", "Travaux", None, 3, None),
        ("custom_field", "Total TTC", None, 3, "monetary"),
    ]
    assert [x.document_id for x in names[0].examples] == [1, 2]
    assert await missing.missing(OWNER + 1, base.client, base.registry) == []

    with pytest.raises(PaperWrenchError):
        await missing.accept([AcceptedName(kind=ItemKind.TYPE, proposed="Poème", name="X")],
                             OWNER, base.client, base.registry)
    await missing.accept([
        AcceptedName(kind=ItemKind.TYPE, proposed="Devis", name="Estimation"),
        AcceptedName(kind=ItemKind.TAG, proposed="Travaux", name="Travaux"),
    ], OWNER, base.client, base.registry)
    page = await service.page(OWNER, FilingStatus.PROPOSED, 1, base.client)
    assert [(x.document_id, x.choice.document_type, x.choice.tag_ids) for x in page.items] == [
        (1, 8, [4]), (2, 8, [4]), (3, 1, [4])]
    assert sent.call_count == 6

    # A new field is read in these documents only. What was chosen stays.
    await missing.accept([AcceptedName(
        kind=ItemKind.FIELD, proposed="Total TTC", name="Montant", data_type="monetary",
    )], OWNER, base.client, base.registry)
    current = service.view(OWNER)
    assert current and (current.waiting, current.kept, current.field_ids) == (3, 0, [9])
    assert (await read(ai, base)).kept == 1
    assert sent.call_count == 7
    first = (await service.page(OWNER, FilingStatus.PROPOSED, 1, base.client)).items[0]
    assert (first.choice.document_type, first.choice.tag_ids) == (8, [4])
    assert [(x.field_id, x.value) for x in first.choice.values] == [(9, "EUR1234.50")]
    assert await missing.missing(OWNER, base.client, base.registry) == []


@respx.mock
async def test_a_document_that_fits_calls_for_no_name(
    creating: Harness, ai: FilingService
) -> None:
    sent = respx.post(CHAT).respond(200, json=reply(type=INVOICE))
    await begin(creating, targets={"source": "ids", "document_ids": [1]})
    assert (await read(ai, creating)).proposed == 1
    assert sent.call_count == 2
    assert await missing.missing(OWNER, creating.client, creating.registry) == []
