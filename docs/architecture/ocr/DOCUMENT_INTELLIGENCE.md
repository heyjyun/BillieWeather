# Financial document intelligence (OCR Stage H1)

Status: implemented on branch `ocr-stage-h1`, **not wired into any product flow**. Nothing in Development or
Production calls it yet. Measurements: [docs/progress/OCR_STAGE_H1_REPORT_zh.md](../../progress/OCR_STAGE_H1_REPORT_zh.md).

## What it is

A layer between OCR output and the import pipeline. It takes an `OcrResult` (text lines with boxes, from Apple
Vision or PP-OCRv6; the engines are untouched) and returns a `FinancialDocument`: what kind of document this is,
the values on it, how each value was read, what proves it, and which values a person has to look at.

It is pure TypeScript in `packages/finance-core/src/docintel/`, has no dependencies, makes no network calls and
uses no model. Measured on the development corpus: about 3 ms per document on average, under 9 ms at the 95th percentile.

```
image/PDF ─► OCR engine (unchanged) ─► OcrResult ─► analyzeFinancialDocument ─► FinancialDocument
                                                                                  │
                                              statementToSourceTable (bridge.ts) ─┴─► SourceTable ─► normalizeTable ─► reconcile (existing)
```

## The rule everything follows

A value is accepted without a person only when the document itself proves it: a running balance that adds up
through the row, a receipt whose subtotal, tax, tip and discount make the total, a payment equal to the total.
A value that was merely read is passed on for review, with the text it was read from. A value is never invented:
when arithmetic implies an amount the page does not show, the implied number is reported in the issue, not written
into the field.

Field status says which of these applies:

| status | meaning | accepted without review |
| --- | --- | --- |
| `proven` | read as printed, and an identity on the document holds with it | yes |
| `repaired` | an OCR look-alike was corrected, and only the corrected reading satisfies an identity | only with `acceptRepairs` (off by default) |
| `read` | read as printed, nothing tests it | no |
| `ambiguous` | two readings both satisfy what can be tested | no |
| `conflict` | an identity that could be tested fails | no |
| `missing` | not found | no |

## Modules

| file | role |
| --- | --- |
| `ir.ts` | The intermediate representation: `Segment` (text, box, engine, confidence), `VisualRow`, `FinPage`, `Field<T>` (value, status, alternatives, evidence, provenance, edits, confidence), `TransactionRecord`, `StatementUnderstanding`, `ReceiptUnderstanding`, `FinancialDocument`, issue and constraint codes. |
| `lexical.ts` | Candidate readings. `amountReadings` returns every reading of a token as an amount with an edit cost: literal, look-alike letters folded to digits (O→0, l→1, S→5, B→8 …), a currency sign read as a letter, a dash read as a tilde, a lost or swapped decimal mark, a thousands blank. `dateReadings` does the same for dates and says when the day/month order is not proven. The printed text is always kept. |
| `layout.ts` | Segments and visual rows from engine lines: residual skew (neighbour direction, then projection profile), row clustering, splitting cells an engine merged (date + description + amount in one line), rejoining cells an engine split (a thousands blank, a decimal tail, a year). |
| `constraints.ts` | Two solvers. `solveChain`: a shortest path over the candidate readings of every row's amount and balance, where a link that satisfies `previous balance + amount = balance` is free, a break costs more than any single repair, and rows without a printed balance carry the balance forward. `solveReceipt`: every combination of candidate readings of total, subtotal, tax, tip, discount, scored against the ways a receipt adds up, with items and tender as further identities. Both report an ambiguity when a second solution is as good. |
| `statement.ts` | Statements without templates: the date column, numeric columns by right edge, header words when there are any, records with wrapped and cross-page descriptions, opening and closing balances, and **column roles decided by arithmetic** — every assignment of {amount, debit, credit, balance, other} to the numeric columns and every sign convention is scored against the balance chain; header words are evidence, not a requirement. |
| `receipt.ts` | Receipts and invoices: the role of each labelled amount, the solver, invoice number and due date; `understandList` for transaction lists without a table (app screenshots). |
| `analyze.ts` | The entry point: currency (ISO code, symbol, printed precision, device currency only as a labelled fallback), decimal mark, document type by what was found, acceptance. |
| `bridge.ts` | `statementToSourceTable`: an understood statement as the `SourceTable` the existing pipeline consumes. Values that are not literal readings arrive below the existing review line with the recognized text beside them. |

## Decisions that are not obvious

**The sign frame is wording, not arithmetic.** A balance chain holds equally for a bank account and for a card's
amount owed: negate every number and every identity still holds. So a chain proves the amounts and their relative
direction, never which way money moved for the account holder. With card wording the page is read as a card
(charges are money out, balances are what is owed). With one signed column of mostly unmarked positives and no card
wording, the direction is `direction_unproven` and goes to a person.

