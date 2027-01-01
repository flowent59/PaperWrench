# Filing documents

**File my documents** reads documents with an AI and proposes their type, a tag and the
values of the fields you choose, with the names that Paperless already has. When none
fits, it proposes the missing one. It creates and writes nothing before you confirm. Open it from **Check ›
Organization**. Design: [ADR-0038](decisions/0038-file-documents-with-existing-names.md).

It needs an AI, local or not: see [AI suggestions](ai-suggestions.md#configuration). To
decide on the names first, see [Organization](organization.md).

## Steps

1. Choose the documents. Those without a type are chosen for you.
2. Choose what to fill in: the type, the tags, up to ten fields.
3. Look at an example of the texts, then start reading. Documents are read one by one
   while the page is open. Pause, leave and come back: what was read is not read again.
4. Review. Each proposal shows the words of the document it comes from. Correct it,
   untick it, or leave the whole document out. You can do this before the reading ends.
5. Look at the result, then confirm. It becomes an ordinary action in **History**, which
   can be undone.

A document is **to check** when the AI found nothing certain enough. You can still choose
for it yourself. A document that could not be read can be read again.

## Names that are missing

The AI also says what it would call each document, and which information is worth a field.
When no existing type or tag suits, this gives the missing names. When the reading pauses
or ends, the page lists them with the number of documents and a few examples. Close
spellings count as one name.

Rename, untick, then confirm. The names are created in Paperless and proposed to the
documents that called for them, for you to review as usual. Nothing is read again, except
to find the value of a new field, and then only in these documents.

- Fields, and names seen in one document only, are folded and never ticked in advance.
- To use a name you already have instead, type it: it is not created twice.
- New fields are only looked for in documents without a fitting type or tag. To decide on
  names for the whole library before filing, use [Organization](organization.md).

## What it changes

Only what is empty, and tags are added, never removed. Under **Advanced settings**, you
can also ask for replacements of what is already filled in. A document that someone fills
in meanwhile is not overwritten.

One round holds up to 5,000 documents, and each person has one round at a time. It is
forgotten when you drop it, or 30 days after the last use.

## What makes a proposal certain

- The words it rests on are really in the document.
- The AI is also asked, without the list, what it would call the document. A type or a tag
  is proposed when the document states it or when both answers go together. Only the 100
  most used types and tags are offered.
- The value of a field can be read in those words.

## Results with a small local model

Measured on 2027-01-01 with Gemma 3 (4B, Q4) in Ollama, on four processor cores without a
graphics card. 30 short invented French documents, 10 types and 13 tags to choose from, three
documents that fit no type.

| | Right | Wrong | Left empty although there was an answer |
| --- | --- | --- | --- |
| Type (30 documents) | 26 | 1 | 3 |
| Tag | 12 | 2 | 12 |
| Amount | 20 | 1 | 2 |
| Reference | 12 | 1 | 2 |

What is left empty usually comes back as a missing name: "Electricity" when Paperless has
"Energy". Type the name you already have to use it for all these documents at once.

With only three types in Paperless, "Invoice", "Contract" and "Statement of shifts", the same
model gave 4 wrong types out of 30. The missing names were mostly good ones: "Quote",
"Payslip", "Prescription", "Health", "Vehicle" and "Insurance" among others. Fields are the
weakest part, with several names for the same amount, so choose one or two.

One document took 15 to 25 seconds.

The time depends mostly on the computer: with a graphics card, expect a few seconds. A
larger model makes fewer mistakes. The passage shown next to each proposal is there to
catch the rest.

## Large libraries

The daily limit, 100 documents by default, protects from a surprise bill. With a local
model there is no bill: raise it in **Settings › Artificial intelligence › Advanced
settings**. A document counts once, even though it is asked two questions.
