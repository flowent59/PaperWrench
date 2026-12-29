# ADR-0027: Documents in error can be left aside, never silently

## Status

Accepted for issue #161. Amends the confirmation rule of
[ADR-0013](0013-expiring-preview-staging-and-confirmation.md).

## Context

One document in error blocked a whole preview: 18 documents without the value a
template needed kept 4 valid ones from being changed.

## Decision

The preview shows how many documents are in error and offers to go on without
them. This is a separate choice (`exclude_errors`), off by default, and at least
one document must still change.

Excluded documents enter the Job already closed, with their reason and no attempt.
The Job ends as `partial`. Those that failed can be retried later.

Schedules stay strict: an error blocks the approval and each run, because nobody
is there to read the count.

## Consequences

The result fingerprint already covers the rows in error, so what was reviewed is
exactly what is excluded.

## Alternatives considered

- Removing the documents from the selection: refused, history would not show them.
- Remembering the choice in a rule: refused, a later preview may hold other errors.
