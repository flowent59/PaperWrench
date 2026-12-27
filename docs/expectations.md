# Expected periodic documents

An expectation says that one document should exist per month, quarter or year,
optionally for each expected group (a correspondent, a select option, a text or
an integer). The coverage grid then shows the periods without one.

## Definition

- `applies_when`: the `DatasetQuery` that selects the documents;
- `frequency`, `start` and optional `end`: any day of the first and last periods,
  both included, at most 240 periods;
- `period_field`: a core or custom date field;
- `grace_days`: days after the end of a period before a document is missing;
- `timezone`: whose calendar day decides that a deadline has passed;
- `group_by` and `expected_groups`: listed by the user, at most 200, so that a
  group without a single document is still reported.

## Cell states

| State | Meaning |
|---|---|
| `covered` | At least one document |
| `missing` | The deadline has passed and no visible document was found |
| `upcoming` | The period or its grace period is not over |
| `excused` | The user recorded an exception, with an optional reason |
| `undetermined` | A document without a readable date or group could be the missing one |

Missing never means that the document does not exist: it may be hidden from this
account or carry other metadata. Documents without a date, without a group,
outside the dates or in a group that was not expected are counted separately.

## API

`GET`/`POST /api/v1/expectations`, `PUT`/`DELETE /api/v1/expectations/{id}`,
`POST /api/v1/expectations/{id}/scans` (see [scans](scans-api.md)),
`GET .../coverage?page=`, `GET .../documents?period=&group=`,
`PUT .../exceptions` and `POST .../exceptions/cancel`.
