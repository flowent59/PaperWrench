# ADR-0026: Backups stay on the server, retention belongs to each user

## Status

Accepted for issue #155. Extends [ADR-0006](0006-sqlite-durable-job-engine-single-instance.md)
and [ADR-0014](0014-durable-jobs-and-write-provenance.md).

## Context

History grew without limit and a backup needed a manual command. PaperWrench has
no administrator: every signed-in account sees only its own rows, while the
database file holds everyone's.

## Decision

**Backups.** `VACUUM INTO` writes a consistent, compact copy from one read
transaction, so Jobs keep writing. The copy is checked, then renamed into
`backups/` next to the database, readable by the service account only. The
schedule is an operator setting (environment). Any account can ask for a backup,
but no route downloads, deletes or restores one. Scheduled and on-demand copies
rotate separately, so repeated requests cannot push the scheduled ones out.

**Retention.** Each account chooses how long its own finished Jobs are kept.
There is no limit by default. Before saving, the interface shows how many Jobs go
now and says they can no longer be undone; the server refuses if that number grew.

**What stays.** Unfinished Jobs, Jobs with an uncertain document, a Job whose
rollback or retry is unfinished, a rollback or retry whose original is kept, and
the most recent Job, because SQLite would give its number out again.

**Order.** A due backup runs before the purge. While a scheduled backup is
missing, nothing is purged.

## Consequences

A purge frees pages inside the file: the file stops growing but does not shrink.
Backups on the same volume do not protect against losing that volume.
On a database of 128 MB, a backup took 0.4 s without delaying writes, and
purging one Job of 100,000 documents held the database for 0.8 s.

## Alternatives considered

- One retention set by the operator: refused, it would remove other people's
  ability to undo.
- `VACUUM` after a purge: refused, it blocks every write while it runs.
- Downloading a backup: refused, it would give one account everybody's history
  and encrypted credentials.
