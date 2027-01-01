# ADR-0037: Assistants read through MCP and deposit proposals, a person applies them

## Status

Accepted. Uses the reviews of [ADR-0035](0035-organization-assistant.md) and
[ADR-0036](0036-file-documents-with-existing-names.md).

## Context

People who use an assistant want it to know their Paperless. Community MCP servers give it
direct access, often with the right to write. A scanned document is text that somebody else
wrote: an assistant that reads it can be told to do harm.

## Decision

**In the application, at `/mcp`.** No second container. The official Python SDK (2.x) serves
both the 2026-07-28 protocol and earlier ones over Streamable HTTP. Each call stands alone:
there is no session to keep.

**A personal key**, created in Settings, several per person, each revocable. It is a random
secret shown once and kept as a hash. Each call uses the Paperless account of the owner, with
the token stored for sign-in, so Paperless decides what is visible. Without a key nothing
answers, and `PAPERWRENCH_ALLOW_ASSISTANTS=false` removes the address. The key is accepted
only in the `Authorization` header. Cookies are ignored, so a web page cannot use it.

**No tool applies, deletes or confirms.** Two tools leave a proposal in the existing reviews.
They accept existing names only, and refuse when the person already has a review open.
A date, a number or an amount that the document does not hold is shown with a warning and never
ticked in advance. Nothing starts a check or a search over the whole library either.

**The text is a separate permission**, off by default, with a warning. Masking applies.

**Every call is logged** without its content, for 90 days.

**Answers are bounded**: 25 documents, 200 names or 20,000 characters per call, and 120 calls
per minute for each key.

## Consequences

The SDK brings about twelve packages to the image.

The key travels in clear on a network without HTTPS, like the sign-in password.

Assistants on the web are not supported: they need an address on the Internet and OAuth.

## Trial

On a disposable Paperless with invented documents: Claude Code adds the server and connects,
and the client of the official SDK reads and deposits with both generations of the protocol.
The deposits were reviewed, applied and undone in PaperWrench. No conversation with a complete
assistant was tried.

## Alternatives considered

A server that assistants start themselves (stdio): it needs an installation and a token on
each computer.

A tool that applies after the assistant asked the person: the assistant would report the
answer, so a document could forge it.
