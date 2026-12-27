# Probable duplicates

The workshop brings together documents that look equivalent and stores the
user's decision. It never deletes, merges or edits a document.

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
the same file. Everything else is a candidate.

## API

| Call | Use |
|---|---|
| `POST /api/v1/duplicates/scans` | Start a search, see [scans](scans-api.md) |
| `GET /api/v1/duplicates/scans/{id}/search` | The criteria of a search |
| `GET /api/v1/duplicates/scans/{id}/groups?state=&page=` | Groups `todo`, `duplicates`, `not_duplicates` or `all` |
| `GET /api/v1/duplicates/scans/{id}/groups/{key}` | Members, values and reasons |
| `PUT /api/v1/duplicates/scans/{id}/groups/{key}/review` | Record a decision and an optional reference document |
| `DELETE` on the same path | Cancel the decision |

A decision is kept across searches. If the compared values or the criteria
change, the group comes back as `changed`, with the previous decision visible.
