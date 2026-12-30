# ADR-0035: An AI proposes an organization, administrators choose it on screen

## Status

Accepted. Extends [ADR-0024](0024-optional-ai-suggestions.md), whose rules on masking,
agreement and distrust of answers still apply.

## Context

People who start with Paperless do not know which document types, tags and custom fields
they need. Others have hundreds of them and want to start again. Paperless-ngx 3 can
suggest values for one document, but does not look at the whole base.

The AI was configured by environment variables only. Changing the model meant editing a
file and restarting the container.

## Decision

**A varied sample, not the whole base.** Up to 60 documents, spread over time, types and
correspondents. Each one is a separate request that can be stopped. The exact texts are
shown before anything is sent.

**The model labels, PaperWrench counts.** For each document the model gives a type, a
subject and up to five details. A detail is kept only when its value is written in the
document, and PaperWrench reads from that value whether it is an amount, a date or a text.
A second request only says which labels mean the same thing. How many documents
a name stands on is counted by PaperWrench, and a label the model forgot or invented
changes nothing. A group that holds too many labels, or two names Paperless already has,
is refused.

The first trial, with Gemma 3 (4B) on four processor cores, showed why: the model put all
types into one named "Document type" and called contract numbers dates. It took 10 minutes
to read 34 short documents.

**A ready-made base without AI**, by topic, for those with few documents or no model.

**A person decides, then names are created.** Creating types, tags and fields is the only
write. No document changes. A name that exists is recognized, so asking twice creates
nothing twice. New types and tags are created without automatic assignment.

**The draft is kept** per user in SQLite: names, counts and the words they were read
with. Never a value or a passage of a document.

**The AI is chosen in Settings**, for the whole instance, by Paperless administrators
only: the choice decides where everybody's documents go, and makes the server call an
address. The key is encrypted with the master key, never shown again, and never sent to
another server than the one it was given for. Link-local addresses are refused. The
environment variables remain, as a starting value.

## Consequences

Several users of one instance share the provider. After a change, each of them agrees
again, as before.

An administrator can use PaperWrench to reach an address of the local network. The answer
is not shown, only the model names it lists or an error code.

Reading 60 documents takes a while on a computer without a graphics card, and the page
must stay open. An interrupted reading is not kept.

Creations are not in the history and cannot be undone from PaperWrench.

## Alternatives considered

Sending the whole base, or its titles, in one request: too long for a local model, and
impossible to check.

Letting the model write the final list alone: it invents names and numbers of documents.

A provider per user: more settings to explain, and a daily limit that protects nobody.
