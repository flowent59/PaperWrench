# ADR-0037: Analyses keep the question, never the figures

## Status

Accepted

## Context

The first statistics page summed a field by the date documents were *added*, one report
at a time, with nothing to come back to. People want to follow a premium, a salary or
hours worked by the date the document is *about*, which may only be written in a text
field, and to open the same charts again. Paperless has no aggregation in its API.

## Decision

**One engine for every screen.** Charts, dashboards and yearly statements are all a list
of sources, a calculation and a range. Documents are read through the same
`DatasetQuery` as everywhere else and added up in PaperWrench with decimal arithmetic.

**The period is that of the document.** Its date by default, or any date, text, title or
choice, read by the code of the expected documents. An unclear text is set aside and
shown; it never lands in a guessed month.

**Everything is accounted for.** Every selected document is either counted or left out
for one named reason, and both open as a list.

**Units never mix.** One drawing per currency. No second axis.

**Only the question is stored**, per owner: definitions, order, settings, and
fingerprints of the signals set aside. No total, title or amount. Readings live one
minute in the memory of the session and disappear with it.

**Signals follow a few written rules**, shown where they apply, rather than a model whose
answer nobody could check. They say "to check", not "error".

**Drawings are ours.** Two shapes in SVG need no library. Every drawing has its table,
which is also how keyboards and screen readers reach each figure.

## Consequences

- Each first opening reads the documents again: about 3 seconds for 5,000 documents.
- People who share nothing see nothing of each other's charts, even as administrators.
- A field deleted in Paperless stops a chart with an explanation until another is chosen.
- The previous report endpoints and their export are gone; nothing was saved with them.

## Alternatives considered

- **Keeping totals in the database**: faster, but stale after any change in Paperless, and
  a copy of private amounts.
- **A chart library**: more shapes, a heavier page, and accessibility still to do.
- **Statistical outlier models**: fewer misses on paper, no explanation a person can verify.
