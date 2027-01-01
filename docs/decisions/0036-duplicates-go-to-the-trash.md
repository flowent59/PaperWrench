# ADR-0036: Extra copies go to the Paperless trash, one is always kept

## Status

Accepted for issue #185. Extends ADR-0014 and ADR-0022.

## Context

A confirmed duplicate led nowhere: the person had to find the extra copy in
Paperless. PaperWrench had never removed a document. Paperless moves a deleted
document to a trash, kept 30 days by default, and can restore it from there.

## Decision

Removing copies is a Job of type `trash`, putting them back a Job of type
`restore`. Like an edit, both run while the person waits: they cannot be paused or
resumed, and what was not sent before an interruption is closed, never sent later.
The intent is committed before each request, and no request is repeated.

Only a group its owner marked as duplicates is accepted, with each document named
and the revision that was shown. Any difference stops everything before the first
write.

One removal or restoration runs at a time in the process, and the copy kept is
read again before each removal. Two opposite requests therefore leave one copy.
The first problem cancels the remaining copies.

Copying what is missing comes first, as an ordinary edit that can be rolled back.
Notes are a separate Job, since a rollback cannot remove them. If either fails or
is uncertain, nothing is removed.

A removal is proven by the answer of Paperless, without reading back. When the
answer is lost the outcome is uncertain, and putting back stays available: it does
nothing to a document that is not in the trash.

The client has no method that empties the trash.

## Consequences

A person or a tool can still remove the copy kept between the last check and the
removal: Paperless has no conditional delete. The trash makes this recoverable.

The ordinary rollback refuses these Jobs: it restores values of a document that
still exists.

Once Paperless has emptied its trash, putting back fails with a clear message.
Forgetting the history of PaperWrench removes the button, not the trash.

## Alternatives considered

- Removing when "Yes, it is a duplicate" is clicked: refused, it hides a removal
  behind an answer.
- Bulk removal of every confirmed group: refused, each group must be looked at.
- Copying values over those of the copy kept: refused, nobody can tell which one
  is right.
