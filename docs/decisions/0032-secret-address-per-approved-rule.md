# ADR-0032: An approved rule can have a secret address

## Status

Accepted for issue #168.

## Context

Rules ran on a calendar, so a new document waited for hours. Paperless can call an
address when a document is added, but cannot sign in to PaperWrench.

## Decision

The address is a 256-bit secret, shown once and stored as a hash. It belongs to the
approval of one rule: without an approval in force it answers as if unknown.

A call carries a document number and nothing else is read. It only queues a run. The
run is the one of the calendar, with the same credentials, checks, fresh preview and
job, on the approved selection narrowed to that document by Paperless itself. A
caller can therefore never widen the approval.

Documents of a rule go one after another. The next one waits for the outcome of the
previous job, so an uncertain write stops the rule first.

Calls and waiting documents are bounded for each address.

## Consequences

This is the only route that changes something without a session, so the cross-site
protections do not apply to it: the secret does. Whoever has the address can make
the rule run early, on documents it was approved for.

A large import is treated at about one document per second.
