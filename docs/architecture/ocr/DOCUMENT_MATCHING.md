# OCR Stage H8: document to ledger matching

Code: `packages/finance-core/src/docintel/matching/`. Tests and synthetic evaluation: `packages/finance-core/test/docintel/matching/`.
Results: `tools/ocr-bench/results/h8-matching.json`.

## Model

`matchDocument(document, assessment | null, ledger, options)` is pure and deterministic. It returns
`{ suggestions, skipped, autoActionAuthorized: false }`. Every `MatchSuggestion` carries `autoActionAuthorized: false`
(a literal type). Nothing in the module attaches, creates, merges or deletes; a person or the existing review gates decide.

A suggestion has a `kind`, a `level`, and candidates (ledger transaction ids with named score components: `amount_equal`,
`date_gap_days`, `currency_equal`, `description_overlap`, `pending`, `via_foreign_amount`, `parts`, `reasons`).

| Kind | Meaning |
| --- | --- |
| `receipt_payment` | receipt -> transaction (delegates to `matchReceipt` in `receipt/match.ts`; types adapted, logic not duplicated) |
| `invoice_payment` | invoice -> one payment or an instalment set |
| `already_recorded` | statement row with one fitting ledger entry |
| `statement_row` | statement row whose group of rows/entries cannot be separated (ambiguous) |
| `missing_in_ledger` | statement row with no fitting entry: level `none`, a prompt to review, never a creation |
| `possible_duplicate` | one row, several identical ledger entries: reported, never merged |
| `refund` | a credit linked to the earlier purchase it mirrors |

Levels: `exact`, `probable`, `ambiguous`, `none`, as in `matchReceipt`. `exact` is never returned when two candidates fit
equally. Output is sorted by document ref, then kind; candidates by score, then ids.

## Rules

- Receipts: `matchReceipt` decides (posting window, merchant identity, tip tolerance, rivals). Tip tolerance and splits
  are not used across currencies.
- Invoices: bounded subset sum over payments in the window (invoice date minus 1 day to the later of date and due date plus
  30 days, same business). At most 4 parts and 12 candidates (the rest are dropped and the level is capped, reason
  `candidate_cap_reached`). One fitting single payment at the same business within 14 days may be `exact`; instalment sets are at
  most `probable`; more than one fitting set is `ambiguous`.
- Statement rows: rows and the entries that could be them (equal amount and currency, date within 3 days of either printed
  date, description not clearly another business) form groups. Equal counts that descriptions separate: `exact`; equal
  counts separated only by date: `probable`; anything else: `ambiguous`. A single row and entry whose descriptions do not
  corroborate: `probable`.
- Refunds: opposite sign, equal magnitude, same currency, later date (default 120 days), same business. At most `probable`;
  `ambiguous` when several purchases fit.
- Cross-currency: a match needs a printed pair, either on the ledger entry (`foreignAmountMinor/foreignCurrency`) or on the
  document (`options.printedConversions`). No rate is ever computed or assumed. Such matches are at most `probable`.
  Otherwise level `none` with reason `currency_differs_no_printed_conversion`.
- Pending: a pending entry with a posted twin (same account, currency, amount, posted 0 to 7 days later) is set aside and
  the posted entry is matched. A pending entry on its own may match at most `probable`.
- H2 assessment: a record, receipt or invoice whose decision is not `verified_candidate` yields at most `probable`. An
  amount with `conflicting_evidence`, `insufficient_evidence`, `rejected` or an unsupported document yields no suggestion;
  it is listed in `skipped` with the reason. Without an assessment, a field that is ambiguous, repaired or edited caps the level
  and a missing or conflicting field skips. A statement row's currency is `record.currency?.value ?? document.currency.value`;
  null skips the row.

## Never automated

Attaching a document, creating a transaction (including for `missing_in_ledger`), merging or deleting duplicates, choosing
between ambiguous candidates, applying an exchange rate, and treating a pending entry as settled.

## Boundary

This module is client-side TypeScript analysis. The Rails reconciler and server-side matching/reconciliation are shared
territory owned by other campaigns (see `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md`) and are not touched. `receipt/match.ts`
is reused unchanged and stays shared with `app/services/finance/receipt_matcher.rb`. A caller that persists a link must go
through the existing review and commit gates.

## Results (synthetic only)

Seeded generator, 338 ledger transactions, 433 documents with known truth links: plain receipts and statements, adjacent
same-amount purchases, the same amount in two currencies, a refund equal to another purchase, duplicate ledger entries,
missing entries, instalments and competing subsets, pending/posted pairs. Wrong `exact` links: 0; exact precision 1.0, recall
0.8857, share ambiguous 0.1247, share none 0.1224. **These are synthetic results.** The generator is written by the same
author as the matcher and its adversarial cases are the ones that were imagined; zero observed wrong links is not proof of zero
risk on real ledgers. Real descriptions, bank date conventions and merchant aliasing will behave differently.

## Limits

Merchant identity comes from `merchantSimilarity` (alias list, letters only). Dates compare posting dates within fixed
windows. Receipt numbers and bank references are not carried by `LedgerTransaction`. Statement groups are matched by
description and date only; one-to-many for statement rows is not attempted. Printed conversions are accepted as given.

## Deferred

UI for reviewing suggestions, persistence of accepted links, server-side use, Rails parity fixtures, bank reference and
last-four evidence on `LedgerTransaction`, wiring into `index.ts` (not exported yet).
