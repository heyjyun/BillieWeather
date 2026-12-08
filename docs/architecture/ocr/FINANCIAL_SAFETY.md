# Financial safety layer (OCR Stage H2)

Code: `packages/finance-core/src/docintel/safety/`. Tests and evaluation: `packages/finance-core/test/docintel/safety/`.
Results: `tools/ocr-bench/results/h2-*.json`. Report (Chinese): `docs/progress/OCR_STAGE_H2_REPORT_zh.md`.

H1 (`docintel/`, see [DOCUMENT_INTELLIGENCE.md](DOCUMENT_INTELLIGENCE.md)) turns recognition output into a
`FinancialDocument` and marks which values its arithmetic proves. H2 answers a different question: how far can each
value be trusted, and what should the system do with it. H2 never changes the H1 document and never authorises a ledger
write: every assessment carries `ledgerWriteAuthorized: false`, as a literal type.

## The idea: what arithmetic cannot see

A statement that reconciles can still be wrong. The identities H1 checks (previous balance + amount = balance;
opening + net = closing) stay true under seven transformations, and each is a real way to be wrong:

| Symmetry | What changes while the sums still hold | What breaks it (evidence that is not arithmetic) |
| --- | --- | --- |
| `sign_frame` | every amount negated: a card's amount owed read as a bank balance | debit/credit headers, explicit signs, card wording, descriptions that name a direction |
| `scale` | everything times 10^k: a lost decimal mark | the minor unit printed on every amount; no decimal ambiguity |
| `currency` | the unit relabelled | an ISO code or currency label on the page, or the person's choice. The book currency as a default is not evidence |
| `row_association` | an amount moved to another row's date and description | row geometry; no unexplained dates |
| `ends` | leading or trailing rows dropped | opening and closing balances that anchor the first and last row |
| `compensation` | several amounts changed under one sum | each amount having its own balance link |
| `duplication` | a row counted twice, or two real rows taken for one | each identical row having moved the balance separately |

A value is a verified candidate only when every symmetry that could change it is broken by evidence on the page.

## What is computed

- **Witnesses** (`chainWitnesses`). The balance chain is walked again from the values alone. Each amount is
  `individual` (its own balance link pins it), `joint` (only a sum over several amounts holds: a checksum that catches
  one misread and no cancelling pair), `unanchored` or `broken`. A card statement's running figure is the amount owed,
  so the walk tries both orientations and uses one for the whole document.
- **Date witnesses** (`dateWitnesses`). Nothing checks a date the way a balance checks an amount. Its place in the
  sequence bounds it between its neighbours or the printed period; `slackDays` is the largest date error nothing on the
  page would show. A date between two equal neighbours is pinned; one that breaks the order, or is bounded on one side
  only, is weak.
- **Residual** (`residualOf`). Money-shaped and date-shaped tokens in the transaction area that no field uses. Restated
  balances, subtotals and foreign originals are accounted for; the rest is unexplained and counts against the reading.
- **Distribution flags** (`distributionFlags`). Named rules, not a model: wording of unsupported kinds (payslip,
  securities, utility bill, loan schedule, tax notice, insurance schedule), unknown or contested type, unvalidated
  script, no known financial term, degraded recognition, many incomplete rows, uncertain pages, unexplained money
  columns. A hard flag caps every decision at review; an unsupported kind makes the document `unsupported_document`.
- **Repair proposals** (`repairSpans`). For a failing sum with difference d, every single edit that removes d: a sign
  flip, another reading of the printed text, removing a duplicated row, adding an unused printed amount. Linear search,
  no pairs of edits (two edits explain any difference). Exactly one fitting edit with non-arithmetic support is a
  suggested correction; several are reported as conflicting and nothing is proposed. Proposals are never applied.
- **Second reader**. On receipts the legacy `parseReceiptText` reads the same page. Agreement is weak support;
  disagreement is a conflict. The legacy parser is not replaced.

## Grades, observations, and what is not a number

Three kinds of statement are kept apart:

- A **grade** (`established`, `supported`, `weak`, `absent`, `contradicted`) is an ordinal judgement from named
  evidence, marked `deterministic` or `heuristic`. It is not a probability.
- An **observation** is an error frequency measured on a labelled data set, with its sample size and a one-sided 95 %
  Clopper-Pearson upper bound. It describes that data set.
- **Unresolved** means the evidence is not on the page. No number is produced for it.

Recognition confidence from the engine is used only as a flag (a row the engine marked low is not verified), never as
a probability. `strength` is a heuristic ordering for risk-coverage curves; the evaluation shows it is not calibrated
across document types, and no decision uses it.

## Decisions

Per critical field (amount, direction, date, currency, identity), then per transaction as the worst of them, then per
document and batch: `verified_candidate`, `suggested_correction`, `review_required`, `insufficient_evidence`,
`conflicting_evidence`, `unsupported_document`, `rejected`. An optional field never lifts a critical one. A document is
verified only if every unit is, nothing is unexplained, and both ends are anchored. A batch also fails on transactions
that appear in two of its documents. Over `MAX_ASSESSED_ROWS` (5000) the result is the safe fallback: review.

`SafetyPolicy` names each requirement so its cost can be measured; `POLICY_LADDER` runs from the strictest to
arithmetic alone. `STRICT_POLICY` is the default. No policy authorises a ledger write.

## Evaluation data, and who has seen what

| Set | What | Role |
| --- | --- | --- |
| regression | H1 dev (408) and held-out (309) | known and tuned on; a regression check, not evidence of safety |
| calibration | the same 30 families, fresh seeds | observes error frequency per tier on new content, known layouts |
| adversarial | 694 mutations of clean statements H1 reads exactly | each mutation targets one symmetry |
| blind | `blind-1`: 16 new families, 381 cases, seed base 5,000,000 | written by an agent that did not read the implementation |

The implementation and policy were frozen at commit `d3c6954b` and the blind set was run once; the original result is
`h2-blind-d3c6954b.json`. Before the freeze the implementer had read the blind family list and the shared type
contract (not the generators or the data), and changed nothing in `src/docintel` afterwards.

Run: `cd clients/universal && H2_BENCH=known H2_BENCH_WRITE=1 npx vitest run ../../packages/finance-core/test/docintel/safety/bench.test.ts`
(`H2_BENCH=blind H2_BENCH_TAG=<commit>` for the blind split).

## Limits

- All data is synthetic recognition output. No image, no real statement, no real OCR engine was involved. Zero observed
  errors on a finite synthetic set is not zero risk; the upper bounds say how much the sample can exclude.
- A date misread that stays in order cannot be seen (measured: 50 of 586 verified units under that mutation). The
  `strict-dates-pinned` policy closes it at the cost of nearly all coverage.
- Card statements without a running balance have only a joint witness, so the strict policy verifies none of their rows.
- On unseen layouts coverage is low because H1 reads few rows right; that is layout work (H3), not a safety change.
- Word lists are the most fragile evidence here; they confirm or contradict, and their absence proves nothing.

## Shadow mode

`shadowFinancialSafety` (exported from `@billie/finance-core`) and
`clients/universal/src/services/ocr/shadowSafety.ts` (returns null outside a Development build) produce a report beside
the existing flow: decisions, reasons, proposals, and the legacy parser's total, date and currency compared with H1's.
Nothing in the product calls it yet. The review form, the legacy parser and the commit gates are unchanged.
