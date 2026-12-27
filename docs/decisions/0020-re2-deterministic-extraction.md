# ADR-0020: extraction uses RE2 and never guesses

## Status

Accepted for issue #91.

## Context

Users want to fill fields from titles and OCR text with their own patterns. OCR
text is long and unreliable, a user-written pattern can be pathological, and a
wrong amount or date written in bulk is worse than an empty field.

## Decision

Patterns run on RE2 through `google-re2`, with fixed limits on the pattern, text,
matches and captured text. Formats are declared by the user: currency,
separators, date order and month language. Several matches are ambiguous and
write nothing, unless the user accepts matches that all give the same value.

Extraction is a transformation operation, so preview, conflict detection, Jobs
and rollback are shared with every other write. A document without a usable value
is left unchanged with a reason, instead of failing the selection. OCR text is
never persisted or logged. Saved rules, and therefore schedules, refuse
extraction.

## Consequences

Matching time is linear in the text, without a subprocess or timeout. Look-around
and backreferences are unavailable. The image gains one compiled dependency.
Users must describe the format of their documents, and use one template per
layout when formats differ.

## Alternatives considered

- Python `re` with a timeout: it cannot be interrupted safely inside a thread.
- Taking the first match or detecting the locale: both write plausible but wrong
  values.
- A separate write path for extraction: it would duplicate conflict handling and
  rollback.
