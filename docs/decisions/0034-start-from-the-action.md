# ADR-0034: Start from the action, choose documents one way everywhere

## Status

Accepted. Amends the confirmation described in
[ADR-0012](0012-inspector-coordinated-writes-and-external-race.md),
[ADR-0013](0013-expiring-preview-staging-and-confirmation.md) and
[ADR-0027](0027-explicit-exclusion-of-errors.md). The server contracts do not change.

## Context

The interface exposed how PaperWrench works: filter sets, schemas, operations, rules,
schedules, jobs, in 18 menu entries. Choosing documents looked different on each page.
People who do not know Paperless from the inside could not use it alone.

## Decision

**One way to choose documents.** The same component is used on every page, with the
result below it. It writes the existing FilterSet. What it cannot say opens in the
advanced editor instead of being simplified.

**Periods that follow the calendar.** The `in_period` operator stores "this month", not
two dates. The compiler works out the dates each time, in the server's time zone (`TZ`).

**Filter sets become collections.** Both were a named search. A migration moves them.

**Pages start from the action** and show before and after on real documents while the
answers change. This sample uses the read-only evaluation of single documents. The
stored preview of every document remains the only thing that can be applied.

**One confirmation.** The checkboxes (reviewed, concurrent edits, clearing, documents
in error) become sentences next to a button that says how many documents change. The
API still requires each acknowledgement and the interface sends them with that answer.
Undoing is offered in the same place.

**An example instead of a pattern**, to read a value in a document or to say what a
correct value looks like.

**An automation is a rule with its schedule.** It continues after signing out unless
unticked, because "every month" would otherwise stop the same evening.

**Nothing is lost.** Grouped filters, several operations, patterns, templates and
technical details are behind "Advanced settings" or "Technical information". Former
addresses redirect.

## Consequences

A person can confirm without reading the sentence about concurrent edits, which a
checkbox made more visible. The undo, and the check for conflicts before each write,
remain.

A sample evaluates up to six documents per change of answer, after a short pause:
a few more reads on Paperless.

A saved filter set can no longer be inserted in part of an expression: starting from a
collection replaces the selection.

Changing `TZ` changes what running automations select on the days around a boundary.

## Alternatives considered

A simple mode next to the existing pages: two interfaces to learn, document and test.

A free sentence interpreted by a language model: it would need a provider, and an
answer that is almost right is worse than a button.
