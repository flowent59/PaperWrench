# Organization

**Check › Organization** helps to decide which document types, tags and custom fields
Paperless should have. It creates the names you keep. It does not change any document: that is
[the next step](filing.md).
Design: [ADR-0035](decisions/0035-organization-assistant.md).

## From your documents

This needs an AI, local or not: see [AI suggestions](ai-suggestions.md#configuration).

1. PaperWrench chooses up to 60 varied documents that have text. Nothing is sent yet.
2. Read the texts that would be sent, then press the button that sends them. Documents
   are read one by one. You can stop, continue, or ask for a proposal with what was read.
3. Rename, remove or add names. Each one says in how many documents it was seen. What
   Paperless already has is recognized.
4. Create the names, after one confirmation.

Each document and the final proposal count towards the daily limit. Stay on the page while
it reads. The proposal itself is kept when you leave.

## From a ready-made base

Tick what you file, such as home, bank or health. The list opens in the same screen. No
AI is involved.

## What to know

- A small local model makes mistakes and can miss a synonym. The review is there for this.
- With ten documents read or more, a name seen in only one of them is left out.
- Only a sample is read. Names that later documents call for are proposed while
  [filing](filing.md#names-that-are-missing).
- New types and tags are not assigned automatically by Paperless.
- Your Paperless account needs the right to add types, tags or fields. What it may not
  create is listed and stays in the proposal.
- To merge names that already exist twice, use **Duplicate names**.
