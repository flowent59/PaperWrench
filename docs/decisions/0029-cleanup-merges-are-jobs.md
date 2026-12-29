# ADR-0029: Merging items is a Job, deleting one is refused in doubt

## Status

Accepted for issue #165.

## Context

Tags, correspondents and document types pile up: unused, or written in several
ways. Paperless has no merge, and deleting an item removes it from documents
without a trace.

## Decision

Close names are suggestions computed from the text alone: accents, case,
punctuation, word order, legal forms, or one letter apart. Digits must match.
Nothing is ever merged without a person choosing.

A merge is an ordinary transformation: the documents of the other items are
reassigned to the one kept, with the usual preview, Job, history and rollback. It
deletes nothing.

Deleting is a separate step, for one item at a time, and the only write of
PaperWrench that is not on a document. Everything is read again first, and the
item is kept when:

- the account is not a Paperless administrator, since Paperless then only counts
  the documents this account may see;
- a document uses it, including in the trash;
- a workflow or mail rule names it, since Paperless would drop it silently;
- it is an inbox tag, normally empty, or a tag with sub-tags, deleted with it.

The request is sent once. If its answer is lost, the list is read again.

## Consequences

An item can still be assigned between the last check and the deletion: Paperless
offers no conditional delete. Once a merged item is deleted, its merge can no
longer be rolled back; the confirmation says so.

## Alternatives considered

- Deleting at the end of a merge: refused, it would make the rollback impossible.
- Comparing every pair of names: refused, too slow with thousands of names.
