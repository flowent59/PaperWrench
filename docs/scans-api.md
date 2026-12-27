# Whole-scope scans

Schema checks, duplicate search and periodic coverage all need to read every
document of a selection. They share one mechanism, described in
[ADR-0021](decisions/0021-browser-driven-resumable-scans.md). A scan only reads
Paperless.

| Call | Use |
|---|---|
| `POST` on the feature's own `/scans` route | Create a scan. It replaces the previous one of the same target |
| `POST /api/v1/scans/{id}/advance` | Read pages for about five seconds, then return the progress |
| `GET /api/v1/scans/latest?kind=&target_id=` | Last scan of a schema, an expectation, or the duplicate search (`target_id=0`) |
| `DELETE /api/v1/scans/{id}` | Drop a scan and its results |

`status` is `running`, `complete` or `failed`. `running` also means paused: the
next `advance` continues at the first unread page. Results are refused with 409
`SCAN_INCOMPLETE` until the scan is complete, so a partial count is never shown
as a total.

A scan fails, and has to be started again, with:

- `SCAN_CHANGED`: the number of documents or the page contents moved while
  reading, so an exact result is not possible;
- `SCAN_TOO_LARGE`: more than 100,000 documents;
- `SCAN_TOO_MANY_RESULTS`: more than 500,000 stored results.

## What is stored

Document IDs, normalized digests and, for schema violations, the observed value
of the field that fails (at most 500 characters). Titles are not stored: they
are read again from Paperless with the current user's rights when a result is
displayed, so a document that is no longer visible shows no title and no value.
Scans expire after seven days. Duplicate decisions, expectations and their
exceptions do not expire.

Results only cover documents visible to the account that ran the scan.

## Measured cost

Measured on a generated library of 100,000 documents, without network time:

| Scan | Reading and evaluating | Final step |
|---|---|---|
| Schema with a uniqueness rule | 14.9 s | 1.8 s |
| Duplicates, every document in a group | 37.7 s in total | 4.6 s of that total |

Memory peaked at 213 MB in the duplicate run, and both scans used 246 MB of
SQLite. In practice Paperless response time dominates: 100,000 documents are
1,000 page requests. These features have not been measured or run against a live
Paperless instance yet.
