# ADR-0028: Documents are shown through PaperWrench, with the reader's rights

## Status

Accepted for issue #162.

## Context

The Inspector, the duplicates and the extraction showed values without the
document they come from. The browser cannot ask Paperless itself: it has neither
the token nor, often, a usable address, since `PAPERLESS_URL` may only exist
inside Docker.

## Decision

`GET /documents/{id}/thumb` and `/preview` pass the file through with the token of
the signed-in user, so Paperless decides who may see it. Nothing is stored: not on
the server, nor in the browser (`no-store`).

The file is shown from PaperWrench's own origin, so only PDF, plain text and
bitmap images are served. Anything else, HTML and SVG first, is refused with
`FILE_NOT_VIEWABLE`, because it could run a script with the user's session.

`PAPERWRENCH_PAPERLESS_PUBLIC_URL` gives the address used in links to Paperless.
It is optional and never used by the server. Without it, no link is shown rather
than one that may not work.

## Consequences

A large file crosses PaperWrench but is never held in its memory.

## Alternatives considered

- Reusing `PAPERLESS_URL` in links: refused, wrong with the Docker example.
- Caching thumbnails: refused, a right removed in Paperless must apply at once.
