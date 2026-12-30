# Collections API

`/api/v1/collections` supports GET list and POST create; `/{id}` supports GET, PUT and
DELETE. Names are unique per user.

| `kind` | Content |
| --- | --- |
| `static` | Document IDs, given as `document_ids`, or read once from `filters` |
| `dynamic` | `filters`, evaluated by Paperless each time |

Create accepts `{name, description?, kind, document_ids?, filters?}`, with either
`document_ids` or `filters`. A static collection made from `filters` keeps the
documents that match at that moment, 5,000 at most; the filters are not stored.

`member_count` is `null` when a dynamic collection can no longer run, for example
because its custom field was deleted. The other collections are still listed.

`POST /{id}/documents` and `DELETE /{id}/documents` accept `{document_ids: number[]}`,
500 positive IDs at most, on static collections. Add is idempotent for existing
members; removal is idempotent for absent members.

`GET /{id}/documents?page=1&page_size=25` returns `{items, page, page_size,
total, page_count}` with a maximum page size of 100. Each item contains
`document_id`, `available`, and `document` in the normal list
shape when readable. A deleted or inaccessible ID remains a member with
`available=false` and `document=null`; its metadata is never returned. New
inaccessible IDs are rejected before any membership is saved, with the same
generic error as missing IDs. SQLite holds no title, OCR, or other document mirror.

No collection endpoint changes a Paperless document. Membership can be removed even
when the document is no longer accessible.

`/api/v1/filter-library` no longer exists. The migration turns each filter set into a
dynamic collection; a name already taken gets a number, such as "Invoices (2)".
