# AI suggestions

**AI suggestions** asks a language model for the value of empty custom fields. You
keep or refuse each value, then use the normal preview. It is **off by default**.
Design and trial results: [ADR-0024](decisions/0024-optional-ai-suggestions.md).

Try [Extraction](extraction.md) first when documents share a layout: it is exact,
free and sends nothing. For titles, tags, correspondents, types, storage paths and
dates, use the [AI of Paperless-ngx 3](https://docs.paperless-ngx.com/ai/).

## Steps

1. Choose the documents and up to ten custom fields. PaperWrench reads the first
   100 documents of the selection and takes up to ten that have text, an empty
   chosen field, and that you may edit. A filter on the empty field gets further.
2. Read the exact text that would be sent, then agree to the named provider.
3. Ask. Documents are sent one by one, and you can stop between two.
4. Compare each value with its passage and tick those to keep.
5. Review the preview and apply. The values become a Job, with history and rollback.

A value is set aside when its passage is not in the text, when it does not suit the
field, or when an amount, number or date is not readable in its passage.

To decide which types, tags and fields you need in the first place, see
[Organization](organization.md). To give types, tags and values to many documents at once,
see [Filing documents](filing.md).

## Configuration

In **Settings**, under **Artificial intelligence**, a Paperless administrator enters
the address of the server, an optional key, and picks a model from the list the server
gives. **Test** sends an invented text, never a document. The change applies at once, for
every user, and each of them agrees again before anything is sent.

The key is encrypted with `PAPERWRENCH_CREDENTIAL_KEY` and never shown again. It is sent
only to the server it was given for: changing the address drops it.

### Environment variables

They still work, as a starting value: what is saved in Settings replaces the address, the
model, the key, the daily limit and the timeout. **Remove this setting** goes back to them.
Masking and the text length are only set here.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PAPERWRENCH_AI_URL` | empty | Base URL of an OpenAI-compatible API, usually ending in `/v1`. |
| `PAPERWRENCH_AI_MODEL` | empty | Model name. Required with the URL. |
| `PAPERWRENCH_AI_API_KEY` | empty | Key, when the provider needs one. |
| `PAPERWRENCH_AI_API_KEY_FILE` | unset | File holding the key (Docker secrets). Takes precedence. |
| `PAPERWRENCH_AI_MASK` | `true` | Mask recognisable identifiers before sending. |
| `PAPERWRENCH_AI_MAX_CHARACTERS` | `8000` | Text sent per document, 500 to 50000. |
| `PAPERWRENCH_AI_DAILY_DOCUMENTS` | `100` | Documents per UTC day for the whole instance, up to 100000. With a local model, raise it. Restarts with the process. |
| `PAPERWRENCH_AI_TIMEOUT` | `120` | Seconds to wait for one answer. |

Restart PaperWrench after changing a variable. To turn the feature off, remove the setting
in Settings and leave the URL and the model empty here.

### Ollama on your network

Enter `http://192.168.1.20:11434` (your own address) and press **Find the models**; `/v1`
is added for you. Without a graphics card, raise the wait to 300 seconds in the advanced
settings.
The container must reach that address: `localhost` would be PaperWrench itself.
Ollama may cut a long text without an error when its context is too small. The
OpenAI-compatible API cannot change it, so set `num_ctx` in a
[Modelfile](https://docs.ollama.com/api/openai-compatibility); 8192 suits the
default 8000 characters. A reverse proxy in front of PaperWrench needs a timeout at
least as long as that wait.

### External provider

Use HTTPS and a key limited to this use, with a spending limit at the provider. It
must accept `response_format` with a JSON schema and `max_completion_tokens`.
Documents then leave your network and follow that provider's retention rules.

## What is sent

The text of the document, shortened to its start and end, and the names, types and
choices of the empty fields. Not the title, other values, identifiers, your account,
or anything about your Paperless server.

Masking recognises email addresses, phone numbers, IBANs, card numbers and French
social security numbers. It does **not** make a document anonymous: names, addresses
and amounts stay readable, and a badly scanned number can escape it. A masked value
cannot be suggested, so turn masking off only if you need such a field and trust the
provider.

A document can contain sentences written to mislead a model. PaperWrench limits what
an answer can do, but a false text value can still be proposed. Read the passage.
