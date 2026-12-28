# ADR-0023: a CSV file proposes corrections, it never writes

## Status

Accepted for issue #95.

## Context

Some corrections are easier in a spreadsheet. A CSV file is edited out of our
sight: it can be stale, reordered, truncated, partly rewritten by the spreadsheet
or crafted. It can also carry formulas back to a person's machine.

## Decision

An export stores a manifest: owner, fields, document IDs and full revisions, for
seven days. It stores no value and no file. Each row carries the export ID, the
document ID and a short revision. On import the manifest decides which documents
and fields are allowed and which revision was exported; the file only supplies
cell values.

An import reads each document again and refuses it if its revision changed. One
problem anywhere refuses the whole file, with a list by row and column. A valid
file becomes an ordinary staged preview, and applying it creates an ordinary Job.
The uploaded file is read in memory and dropped.

An empty cell means "no change", because spreadsheets lose the difference between
empty and missing. Clearing takes an explicit marker. Text that a spreadsheet
would run or rewrite is exported behind an apostrophe, which the import removes.
References carry their ID; a name that does not match is refused.

## Consequences

History, conflicts, pause, stop and rollback work without new code. A document
edited in Paperless after the export must be exported again. The limits are 5,000
rows, 10 MiB, 50 fields and 10 exports per account. A manifest reveals which
documents an account exported, so it follows the owner and expires.

## Alternatives considered

- Applying the valid rows only: a half-imported file is hard to review or repeat.
- Trusting the revision in the file: it could be edited to skip the check.
- XLSX: a larger parser and more formats for the same corrections.
