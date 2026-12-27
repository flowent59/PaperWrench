# ADR-0021: whole-scope scans are driven by the browser

## Status

Accepted for issues #92, #93 and #94.

## Context

Uniqueness, duplicates and missing periods can only be judged after reading every
document of a selection. Paperless has no endpoint for this, the user's token
lives in their session, and a library can hold 100,000 documents. A single
request would time out, and partial counts would be read as totals.

## Decision

A scan is a row in SQLite with the next page to read. The open page calls
`advance` repeatedly; each call reads for about five seconds and commits page by
page. Closing the page pauses the scan. Two tabs cannot count a page twice,
because each page is claimed by a conditional update.

Documents are read in the order they were added. A changed total, a repeated ID
or a vanished page fails the scan instead of giving an approximate result. No
result is served before the scan is complete.

SQLite keeps IDs, digests of the compared values and the observed value of a
violation, for seven days. Titles and current values are read again with the
user's rights at display time.

Corrections are ordinary transformation operations opened in the normal preview.
They are only proposed when the rule itself gives the value.

## Consequences

There is no background worker holding a token, and nothing to resume after a
restart. The page has to stay open during a scan. A library that changes during
a scan needs another run. Results are a snapshot, shown with their date.

## Alternatives considered

- A durable Job: Jobs write to documents and hold a token for that purpose.
- Mirroring metadata in SQLite: contradicts ADR-0009 and leaks titles after a
  permission change.
- Filter queries per rule: Paperless cannot express uniqueness, normalization or
  a comparison between two fields.
