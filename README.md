<div align="center">

# PaperWrench

**Power tools for Paperless-ngx**

Bulk transformations, metadata management, data quality and safe, reversible
mass edits for a library you already own.

[![CI](https://github.com/flowent59/PaperWrench/actions/workflows/ci.yml/badge.svg)](https://github.com/flowent59/PaperWrench/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

</div>

> **Not affiliated with Paperless-ngx.** PaperWrench is an independent,
> community project. It is not endorsed by, sponsored by, or associated with
> the Paperless-ngx project or its maintainers. "Paperless-ngx" is used here
> only to describe what this tool interoperates with.

---

## What PaperWrench is

PaperWrench is a self-hosted companion application for an existing
Paperless-ngx instance. It is the toolbox for everything that happens *after*
your documents are in Paperless: renaming three hundred documents from a
template, fixing a custom field across a whole document type, finding the
records that are missing a date, and reviewing safe rollback of proven bulk
writes. It also points out missing periodic documents and probable duplicates,
and can move the extra copies you confirm to the Paperless trash, from where
they can be put back. It never deletes a document for good.

It talks to Paperless exclusively through the public REST API, the same one
your browser uses.

## What PaperWrench is not

This is the important part, and it is a design constraint rather than a
roadmap gap:

- **Not a document management system.** It does not store, index or serve your
  documents.
- **Not an OCR or consumption pipeline.** It never touches original files.
- **Not a storage backend.** It has no copy of your archive.
- **Not a replacement for Paperless-ngx.** Paperless-ngx remains the *sole
  source of truth*. If PaperWrench and Paperless disagree, Paperless is right.

PaperWrench's own database contains only its own working state: job history,
what it changed, and what the value was before it changed it. Delete it and
your library is untouched.

## Safety model

M5 exposes immediate, explicit single-document edits in the Inspector.

- **Read before write.** The document is re-read under a per-document in-process
  lock. A stale revision produces a non-retryable conflict without a PATCH.
- **Complete custom-field merge.** The client rejects arbitrary payload keys and
  partial replacement arrays. It preserves unrelated values from the fresh read.
- **External concurrency is not atomic.** Paperless 3.1.2 ignores the tested
  conditional headers. Another REST client, the Paperless UI or a consumer can
  change the document between our read and write, and that change can be lost.
  Pause other writers. Custom-field saves require explicit acknowledgement of
  this residual risk; it is not a guarantee that other writers are paused.
- **Actual values are shown.** Each save returns before, intended and actual
  stored values, including Paperless normalization. Edits and bulk Jobs are
  recorded before they are sent. Confirmed writes can be restored after a preview;
  a document's history lists only changes made through PaperWrench.
- **No automatic write retries.** After an uncertain outcome, reload and inspect
  before deciding whether to make another edit.
- **The token stays in the backend.** Local accounts store it encrypted
  with a separate operator key. It is never logged or returned to the browser.
  See [how to set the accounts key](docs/deployment.md#accounts-key).
  Paperless permissions remain authoritative.

See [ADR-0012](docs/decisions/0012-inspector-coordinated-writes-and-external-race.md)
for the concurrency contract and its limitations. M8 adds explicitly confirmed
bulk Jobs, exact durable targets and paginated History. PATCHes are followed by
a GET; uncertain outcomes stay **AMBIGUOUS**, without invented write provenance
or automatic replay. Restart requires explicit resume of unsent targets.
See [ADR-0014](docs/decisions/0014-durable-jobs-and-write-provenance.md).

## Status

See the [latest GitHub Release](https://github.com/flowent59/PaperWrench/releases/latest)
for the current version; the reference Compose files pin that version. Releases since the 0.1.0 MVP added
per-user local accounts with encrypted credentials, English/French UI,
dynamic collections and saved displays, analytics, selected-document
rollback, and scheduled reusable rules. See the [changelog](CHANGELOG.md),
[installation/upgrade/backup guide](docs/deployment.md) and
[release process](docs/releasing.md). The [0.1.0 release overview](docs/releases/0.1.0.md)
and [M13 verification](docs/m13-verification.md) are historical records.

Image vulnerability reviews and their current status are recorded in the
[image security policy](docs/security-image-policy.md) and
[audit guide](docs/image-security-ci.md). Read them before a new deployment.

The original MVP was verified with Paperless-ngx 3.2.1 in its recorded CI run.
The menu follows what people come to do: find documents, keep them in collections,
edit them, check them, automate, and look back at the history. Documents are chosen
the same way everywhere, by typing or with buttons, see
[Choosing documents](docs/filter-workflows.md).
**Analyses** keeps charts and dashboards of any amount over time, points out unusual
amounts, and prepares a yearly statement with its documents, see [Analyses](docs/analytics.md).
**Edit** starts from an action, shows before and after on real documents, then checks
every document without writing to Paperless. **Yes, change them** atomically creates a
durable Job from the reviewed targets. History shows progress, conflicts, errors,
ambiguous outcomes and before/intended/verified written values. Concurrency defaults
to 4 (maximum 16); losing the runtime lock stops new Job sends. **Undo the changes**
shows what goes back before you confirm: changed values conflict, uncertain writes are
never automatically restored. A change can be paused,
resumed or stopped; stopping keeps what was already written.
The external GET/PATCH race remains; pause other writers. Inspector edits are
recorded in the document's history and can be restored.
**Reading a value in the document** finds a reference, date, amount or period from titles or existing
OCR text and fills empty fields through the same preview and Jobs. See
[Extraction](docs/extraction.md).
**With a spreadsheet** exports values to correct in Excel or LibreOffice and imports them
through the same preview and Jobs. See [CSV corrections](docs/csv-corrections.md).
**AI suggestions**, off by default, proposes values for empty custom fields with a
local Ollama or another provider you connect in Settings. See
[AI suggestions](docs/ai-suggestions.md).
**Organization** proposes the document types, tags and fields you need, from your documents
or from a ready-made base, and creates those you keep. See
[Organization](docs/organization.md).
**File my documents** then proposes the type, a tag and field values of each document with
these names, for you to review. See [Filing documents](docs/filing.md).
**Connected assistant**, closed until you create a key, lets an assistant such as Claude Code
consult Paperless and leave proposals for you to review (MCP). See
[Connected assistant](docs/assistants.md).
See [docs/roadmap.md](docs/roadmap.md), [preview API](docs/preview-api.md) and
[Job API](docs/job-api.md) and [rollback API](docs/rollback-api.md).

## Quick start

Requires an existing Paperless-ngx Docker stack. Each user opens **My Profile**
from their Paperless user menu, creates or regenerates their **API Auth Token**,
then signs in to PaperWrench with that individual token. This local-network
setup needs no domain, TLS certificate or reverse proxy.

```bash
git clone https://github.com/flowent59/PaperWrench.git
cd PaperWrench
PAPERLESS_DOCKER_NETWORK=paperless_default docker compose -f docker-compose.paperless.yml pull
PAPERLESS_DOCKER_NETWORK=paperless_default docker compose -f docker-compose.paperless.yml up -d
```

Replace `paperless_default` with the Docker network used by your Paperless
service. Open `http://IP_DU_SERVEUR:8000` (or set `PAPERWRENCH_HTTP_PORT`).
For a differently named Paperless service, set `PAPERLESS_SERVICE` too.
See the [installation and migration guide](docs/deployment.md) for exact steps,
session settings, permission behavior and troubleshooting. The guide also gives
the local-build override for a reviewed checkout.

For "View in Paperless" links, set `PAPERWRENCH_PAPERLESS_PUBLIC_URL` to the address
you type in a browser to open Paperless. `PAPERLESS_URL` is not used for this.

See [Threat model](#threat-model) before making the port reachable beyond a
trusted LAN.

## Development

```bash
make install          # backend venv + frontend deps
make check            # lint, typecheck and tests, exactly as CI runs them
make dev-backend      # API on :8000
make dev-frontend     # Vite dev server on :5173
```

Never develop against your real library. A disposable Paperless-ngx sandbox
using the latest stable image is one command away:

```bash
make dev-paperless-up     # pull and start Paperless-ngx latest on :8010
make dev-paperless-seed   # reference dataset, French metadata included
```

Full instructions in [docs/development.md](docs/development.md).

## Threat model

Read this before deciding where to run PaperWrench.

PaperWrench authenticates each user by validating their own Paperless API token.
The resulting session is held in an `HttpOnly`, `SameSite=Strict` cookie and
state-changing requests require a per-session CSRF token. On a trusted HTTP-only
LAN the token is still encrypted in transit by neither application; use HTTPS
when the network is not fully trusted.

What this means concretely:

- **Do not expose PaperWrench over plaintext internet.** Put it behind HTTPS,
  restrict direct backend access, and forward the original scheme correctly.
- **The token is as powerful as the user it belongs to.** Create a dedicated
  Paperless user with only the permissions you are willing to delegate, rather
  than using an administrator token.
- **Back up your Paperless library.** Immediate Inspector edits have no durable
  rollback. `/data` holds Job history and write provenance; eligible Job writes
  have a guarded rollback workflow, subject to conflict and ambiguity checks.
- **Keep TLS verification on for HTTPS connections.**
  `PAPERWRENCH_PAPERLESS_VERIFY_SSL=false` exists for self-signed certificates
  on a LAN, and it removes protection against an active network attacker.

What PaperWrench does *not* do: after login it never sends your token back to the
browser, never writes it unencrypted to its database, never includes it in logs (log output is scrubbed at
the logging layer, not at each call site), and never contacts any third-party
service unless an administrator connects an [AI](docs/ai-suggestions.md).
There is no telemetry.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | System design and component boundaries |
| [docs/architecture-review.md](docs/architecture-review.md) | The full pre-implementation review |
| [docs/paperless-api.md](docs/paperless-api.md) | Verified Paperless-ngx API behaviour and hazards |
| [docs/development.md](docs/development.md) | Local setup and workflow |
| [docs/roadmap.md](docs/roadmap.md) | Milestones M0-M13 |
| [docs/decisions/](docs/decisions/) | Architecture Decision Records |

## Contributing

Issues and pull requests are welcome. Please run `make check` before opening a
pull request; CI additionally runs guarded live/browser, migration and Docker gates.
UI changes must update the complete English and French catalogues. See the
[translation contribution guide](docs/i18n.md) for the JSON layout, placeholders,
plural forms, adding a locale, and the community review workflow.

Given what this tool does, changes to the write path are held to a higher
standard: a pull request that can modify documents must come with tests
covering conflict detection and custom-field preservation.

## License

[GPL-3.0-or-later](LICENSE). Copyright (C) 2026 PaperWrench contributors.

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version. It is distributed in the hope that it will be useful, but **WITHOUT
ANY WARRANTY**; without even the implied warranty of MERCHANTABILITY or FITNESS
FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
