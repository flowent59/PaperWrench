# Probable duplicates

The workshop brings together documents that look equivalent and stores the
user's decision. Once a group is confirmed, one copy can be kept and the others
moved to the Paperless trash. Nothing is ever removed without that confirmation,
on a schedule, or for good.

## Criteria

A search has a `DatasetQuery` and one to five combinations of `correspondent`,
`reference`, `date`, `amount` and `title`. Two documents are candidates when
they share **every** value of one combination. Each combination needs a
reference, a title, or both an amount and a date. A missing or unreadable value
never matches anything.

Before comparison:

- titles lose case, accents, punctuation, file extensions and copy marks such as
  `(2)`;
- references lose case, accents and separators, so `FA-2026/001` equals
  `fa 2026 001`;
- amounts compare as decimals with their currency;
- dates compare by day.

Groups are transitive: if A matches B and B matches C, the three are shown
together, with the reason for each link. A group above 50 documents is reported
as too broad instead of being compared.

Only files that Paperless itself lists in `duplicate_documents` are described as
the same file, and the screen says which copies are concerned. Paperless compares
file fingerprints: two scans of one sheet are different files. It shows the same
information in the "Duplicates" tab of a document. Everything else is a candidate
that PaperWrench found from the values.

## Keeping one copy

The copy with the most information filled in is suggested: correspondent, type,
storage path, archive number, tags, custom fields and notes, without inbox tags.
When all are equal, the highest ID wins. The choice can be changed, and in a group
of three or more a copy can be left alone.

What only the other copies have is listed. It can be written on the copy kept
first: an empty value is filled, tags and notes are added, a value already there is
never replaced. An archive number is unique in Paperless, trash included, so it is
never copied. Links between documents, URLs and decimal numbers are not copied
either. Copied notes carry the name of the person and the date of the day, and can
only be removed in Paperless.

Just before writing, every document is read again. If one changed since it was
shown, nothing is sent. The copy kept is read again before each removal, and the
first problem leaves the remaining copies alone.

Removals are in the history with "Put back", which also works for a removal whose
answer was lost. Paperless empties its trash after 30 days by default
(`PAPERLESS_EMPTY_TRASH_DELAY`). It removes and restores the versions of a document
with it. Its trash screen does not list documents that belong to someone else.
See [ADR-0036](decisions/0036-duplicates-go-to-the-trash.md).

## API

| Call | Use |
|---|---|
| `POST /api/v1/duplicates/scans` | Start a search, see [scans](scans-api.md) |
| `GET /api/v1/duplicates/scans/{id}/search` | The criteria of a search |
| `GET /api/v1/duplicates/scans/{id}/groups?state=&page=` | Groups `todo`, `duplicates`, `not_duplicates` or `all` |
| `GET /api/v1/duplicates/scans/{id}/groups/{key}` | Members, values and reasons |
| `PUT /api/v1/duplicates/scans/{id}/groups/{key}/review` | Record a decision and an optional reference document |
| `DELETE` on the same path | Cancel the decision |
| `GET /api/v1/duplicates/scans/{id}/groups/{key}/trash?keep=` | The copy suggested or chosen, and what the others have alone |
| `POST` on the same path | Move named copies to the trash, returns the finished Job |
| `POST /api/v1/jobs/{id}/restore` | Put back what a Job moved to the trash, all or `document_ids` |

The `POST` body is `{keep, trash, copy_missing}`, each document with the `revision`
received from the `GET`. It answers 409 `DUPLICATE_CHANGED` or
`DUPLICATE_KEEP_GONE` when nothing was sent.

A decision is kept across searches. If the compared values or the criteria
change, the group comes back as `changed`, with the previous decision visible.
