# Connected assistant (MCP)

An assistant that speaks the [Model Context Protocol](https://modelcontextprotocol.io),
such as Claude Code, can consult your Paperless through PaperWrench and leave you proposals
to review. It cannot change, delete or confirm anything.
Design: [ADR-0037](decisions/0037-assistants-through-mcp.md).

It is closed until you create a key. An administrator can forbid keys for everyone with
`PAPERWRENCH_ALLOW_ASSISTANTS=false`.

## Connect an assistant

1. In **Settings › Connected assistant**, name the key and create it.
2. Decide whether it may read the text of documents. See [What leaves your
   network](#what-leaves-your-network).
3. Copy the key, which is shown once, and give it to the assistant.

The address is the one of PaperWrench followed by `/mcp`, for example
`http://192.168.1.20:8000/mcp`. The transport is *Streamable HTTP*, and the key goes in the
`Authorization: Bearer` header.

Claude Code:

```bash
claude mcp add --transport http paperwrench http://192.168.1.20:8000/mcp \
  --header "Authorization: Bearer pwk_..."
```

Assistants that read a configuration file:

```json
{
  "mcpServers": {
    "paperwrench": {
      "type": "http",
      "url": "http://192.168.1.20:8000/mcp",
      "headers": { "Authorization": "Bearer pwk_..." }
    }
  }
}
```

The assistant must run on a computer that reaches PaperWrench. The supplied Compose file
listens on `127.0.0.1` only: for another computer, use the same address as your browser, with
HTTPS if you can (see [deployment.md](deployment.md)). Assistants on the web or on a
phone call from the Internet: this is not supported. **Do not publish PaperWrench on the
Internet for this.**

## What it can do

| Tool | What it gives |
| --- | --- |
| `search_documents` | Documents by words, title, type, tags, correspondent, date, or with something empty. 25 per page. |
| `read_document` | One document with its values, and its text when the key allows it. |
| `list_names` | Existing types, tags, correspondents or fields. |
| `statistics` | Counts by type, tag and correspondent, and how much each field is used. |
| `missing_information` | Last results of your checks. |
| `duplicates` | Groups of the last search that you have not reviewed. |
| `missing_documents` | Periods without an expected document, at the last check. |
| `propose_organization` | Leaves types, tags and fields in **Organization** for you to review. |
| `propose_filing` | Leaves types, tags and values in **File my documents** for you to review. |

Examples of requests:

- "Which invoices of 2026 have no amount?"
- "Look at 40 varied documents and propose an organization for my Paperless."
- "File the documents without a type. Leave out those you are not sure about."

It sees exactly what your Paperless account sees. When you already have a review open, it
cannot replace it. Checks and searches run only from PaperWrench: it reads their last result.

## What leaves your network

Everything the assistant reads goes to its provider, unless its model runs at home: titles,
names, dates and field values, and **the text of documents** when the key allows it. The
masking of [AI suggestions](ai-suggestions.md#what-is-sent) applies to the text, with the
same limits. Titles and values are not masked.

A document can contain sentences written to mislead an assistant. Through PaperWrench, the
worst they can do is a wrong proposal, which you see before it applies. But an assistant
often has other tools, such as a web browser or your files. Allow the text only to one you
trust to keep them apart.

**What the assistant asked for**, in Settings, lists the date, the tool and the number of
documents of the last 50 calls. It never holds what was searched or read.

## Other servers

Community servers talk to Paperless directly and can usually change it. The Paperless-ngx
project has worked on its own server. PaperWrench adds its checks, and the review before any
change.
