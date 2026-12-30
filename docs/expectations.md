# Expected periodic documents

An expectation says that one document should exist per month, quarter or year,
optionally for each expected group (a correspondent, a select option, a text or
an integer). The coverage grid then shows the periods without one.

## Definition

- `applies_when`: the `DatasetQuery` that selects the documents;
- `frequency`, `start` and optional `end`: any day of the first and last periods,
  both included, at most 240 periods;
- `period_field`: what gives the period of a document, see below;
- `day_first`: how a written `05/04/2026` is read (`true`, `false`, or `null` to
  leave it to check). The French interface sends `true`, the English one `null`;
- `grace_days`: days after the end of a period before a document is missing;
- `timezone`: whose calendar day decides that a deadline has passed;
- `group_by` and `expected_groups`: listed by the user, at most 200, so that a
  group without a single document is still reported.

## The period of a document

`period_field` is a core or custom date field, the title, or a custom text, long
text or select field. In a select, the name of the option is read. No change is
needed in Paperless: a text field that already holds « Avril 2026 » works as it is.

| Written | Read as |
|---|---|
| `Avril 2026`, `avr. 2026`, `AOUT-2026`, `April 30, 2026`, `2026 février` | A month |
| `04/2026`, `2026-04`, `202604` (alone), `2026-04-30`, `30.04.2026`, `20260430` | A month |
| `T2 2026`, `Q2-2026`, `2T2026`, `2e trimestre 2026`, `second quarter of 2026` | A quarter |
| `2026`, `Exercice 2026` | A year |

French and English names are both read, whatever the interface language. Capitals,
accents and the text around the period do not matter: `Relevé_avril_2026` is read.
A month also gives its quarter and its year.

Nothing is guessed. The document stays `undetermined` when its text names several
periods (`mars-avril 2026`, `2025-2026`), is wider than the frequency (`2026` when
a document is expected each month), has a two-digit year (`avril 26`), has no year,
or holds an impossible date, or is empty. Values longer than 500 characters are not read.

`POST /api/v1/expectations/period-fields` reads the 25 latest documents and says
which fields give a period, for how many of them, with examples of what was and was
not understood. The form shows it before saving.

## Cell states

| State | Meaning |
|---|---|
| `covered` | At least one document |
| `missing` | The deadline has passed and no visible document was found |
| `upcoming` | The period or its grace period is not over |
| `excused` | The user recorded an exception, with an optional reason |
| `undetermined` | A document without a readable period or group could be the missing one |

Missing never means that the document does not exist: it may be hidden from this
account or carry other metadata. Documents without a readable period, without a group,
outside the dates or in a group that was not expected are counted separately.

## API

`GET`/`POST /api/v1/expectations`, `POST /api/v1/expectations/period-fields`,
`PUT`/`DELETE /api/v1/expectations/{id}`,
`POST /api/v1/expectations/{id}/scans` (see [scans](scans-api.md)),
`GET .../coverage?page=`, `GET .../documents?period=&group=`,
`PUT .../exceptions` and `POST .../exceptions/cancel`.
