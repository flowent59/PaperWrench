# ADR-0024: AI proposes empty custom fields, a person decides

## Status

Accepted for issue #52 as an architecture spike and a narrow proof of concept.

## Context

Paperless-ngx 3 has [its own AI suggestions](https://docs.paperless-ngx.com/ai/)
for the title, tags, correspondent, document type, storage path and dates, one
document at a time. It has none for custom fields, which PaperWrench already
fills from patterns ([ADR-0020](0020-re2-deterministic-extraction.md)). A pattern
is exact and free, but each layout needs its own.

A model reads any layout. It can also invent a value, obey a sentence written in
the document, cost money, and take private text out of the house.

## Decision

**Scope.** Only empty, editable custom fields. A stored value is never sent, nor
proposed for replacement. Nothing duplicates what Paperless does.

**Provider.** One request to an OpenAI-compatible `/chat/completions` endpoint
with a JSON schema. Ollama and many external services accept it, and the existing
HTTP client is enough: no new dependency. The operator sets the address, the model
and the key in the environment. Without them the feature is off and its API refuses.

**Privacy boundary.** Sent: the text of one document, shortened to its start and
end, plus the names, types and choices of the requested fields. Not sent: title,
other values, identifiers, the user, the Paperless address or token. Recognisable
email addresses, phone numbers, IBANs, card numbers and French social security
numbers are masked first. Before anything leaves, the user sees the exact text and
agrees to the named host and model; the server refuses if either changed.
Redirects are not followed. Neither text nor provider answers are logged or stored.

**Distrust.** The schema is a request, not a guarantee. Each value is parsed
strictly for its type and must quote a passage that is really in the text sent.
An amount, integer or date must also be readable in that passage. Anything else is
set aside with a reason. The screen shows the passage and says whether the value is
written there or deduced. It shows no confidence score, because the model's own
score is not a measurement.

**Writing.** Nothing is ticked in advance. Ticked values go to the ordinary staged
preview, tied to the document revision that was read, then to an ordinary Job with
its history and rollback.

**Cost.** One document per request, ten per round, one request at a time, no
automatic retry, bounded input and output, and a daily number of documents for the
whole instance. The browser drives the loop, so the user can stop it.

## Consequences

Tried on a disposable Paperless 3.6.3 with Qwen2.5 3B in Ollama, on four CPU cores:
12 to 22 seconds per document. Amounts were usually right. The model also took a
sentence for an institution, and a period for a payment date. It obeyed a document that
asked for a false amount: the check on amounts comes from that trial, and now sets
this one aside. The same document still gets a false *text* value through, with the
hostile sentence shown as its passage. Review is what protects here, not the prompt.

Masking is a best effort and does not anonymise: names and addresses remain. The
daily counter is in memory and restarts with the process. Everyone who can sign in
can use the provider. No external provider has been tried yet.

## Next

Kept out of this proof of concept, to be split into issues if it proves useful:
prompts per field, a stored daily counter, permission per account, larger batches,
classification and anomaly detection. The last two overlap with Paperless AI and
with the explainable [quality checks](../quality-api.md), so they need a reason.

## Alternatives considered

- All metadata fields: repeats what Paperless-ngx 3 does natively.
- Calling the Paperless AI endpoint: it has no custom fields.
- A provider SDK or an agent framework: heavy dependencies for one request.
- Pre-ticking the values found literally: people stop reading what is already ticked.
- A key per user in the browser: more secrets to store, for no better boundary.