**A chain proves amounts, not the row they belong to.** On a skewed page an amount can share a visual row with the
next transaction's date and the arithmetic still holds. Row assignment therefore has its own safeguards: de-skew
before clustering, and an undated row with text and amounts in the table's columns is a transaction whose date is
missing, never a wrapped description.

**A payment that contradicts the total is a conflict.** A total proven by subtotal + tax is still not the total
when the card was charged a different amount further down (a tip line this reader did not recognise). Cash with
printed change is explained; anything else is held.

**Completeness is only provable from the ends.** A row missing from the middle breaks the chain. A row missing
before the first or after the last printed row is detectable only when the opening or closing balance is printed.

**Confidence is not used to accept.** Engine confidences are uncalibrated (decision D-12 in `DECISIONS.md`). Low
confidence can hold a value back; high confidence never proves one.

## Alternatives considered and rejected

| alternative | why not |
| --- | --- |
| Per-bank or per-merchant templates | The brief excludes them; they fail on the first unknown layout and cost maintenance per institution. Column roles from arithmetic need no template and no header. |
| A local layout model (LayoutLM-class, table-structure networks) | Adds a model download, a runtime and hundreds of milliseconds per page to solve a problem the 408-case corpus shows is mostly solvable from geometry and arithmetic in 2 ms. No measurement justified it. Worth revisiting only for documents where geometry fails (photographed, curled pages — a Stage F/H2 engine concern). |
| A language model reading the OCR text | Not local-first unless a multi-gigabyte model ships; output is not reproducible; and a model that returns a plausible number is exactly the silent-incorrect failure this stage exists to prevent. See the optional design below. |
| Global optimisation (ILP) over the whole statement | The chain is a path problem; dynamic programming solves it exactly in linear time. An ILP solver would be a dependency for no gain. |
| Accepting the best repair by edit cost alone | A cheap repair is still a guess. Repairs are accepted only when an identity holds with them and with no rival, and even then only with `acceptRepairs`. |
| Calibrating engine confidence into a probability of correctness | That is the confidence/correction engine, explicitly Stage H2. |
| Using header words as the source of column roles (the existing `proposeMapping`) | Kept as evidence. As the only source it returns "mapping needed" on headerless or unknown-language statements — 17.7 % row recall on the development corpus. |

## Optional external AI (documented only, not implemented, not enabled)

Nothing in this stage sends document content anywhere. If the owner later wants an AI assist, the place for it is
narrow and the engine already has the seams:

- **Where:** only for fields whose status is `ambiguous`, `conflict` or `missing` after the deterministic pass,
  and only to *propose an additional candidate reading or a label* (e.g. "this line is a service charge").
- **How it stays safe:** a proposal enters as one more candidate with a cost. It is accepted only if the same
  identities hold with it; otherwise it is shown as a suggestion in review. The model can never mark a field
  `proven`.
- **What would be sent:** the text of the rows concerned, not the image and not the whole document; never before
  an explicit per-user opt-in; Custom AI Connections stay exclusive to the Mac Dev app (CLAUDE.md), so a public
  build would use the server-side AI under the existing policy.
- **Not done here:** no client, no prompt, no setting, no call. This needs an owner decision (see the report's
  decision table).

## Using it

```ts
// The package index (`@billie/finance-core`) does not export this module yet: adding that export is part of wiring it in.
import { analyzeFinancialDocument, statementToSourceTable } from "packages/finance-core/src/docintel";

const document = analyzeFinancialDocument(ocrResult, { today: "2026-12-08", deviceCurrency: "USD" });
document.docType;                    // "bank_statement" | "card_statement" | "receipt" | "invoice" | "transaction_screenshot" | "unknown"
document.accept;                     // true only when nothing on the document needs a person
document.statement?.transactions[0].amount; // { value, status, alternatives, evidence, provenance, edits, confidence }
```

Options: `currency`, `decimal`, `dateOrder`, `docTypeHint` (what the person already told the app), `expectedPages`,
`acceptRepairs`.

## Tests and benchmark

- `packages/finance-core/test/docintel/`: unit tests of the readings and the solvers, a replay of the ten real
  PP-OCRv6 statements committed in Stage F, the bridge through `normalizeTable` and `reconcile`, and
  `corpus-safety.test.ts`, which fails if any accepted value on the development corpus is wrong.
- `test/docintel/corpus/`: a deterministic synthetic corpus — simulated engine output with exact truth, a
  development split and a held-out split with different layouts and wording.
- `test/docintel/bench/`: the scorer (definitions in `score.ts`, usage in `bench/README.md`). Results are written
  to `tools/ocr-bench/results/h1-*.json`.

## What belongs to Stage H2, not here

Calibrated confidence, a correction engine that learns from review decisions, per-merchant or per-institution
memory, multi-engine fusion, wiring into `createOcrDraft` and the review UI, and any AI assist.
