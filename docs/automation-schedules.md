# Scheduled rules

[Saved rules](automation-rules.md) can run every hour, day, week or month, or when
a document is received. This is opt-in for each rule.
In **Rules**, open a rule, generate and review its preview,
acknowledge any clearing/custom-field risks, then approve unattended execution with
a local time and an IANA timezone. **Schedules** lists them with their next run,
failures and past runs. A zero-change preview can approve a schedule:
future matching documents may need changes. One schedule exists per rule.

## Authorization and credentials

Approval consumes a single-use preview token and records the owner, rule revision,
resolved transformation, preview ID and approval time. Every occurrence revalidates
the Paperless credential, the rule, collection and current document permissions,
and generates a fresh preview before entering the existing job engine.
Filter approval includes future documents matching that exact filter. Changes to
a rule revision, a dynamic collection's filter or a static collection's membership
require another reviewed approval. There is no account-wide or cross-user schedule.

Session-bound execution is the default. The session that approved the schedule must
still be active when it runs. Logout, expiry and restart require a fresh approval.

For autonomous execution, remember a token in Account settings, review the rule
preview and grant the additional consent on that schedule. This uses the encrypted
credential vault and the verified Paperless identity. Authorization covers future
matching documents until disabled. After restart, only future occurrences run.
Replacing or deleting the remembered credential pauses its autonomous schedules.
A rejected credential pauses execution and appears in the owner's notifications.
Disable a schedule to revoke future execution while retaining its job history.

Operators can set `PAPERWRENCH_AUTONOMOUS_SCHEDULES=false` and restart to disable
this mode globally. The schedule API accepts `autonomous: true` only with the
usual approval and a remembered credential. Existing schedules use session mode.

## Recurrence and failures

- An hourly rule runs at the chosen minute of every real hour, including both passes
  of an hour repeated by daylight saving. A monthly rule set after the last day of a
  short month runs on that last day.
- Times are local to the selected IANA timezone, stored as UTC instants for dispatch.
  A nonexistent daylight-saving time is skipped. A repeated time runs only at its
  first occurrence. Monday is weekday 0; Sunday is 6.
- The dispatcher checks approximately every five seconds while the app is running.
  If delayed, it starts at most one due occurrence and advances to the next future
  calendar time. It does not replay every missed interval.
- Only the process owning the SQLite runtime lock may dispatch. An occurrence is
  claimed under `BEGIN IMMEDIATE`, with a unique `(schedule_id, scheduled_for)` key.
  Job creation and the occurrence's job link commit atomically. No occurrence is
  automatically replayed after a crash, including a crash before job dispatch.
- Only one occurrence per schedule may prepare or run. Existing unfinished jobs
  also block overlapping document targets, including manual jobs. Skipped or failed
  occurrences remain visible in history.
- When Paperless does not answer while a run is prepared, nothing has been written.
  The run is prepared again 5, 15 and 45 minutes later, then reported as failed. It
  stops earlier if the next occurrence comes first, or if the approval changes.
  Once a job exists, nothing is retried: failed or uncertain writes never are.
  A failed, partial or interrupted job pauses the schedule for review and reapproval.
  A job paused by its user keeps its occurrence open until it is resumed or stopped.
  Stopping a job leaves the schedule enabled, unless a document failed or is uncertain.
  Existing job recovery and rollback retain before/written values and verification.
- Disabling prevents future dispatch and blocks any preparation that has not yet
  committed a job. A job already committed continues under its existing authorization.

## Received documents

Choose **When a document is received** as the recurrence, or keep a calendar and use
both. Once the rule is approved, **Schedules** creates its secret address, shown
once. Replacing or revoking it takes effect immediately.

In Paperless, create a workflow with the **Document Added** trigger and a **Webhook**
action to that address, with parameters turned on and `document_id` set to
`{{ doc_id }}`. Do not include the document. Avoid the **Document Updated** trigger:
the rule itself updates documents. `doc_url` is also accepted, for a Paperless
version without `doc_id`; only the number in it is read.

- The document is treated only if it matches the approved rule. Otherwise the run
  says that it is outside the rule. The caller chooses nothing else.
- Each call becomes a run in the history, with its document. A document that already
  waits is not queued twice. Documents are treated one after another, so a failed or
  uncertain write pauses the rule before the next one.
- An address accepts 120 calls per minute and keeps up to 500 waiting documents;
  beyond that it answers 429 and Paperless does not call again. A calendar run
  catches up what was missed.
- Waiting documents survive a restart if the rule is autonomous. A pause, a new
  approval or a revoked address cancels them, visibly.
- The address needs no session. Anyone who knows it can run this rule on any
  document it matches, and nothing more. It is stored as a hash. A reverse proxy
  may keep it in its access log, and must let `/api/v1/hooks/` through without
  another sign-in.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/v1/schedules/{id}/trigger` | Create or replace the address, returned once |
| `DELETE /api/v1/schedules/{id}/trigger` | Revoke it and cancel waiting documents |
| `POST /api/v1/hooks/{secret}` | Queue one document, as JSON or form fields: 202, or 404 when unknown, revoked or paused |

## Notifications

In **Settings**, each user can enter one address, for Home Assistant, n8n or any
webhook that accepts JSON, or for an ntfy topic. PaperWrench then tells them when a
job finishes, when a job or a run fails, and when a rule waits for an approval. Each
can be turned off. Edits made by hand on one document are not announced.

A message holds the number and state of the job, counts, the name of the rule and a
path in PaperWrench, never a title, a value or an identifier of a document. For
example:

```json
{
  "source": "paperwrench",
  "event": "job_failed",
  "title": "PaperWrench - Job to check",
  "message": "Job #12 “Invoices” needs your attention: ...",
  "job_id": 12, "status": "partial", "rule_id": 3, "rule_name": "Invoices",
  "total": 10, "succeeded": 9, "skipped": 0, "failed": 1,
  "path": "/jobs/12", "sent_at": "2026-12-29T09:00:00+00:00"
}
```

`event` is `job_finished`, `job_failed`, `run_failed`, `approval_required` or `test`.
The address is encrypted with `PAPERWRENCH_CREDENTIAL_KEY`, required for this, and
never shown again. Redirects are not followed. A message is tried three times over
about ten minutes, then dropped, and the settings page shows the last failure. It can
arrive twice if PaperWrench stops right after sending it.

## Monitoring and API

The **Scheduled rules** panel shows status, recurrence, next occurrence, durable
failure notifications and paginated execution history. Notifications remain until
acknowledged or a new schedule approval. They can also be sent out, see above.
Each writing occurrence links to its job for details, recovery and rollback.

All endpoints require the current user's session; mutations require CSRF protection:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/schedules` | List owned schedules, including disabled schedules |
| `POST /api/v1/schedules` | Approve/create or replace a rule's schedule |
| `POST /api/v1/schedules/{id}/disable` | Stop future dispatch |
| `POST /api/v1/schedules/{id}/acknowledge` | Clear the current notification |
| `GET /api/v1/schedules/{id}/runs?before={run_id}` | Newest-first history, 50 rows per page |

Approval accepts `rule_id`, `recurrence` (`timezone`, `frequency`, `hour`, `minute`,
`weekday`, `monthday`), `acknowledge_unattended: true`, and `preview` containing the normal
`CreateJob` confirmation. No write occurs during approval. Reusing the preview,
changing its transformation, or approving another owner's rule is rejected.

Open **Settings → Account** to manage a remembered token. **Settings** also
reports the Paperless connection result and provides a manual retry.
Language follows your signed-in account. Theme follows the browser.
The Paperless address and credential vault are configured by the operator.
