# ADR-0025: An outage interrupts a Job, a busy database delays it

## Status

Accepted for issues #151, #152 and #153. Extends [ADR-0006](0006-sqlite-durable-job-engine-single-instance.md)
and [ADR-0014](0014-durable-jobs-and-write-provenance.md).

## Context

Measured on a disposable Paperless 3.6.3: stopping Paperless during a Job of 150
documents left 11 changed, 3 uncertain and 136 failed, with nothing to resume.
Signing out during a Job of 100 documents failed 88. A database locked for 18
seconds ended the worker pool until the container restarted, while the health
endpoint still answered `ok`.

## Decision

**Whose fault.** A failure of the connection, the token or the session concerns the
whole Job, so the Job becomes `interrupted` with a cause and unsent targets stay
`pending`. A failure of one document stays with that document. Inspector edits are
unchanged: their caller is waiting and gets the error.

**Never sent twice.** Only a target without a send marker returns to the queue. One
whose answer was lost is `ambiguous`, as before. Nothing resumes by itself: the owner
decides once the cause is gone.

**Database errors.** The pool waits, from 1 to 30 seconds, and tries again. An
outcome SQLite refused is kept in memory and stored first, so a proven write keeps
its proof. A target nobody handles any more returns to the queue, or becomes
`ambiguous` if it may have been sent.

**Lock.** Another owner in the lock row still stops the engine for good. A late
heartbeat with our own name only refuses work until the next heartbeat, because a
new instance must replace that name before it can write.

**Visible.** Health reports the engine and the scheduler. It keeps answering 200:
a restart loop would not repair a locked database. The interface shows a banner.

**Retry.** Failed and conflicting documents can enter a new Job after a new preview.
A document that a retry handled is retried from there, because repeating it from the
original could apply a template twice.

## Consequences

A Job started by a schedule that is interrupted still suspends its schedule for
review. A process killed while an outcome waits in memory leaves that target
`ambiguous` at the next start.

## Alternatives considered

- Resuming automatically when Paperless answers again: refused, the owner may want
  to look first, and a session may be gone.
- Failing the container health check: Docker does not restart unhealthy containers,
  and the interface must stay available to explain the problem.
