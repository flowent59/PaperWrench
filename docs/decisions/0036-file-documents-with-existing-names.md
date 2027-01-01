# ADR-0036: An AI files documents with existing names, a person reviews each one

## Status

Accepted. Extends [ADR-0024](0024-optional-ai-suggestions.md) from custom fields to types
and tags. Its rules on masking, agreement and distrust of answers still apply.

## Context

[ADR-0035](0035-organization-assistant.md) creates the types, tags and fields of a library.
Hundreds of documents then have to receive them. The suggestions of ADR-0024 handle ten
documents at a time and forget them when the page closes.

## Decision

**A round kept on the server.** One per person: the chosen documents, what is asked, and
for each document its state, the proposal and the person's choice. Reading can stop and
resume without paying twice, and the review can start before the end.

This stores short passages and values of documents, which PaperWrench otherwise avoids. They
are needed to review hundreds of documents over several days. They leave with the round:
when it is applied, dropped or replaced, or 30 days after its last use. The texts are never
stored or logged.

**Existing names only.** The answer must be one of the names offered, with words that are
really in the document. An unknown name is ignored, never created.

**Asked twice.** A small model that hesitates follows the order of the list. The names are
offered a second time in reverse order, and kept only when both answers agree. Otherwise the
document is left to check. When the quoted words contain one of the names, that name wins
over the answer.

**One tag per document.** Asked for up to three, the local model filled all three places.

**Proposals are accepted in advance, and nothing is written.** The person corrects or
refuses, sees the preview, then confirms once. The ordinary Job does the rest: progress,
retry, history and undo.

**Fill, do not replace.** The changes are worked out from the document as it is when the
preview is made. What is filled in by then stays, unless replacing was asked for.

**The same daily limit**, which can now go up to 100,000 and counts a document once. We did
not add a second limit for local models: PaperWrench cannot tell reliably whether an address
costs money.

## Consequences

Each document with a type or a tag to find costs two requests, so more time or money.

The page must stay open while it reads. A background reading would send documents when
nobody watches, and needs the agreement to outlive the session.

## Trial

Five wordings were compared on 30 documents, see
[Filing documents](../filing.md). The one kept gives 25 types right, 1 wrong and 4 left empty.
Tags stay weak: 12 right for 7 wrong. Asking the
model to describe the document in its own words first made it worse, not better.

## Alternatives considered

Asking the model how certain it is: small models always say they are.

Writing certain proposals without review: refused, a wrong type hides a document.
