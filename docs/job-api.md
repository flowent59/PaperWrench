# Job and History API (M8)

All paths start with `/api/v1`. Responses use `Cache-Control: no-store` and the
normal error envelope. Rollback endpoints are documented in [rollback-api.md](rollback-api.md).
Pause, stop and recorded edits: [ADR-0022](decisions/0022-job-control-and-recorded-edits.md).

## Explicit Apply

`POST /jobs` returns 201 with a Job summary. Body: M7 confirmation fields
(`preview_token`, `transformation`, `target_fingerprint`, `result_fingerprint`,
`version: 1`, `acknowledge: true`) plus `preview_id` and
`acknowledge_external_race: true` when any custom field is targeted.

The unexpired unused token is claimed and exact staged targets/field operations
are inserted in one SQLite transaction. Failure before commit leaves the token
usable and no partial Job. Duplicate confirmation returns 409 `PREVIEW_STALE`.
No filter is reevaluated. No HTTP request occurs inside the transaction.
Execution begins after commit and does not depend on a browser connection.
A lost Apply response may mean the Job exists: inspect History before creating
another preview. Replaying the same token cannot create another Job.

`POST /previews/{id}/confirm` retains M7's review-only semantics; it cannot later
execute. Apply uses the shared claim primitive, never review followed by a
separate Job insert. Pre-M8 previews without document/catalogue revisions need
a new preview. Expiring/discarding staging cannot delete a durable Job.

## Read endpoints

| Endpoint | Contents |
| --- | --- |
| `GET /jobs?page=1&page_size=25&scope=all` | Jobs, newest first; `bulk` leaves out Inspector edits, `edits` lists only them |
| `GET /jobs/{id}` | Durable summary, specification and original selection |
| `GET /jobs/{id}/targets?page=1&page_size=25&status=ambiguous` | Stable positions; optional status filter |
| `GET /jobs/{id}/operations?page=1&page_size=25&document_id=123` | Field audit, optionally one document |

Page envelopes are `{items, page, page_size, total, page_count}`. Allowed sizes
are 25, 50, 100 and 250; there is no fetch-all mode. Explicit IDs appear in target
pages, not in a duplicated giant Job JSON array. `dataset_query` retains the
original DatasetQuery for explanation only. Job summary `operations` is the
transformation specification (at most 100 fields), not the field audit.

`counts` groups persisted targets: pending, reading, writing, succeeded,
unchanged, conflict, permission, missing, failed, ambiguous, cancelled. `processed` excludes
pending/reading/writing/cancelled. Targets/operations include attempts, timestamps,
sanitized error code and known HTTP status; raw upstream errors are not retained.

Operation `before` is the fresh validated decision value (null if execution never
reached that point), `intended` is the reviewed M6 result, and `written` is a
post-PATCH GET value consistent with the acknowledged response. Preview evidence
remains on the target. Unchanged/conflicted/ambiguous operations never acquire a
manufactured written value. `rollback_candidate` is informational and cannot
authorize restoration. M9 requires a fresh rollback preview and confirmation.

## Pause and stop

| Endpoint | Accepted from | Result |
| --- | --- | --- |
| `POST /jobs/{id}/pause` | pending, running | `pausing`, then `paused` |
| `POST /jobs/{id}/resume` | paused, pausing, interrupted | `pending`, then `running` |
| `POST /jobs/{id}/stop` | any unfinished state | `stopping`, then `cancelled` |

No new document is sent once pause or stop is accepted. Requests already sent
finish and keep their evidence. Stop marks unsent targets `cancelled`, cannot be
undone and restores nothing: use a rollback. Repeating a satisfied request changes
nothing; an impossible one returns 409 `JOB_NOT_CONTROLLABLE`. `pausable`,
`stoppable` and `resumable` tell which actions apply. `schedule_id` names the
schedule that started the Job; stopping the Job leaves that schedule enabled.

`GET /jobs` accepts `scope` (`all`, `bulk`, `edits`) and `state` (`all`, `active`,
`finished`). Paused and interrupted Jobs are `active`: they wait for a decision.

## Interruption by an outage

