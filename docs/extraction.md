# Extraction

In **Edit > Fill an empty field > Read it in the document**, click the value in an
example: PaperWrench writes the pattern below for you. **Reading templates**, linked at
the bottom of the page, keeps patterns and lets you write them.

Extraction reads one value, such as a reference, a
date, an amount or a period, from the title or the OCR text that Paperless
already holds, and prepares the filling of a field. It performs no OCR and
never opens the PDF.

## The operation

Extraction is one more transformation operation. It uses the existing
[preview](preview-api.md), [Job](job-api.md) and [rollback](rollback-api.md)
without a separate write path.

```json
{
  "operation": "extract",
  "field": {"source": "custom_field", "field_id": 7},
  "source": "content",
  "pattern": {
    "pattern": "Total TTC\\s*:\\s*([\\d ]+,\\d{2})",
    "group": 1,
    "ignore_case": false,
    "accept_identical": false,
    "conversion": {
      "kind": "monetary", "currency": "EUR", "decimal": "comma", "thousands": "space"
    }
  },
  "overwrite": false
}
```

- `source` is `title` or `content` (the OCR text).
- `conversion.kind` is `text`, `integer`, `monetary` or `date`. Currency,
  separators, date order and month names are declared. They are never guessed.
  The `my` and `ym` date orders read a period and store the first day of its
  month.
- `overwrite` is off by default, so only empty fields are filled.
- Float custom fields stay read-only in PaperWrench and cannot be a target.

A document without exactly one usable value is left unchanged, and the preview
says why:

| Issue code | Meaning |
| --- | --- |
| `EXTRACTION_ALREADY_FILLED` | The field has a value and `overwrite` is off |
| `EXTRACTION_NO_TEXT` | The title or OCR text is empty |
| `EXTRACTION_NO_MATCH` | The pattern was not found |
| `EXTRACTION_AMBIGUOUS` | Several matches, or different values with `accept_identical` |
| `EXTRACTION_TEXT_TOO_LONG` | The text exceeds the limit below |
| `EXTRACTION_CAPTURE_EMPTY`, `EXTRACTION_CAPTURE_TOO_LONG` | The captured text is empty or too long |
| `EXTRACTION_CONVERSION_FAILED` | The captured text does not follow the declared format |
| `EXTRACTION_INVALID_VALUE` | Paperless would refuse the value |

These documents do not block the rest of the selection.

## Engine and limits

Patterns use RE2, which matches in time linear to the text. A pattern cannot
cause catastrophic backtracking, but look-around and backreferences are not
available ([ADR-0020](decisions/0020-re2-deterministic-extraction.md)).

| Limit | Value |
| --- | --- |
| Pattern | 500 characters |
| Text read | 1,000,000 characters; a longer text is refused, not cut |
| Matches listed | 20 |
| Captured text | 1,000 characters |
| Value for a short-text custom field | 128 characters |
| Documents read by a test | 10 |

## Templates and tests

| Request (under `/api/v1/extraction`) | Effect |
| --- | --- |
| `GET /templates` | List the current user's templates |
| `POST /templates` | Create revision 1 |
| `PUT /templates/{id}` | Save a new revision; requires `expected_revision` |
| `DELETE /templates/{id}` | Remove the template; Job history remains |
| `POST /test` | Read the first documents of a selection and write nothing |

Templates belong to one user. An operation started from a template carries its
`origin` (ID, revision and name), which the preview and the Job keep. Editing
or deleting the template makes an open preview stale: confirmation is refused
with `409` and a new preview is needed.

## Document text and privacy

The OCR text is read from Paperless when needed. It is not stored, not logged,
and not part of the document revision. A test returns only the matches with 40
characters on each side, with caching disabled. As for any other operation, the
preview and the Job keep the extracted value itself.

The worker reads the text again just before writing. If the text changed and now
gives another value, the document is reported as a conflict and nothing is
written. Paperless permissions apply to every read and write.

## Not available in rules and schedules

[Saved rules](automation-rules.md) refuse extraction, so it cannot be scheduled:
every extracted value is reviewed in a preview first.
