# Filing documents

**File my documents** reads documents with an AI and proposes their type, a tag and the
values of the fields you choose, only with names that Paperless already has. It never
creates a name, and writes nothing before you confirm. Open it from **Check ›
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

## What it changes

Only what is empty, and tags are added, never removed. Under **Advanced settings**, you
can also ask for replacements of what is already filled in. A document that someone fills
in meanwhile is not overwritten.

One round holds up to 5,000 documents, and each person has one round at a time. It is
forgotten when you drop it, or 30 days after the last use.

## What makes a proposal certain

- The words it rests on are really in the document.
- A type or a tag is asked twice, with the names in the opposite order. When the two
  answers differ, nothing is proposed. Only the 100 most used types and tags are offered.
- The value of a field can be read in those words.

## Results with a small local model

Measured on 2027-01-01 with Gemma 3 (4B, Q4) in Ollama, on four processor cores without a
graphics card. 30 short invented French documents, 10 types and 13 tags to choose from, three
documents that fit no type.

| | Right | Wrong | Left empty although there was an answer |
| --- | --- | --- | --- |
| Type (30 documents) | 25 | 1 | 4 |
| Tag | 12 | 7 | 15 |
| Amount | 20 | 1 | 2 |
| Reference | 12 | 1 | 2 |

Types and values are a good start. **Tags are not reliable with a model this small**: one in
three is wrong. Look at them closely, or untick tags before the reading.

One document took 20 to 30 seconds.

The time depends mostly on the computer: with a graphics card, expect a few seconds. A
larger model makes fewer mistakes. The passage shown next to each proposal is there to
catch the rest.

## Large libraries

The daily limit, 100 documents by default, protects from a surprise bill. With a local
model there is no bill: raise it in **Settings › Artificial intelligence › Advanced
settings**. A document counts once, even though it is asked about twice.