When Paperless cannot be reached, answers 429/502/503/504, refuses the token, or
the session that started the Job is closed, the Job becomes `interrupted` instead
of failing every remaining document. `interrupted_by` gives the cause
(`PAPERLESS_UNREACHABLE`, `PAPERLESS_UNAUTHORIZED`, `AUTH_REQUIRED`), or null after
a restart. Unsent targets stay `pending`; a sent one keeps its evidence and is
never repeated. The owner resumes explicitly. See
[ADR-0025](decisions/0025-outages-interrupt-jobs.md).

## Retry failed documents

| Endpoint | Result |
| --- | --- |
| `POST /jobs/{id}/retry-preview` | 201, a preview of the failed and conflicting documents, read again |
| `POST /jobs/{id}/retry` | 201, a new Job; same body as a rollback confirmation |

`retryable` counts the documents concerned on a finished `transform` Job. Uncertain,
denied and missing documents are left out. Each document keeps the operations it
had, including CSV and AI values. Documents still in error do not block the others:
they enter the new Job closed, with their reason. A document taken by a retry is
retried from that retry, never again from the original. `retry_of_job_id` and
`retry_job_id` link both Jobs.

## Inspector edits

`PATCH /documents/{id}` records a Job of type `edit` before it writes, and returns
its `job_id`. An edit cannot be paused, stopped or resumed. If its outcome is
unknown the answer is 502 `EDIT_UNCERTAIN` with `params.job_id`; do not repeat it
before checking the document.

`GET /documents/{id}/history?page=1&page_size=25` lists what this account changed
on the document through PaperWrench, newest first: field, `before`, `intended`,
`written`, status, Job, and `restoration` (`available`, `restored`, `in_progress`,
`manual_review` or `none`). Restore with a rollback preview of that Job limited to
the document. Changes made in Paperless or by other tools are not known here.

## Duplicates moved to the trash

A Job of type `trash` moves copies to the Paperless trash, one of type `restore`
puts them back. They start from [duplicates](duplicates.md) and are finished when
the request returns. `restorable` counts the documents still to put back.
`POST /jobs/{id}/restore`, with optional `document_ids`, answers 201 with the new
Job, or 409 when nothing is left. The rollback endpoints refuse both types.

## Recovery and resume

`POST /jobs/{id}/resume` accepts only paused or interrupted Jobs with pending unsent targets.
Completed, failed, conflicted, missing, denied, unchanged and ambiguous targets
are never replayed. The UI never resumes on load.
`PAPERWRENCH_AUTO_RESUME_JOBS=true` is rejected in M8.

On boot: reading -> pending; writing -> ambiguous; pending/running Jobs with
remaining work -> interrupted; pausing -> paused; stopping -> cancelled; an unsent
edit -> cancelled; fully resolved Jobs are aggregated. A crash before
local result commit never becomes success from `current == intended`.
Runtime loss stops scheduling and new sends. Already-sent requests can finish
and retain evidence; an old worker cannot overwrite a recovered target.

## Limits and guarantees

One process, SQLite WAL, default concurrency 4, hard ceiling 16. The shared M5
coordinator's semaphore also bounds Inspector/low-level mutations on the same
lifecycle client. No transaction spans HTTP. No automatic HTTP write retries.
Definite 400/401/403/404/409/422/429 responses are recorded without retry;
transport loss/5xx/unexpected response or failed readback after send is ambiguous.

Document revisions are conservative: any normalized document change (including
modified time, permissions, source values and neighbours) prevents a write,
unless all affected fields already equal their reviewed targets: then no PATCH
is sent. Catalogue changes also conflict; targets of a Job share the custom field
definitions for five seconds, and the first target always reads them. Fresh M6 evaluation must still agree
with preview. Paperless's external GET/PATCH race remains (ADR-0012).

History uses indexed filters and offset pagination; deep pages incur offset
scanning. Confirmation takes one O(targets × operations) transaction in batches
of 100. It can block local writes and the event loop for a large snapshot.
The synthetic 10k test checks bounded ORM batches and pages, not live 100k
capacity or an execution SLA.
