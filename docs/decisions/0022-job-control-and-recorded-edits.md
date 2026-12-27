# ADR-0022: Jobs can be paused or stopped, and an edit is a Job

## Status

Accepted for issues #96 and #97. Extends ADR-0006, ADR-0014 and ADR-0015.

## Context

A bulk Job could not be interrupted without stopping the server. An Inspector
edit left no trace: no history, no proof of what was written, no restore. Both
need the same answer to one question: what was sent to Paperless, and what was not.

## Decision

**Control.** Pause and stop are durable requests. `PAUSING` and `STOPPING` accept
no new send, wait for the writes already sent, then become `PAUSED` and
`CANCELLED`. A target that was read but not sent goes back to pending. Stopping
marks the unsent targets `CANCELLED`; it is final and restores nothing. Repeating
a request that is already satisfied changes nothing. A restart settles both
states without sending anything.

Resuming uses the ordinary resume: every remaining document is read and checked
again. A paused Job keeps its targets reserved, so an overlapping rule still
waits. A paused scheduled Job keeps its occurrence open. Stopping it does not
disable the schedule, unless a target failed or is uncertain.

**Edits.** An Inspector edit is a Job of type `edit` with one target. The intent
is committed before the PATCH, and the request then follows the same execution,
read-back and evidence rules as any Job. The request waits for the result. An edit
interrupted before its send is cancelled, never resumed: its author may no longer
want it. A lost answer returns `EDIT_UNCERTAIN` with the Job, and is not retried.

A document's history lists the operations this account made through PaperWrench,
after checking that the account can still see the document. A restore is the
ordinary rollback of that Job, limited to that document.

## Consequences

There is still one write path and one rollback. Edits appear in Jobs, which hides
them by default. An edit now needs the SQLite writer lock. Changes made elsewhere
are never listed, so the history is not presented as complete. A stop can take
as long as the requests already sent.

## Alternatives considered

- Aborting requests in flight: their result would become uncertain.
- Stop as undo: it would start writes at the moment the user asks for none.
- A separate edit log: a second write path, with its own recovery and rollback.
