# CSV corrections

**Edit > With a spreadsheet** exports field values, lets you correct them in a
spreadsheet and imports the file into the normal preview. Nothing is written to Paperless
before you review and apply it. Design: [ADR-0023](decisions/0023-csv-corrections.md).

## Steps

1. Choose the documents and the fields, then export. The semicolon suits a French
   Excel, the comma most other tools.
2. Correct the cells and save as **CSV UTF-8**.
3. Import the file within seven days. Every row is compared with Paperless.
4. If a problem is found, nothing is staged. Fix the listed rows and import again.
5. Review the before and after values, then apply. The corrections become a Job,
   with its history, pause, stop and rollback.

## File format

| Column | Meaning |
| --- | --- |
| `paperwrench_export` | Identifies the export. Do not change it. |
| `document_id` | Paperless document ID. Do not change it. |
| `revision` | Version of the document at export time. Do not change it. |
| `core:title \| title`, `custom_field:3 \| Amount`... | One column per field. Only the part before the bar is read. |

Rows and field columns can be deleted or reordered. A column you add yourself is
ignored and reported, unless its name starts with `core:` or `custom_field:`.
Fields that can be exported are the title, created date, correspondent, document
type, storage path, tags and archive serial number, and custom fields of type
text, long text, monetary, select, date, boolean and integer.

| Cell | Effect |
| --- | --- |
| empty, or unchanged | No change |
| `<null>` | Clears a correspondent, type, path or archive number; keeps a custom field attached without a value |
| `<absent>` | Removes a custom field from the document |
| `<empty>` | Empty text in a custom field, or no tags |
| `<too_long>` | Written by the export for a text over 32,000 characters; left alone, it changes nothing |
| `'text` | The text after the apostrophe, as it is |

- **Text.** The export adds an apostrophe to text that a spreadsheet would run as a
  formula or turn into a number or a date, such as `=A1`, `0012` or `March 2024`.
- **Amounts** are written as in Paperless: `EUR1234.56`.
- **Dates** are `2026-12-31`. `31/12/2026` or `12/31/2026` are accepted only after
  you choose that format.
- **Booleans** accept true/false, yes/no, vrai/faux and oui/non.
- **References, tags and choices** are written `Name [#12]`. A name alone works when
  it is unique. A name and an ID that disagree are refused. Tags are separated by `;`.

## Limits

5,000 documents, 50 fields and 10 MiB per file; 10 exports kept per account, for
seven days. At most 200 problems are listed. The server keeps document IDs and
revisions, never the file or its values. An applied Job keeps the values it wrote,
as any other Job.

A document changed in Paperless after the export is refused, whatever changed.
Another application can still write between the last check and the write: see
[ADR-0012](decisions/0012-inspector-coordinated-writes-and-external-race.md).

## API

All routes start with `/api/v1/corrections`, act on the signed-in account only, and
answer with `Cache-Control: no-store`.

| Endpoint | Contents |
| --- | --- |
| `GET /exports` | Exports that can still be imported |
| `POST /exports` | `{targets, columns, delimiter}`; returns the CSV file |
| `DELETE /exports/{id}` | Forgets an export; its file can no longer be imported |
| `POST /imports?date_format=iso` | The body is the CSV file (`iso`, `dmy` or `mdy`) |
| `POST /apply` | Same body as a rollback confirmation; returns 201 with the Job |

An import answers 200 with `{rows, changed, unchanged, ignored_columns, issues,
issue_count, preview}`. Each issue has a `code`, and a `row`, `document_id` and
`column` when they are known. `preview` is null when there is a problem or nothing
to change. Its documents are read with `GET /previews/{id}/documents`.
