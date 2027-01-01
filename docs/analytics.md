# Analyses

**Analyses** answers questions about the values of documents: how a premium moved,
what was earned each month, where the money goes. It has three tabs: charts, amounts
to check, and a yearly statement. Home keeps the general figures of the library.

Nothing is written to Paperless, and no value or title is kept. PaperWrench saves the
question; the figures are worked out again from the documents each person can see.

## Charts

A chart reads one to four sources. A source is made of documents, a number or amount
field (or nothing, to count documents), and what gives the period.

- **Period**: the date of the document by default. Another date, a date field, or a
  text such as « Avril 2026 », read exactly as for
  [expected documents](expectations.md#the-period-of-a-document). Nothing is guessed.
- **Calculation**: sum, average, latest, lowest, highest or count, per month, quarter or year.
- **Range**: last 12 months, this year, one year, two dates, or everything. Periods are whole.
- **Shape**: bars, line, one big number, or the share of each correspondent or type.
- **Further**: years on top of each other (the latest 8), a second set of documents with
  the difference, one value divided by another, a running total that starts again each
  year, and a level to compare with.

Amounts in different currencies, or a number and an amount, are never added together
nor drawn on the same axis: each has its own drawing. A period without any value is a
gap, not zero. A current year is compared with the same days of the year before.

Each figure opens the documents behind it. Those left out are counted by reason:
no value, value not understood, nothing to divide by, period not understood, outside
the period. Counted documents and documents left out always add up to the selection.

Spreadsheets are made in the browser from the figures on screen, as CSV. In French they
use `;` and a decimal comma. A text that starts like a formula is neutralized.

A dashboard shows up to 24 saved charts. A chart split by correspondent or type names
the seven largest and adds the others together.

## To check

Three lists, never presented as errors. Each can be set aside, and comes back only when
what it reports changes.

- **Dates coming up**, for the date fields chosen in the settings.
- **Unusual amounts** of the last 12 months, compared with the 5 to 12 earlier documents
  that share correspondent, type, field and currency. The usual amount is the middle one.
  An amount is listed when it is more than 1.5 times the usual one and 20 % above the
  highest, or less than half and 20 % below the lowest. Nothing is listed when more than
  one of the earlier amounts is itself outside those bounds, as with shop receipts.
  In the test of 3,000 ordinary documents (stable, seasonal, credited, with a new
  price, and random receipts), 2 are listed for nothing.
- **Amounts that come back** each month, quarter or year: total over one year, latest
  change of price, and whether they seem to have stopped. Payees covered by an
  expectation are not reported as stopped: **Missing documents** does that.

## Yearly statement

A statement is a list of lines, each with its documents, its value and its calculation.
It is set up once and opened for any year. Every line shows its total per currency, the
difference with the year before, and its documents. A total is marked as possibly
incomplete when documents have no readable value or period, or when an
[expectation](expectations.md) on the same documents misses a period of that year.

Print it, save it as PDF from the browser, or download every line with its documents.
The totals are only as good as the values in Paperless: check them before using them.

## Speed and limits

Documents are read from Paperless once per person and selection, then reused for one
minute, so the charts of a dashboard share a reading. **Calculate again** reads them anew.
Measured on 2027-01-01 with Paperless-ngx 3.6.3 and 5,153 documents on one machine:
about 3 seconds for the first figure, 0.1 second for the next ones.

A chart has at most 600 periods: a date typed in the wrong century is refused with an
explanation rather than drawn.

Design: [ADR-0037](decisions/0037-analyses-keep-questions-only.md).
