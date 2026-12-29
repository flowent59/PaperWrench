# ADR-0030: Only readings are tried again

## Status

Accepted for issue #166. Refines the scheduling decisions of issue #51.

## Context

A Paperless restart at the wrong minute cost a daily rule a whole day. A write whose
outcome is unknown must still never be sent again by itself.

## Decision

A scheduled run that cannot read Paperless is prepared again after 5, 15 and 45
minutes. The limit is not the kind of error but the job: as soon as a job is linked
to the run, in the same transaction that creates it, the run is never prepared again.
A refused credential, a changed rule or a preview in error still pauses at once.

A calendar run gives up when its next occurrence comes first, since that one reads
the same documents. A pause or a new approval cancels what waits.

There is no free cron expression. Hourly, daily, weekly and monthly cover the need
and can be read back in words.

## Consequences

A run can start up to about an hour late. The rule is only reported as failed after
the last attempt. A planned attempt survives a restart; a run interrupted while it
was being prepared does not.
