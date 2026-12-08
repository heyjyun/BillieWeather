# NLP V2 — integration and release handoff

Campaign BW-F12 (`claude-f4e13327`), 2026-12-08. For whoever integrates, releases or continues this work.
Architecture: [docs/architecture/nlp-v2/](../../architecture/nlp-v2/README.md). Measurements:
[tools/nlp-bench/RESULTS.md](../../../tools/nlp-bench/RESULTS.md). Ledger:
[docs/progress/NLP_V2_CAMPAIGN.md](../../progress/NLP_V2_CAMPAIGN.md).

## What is on `main`

| Area | Paths | State |
| --- | --- | --- |
| Lexicon 2026.12.1 | `packages/finance-core/schema/nlp/` | committed |
| TypeScript engine | `packages/finance-core/src/nlp/`, tests in `test/nlp/` | committed |
| Ruby engine | `app/services/finance/nlp/`, tests in `test/services/finance/nlp/` | committed |
| Parity fixture | `packages/finance-core/fixtures/nlp/engine-cases.json` | committed |
| Categorizer wiring | `packages/finance-core/src/categorizer.ts`, `src/rules.ts`, `app/services/finance/categorizer.rb`, `app/models/finance/merchant_rule.rb` | committed |
| Preview of a backfill | `app/services/finance/nlp/backfill_preview.rb`, `lib/tasks/finance_nlp.rake` | committed |
| Benchmark | `tools/nlp-bench/` | committed |

No migration. No schema change. No new dependency. No new service, credential or paid resource.
No change to `Finance::AiCategorizer`, the OCR pipeline, the data-architecture work or any release script.

## Behaviour that changes when this is released

1. **New rows are categorized by the engine first** (import on the server and in the clients). More rows
   get a category, usually a subcategory ("Groceries" where "Food & dining" was filed, "Salary" for
   "Income", "Credit card payment" for "Transfers").
2. **More kinds of lines are recognized as transfers** and leave income and spending totals: ATM cash,
   transfers to brokerages, wallet top-ups, named account transfers. Card payments and transfers were
   already excluded; they now get a named subcategory.
3. **Bank fees, interest and taxes are filed as such** even when the line also says "transfer"
   ("WIRE TRANSFER FEE" was filed under Transfers and so hidden from spending).
4. **Person-to-person payments and checks stay Uncategorized** in the clients too (the Rails side already
   did this; the client's US and CN regional rules filed Zelle, Venmo and WeChat transfers under Transfers).
   Money coming in from a person is still filed as Income by the structural step, as before.
5. **A correction of a transfer-like line is no longer remembered** for other lines (ADR-004).
6. **The regional rules decide much less.** Most of what a statement region used to add is now recognized
   without one. The region setting, its storage and its "reclassify on request" action are unchanged.
7. **AWS is "Software & services"** (it was deliberately Uncategorized), which sets the tax-review flag as for any Business category.

What does **not** change: categories a person chose; remembered rules; approved personal and public
knowledge and their precedence; stored transactions (the automatic sweep keeps the keyword lists, ADR-005);
what a model is sent and when.

## Turning it off

- Per call: `Finance::Categorizer.new(user:, nlp: false)`, `new Categorizer(rules, { nlp: false })`.
- Everywhere: change the default of that argument on both platforms in one commit and regenerate
  `packages/finance-core/fixtures/expected` (`RAILS_ENV=test bin/rails runner packages/finance-core/fixtures/generate_expected.rb`).
  The keyword lists are intact, so this restores the earlier behaviour exactly. Rows already filed by the
  engine keep their category (`category_source` is "rule"/"auto" as for the keyword lists).

## Verification to repeat before a release

```
cd clients/universal && npx tsc --noEmit
mise exec node@24.15.0 -- npx vitest run                    # client and finance-core suites
mise exec -- bin/rails test test/services/finance test/models  # server; add the full suite before a release
mise exec -- bin/rails finance:nlp:validate
tools/nlp-bench/run.sh --set validation --system all
```

## For other campaigns

- **OCR (docintel)**: the engine consumes text; it does not read or change the OCR pipeline. A receipt's
  merchant name can be given to `FinancialNlp#classify` as a description (`ReceiptReconciler` already calls
  `Categorizer#categorize` with it and so gets the engine). `ReceiptUnderstanding.merchant` / `lineItems`
  are not consumed yet; line-item classification is follow-up work. The OCR-confusion table in `fold.ts` is
  independent of the OCR engine's own corrections.
- **Data architecture / performance (Task 01)**: no table, column or index was added. Two mutation paths
  that Task 01 lists are touched in behaviour only: `Categorizer.recategorize_uncategorized!` gained an
  `nlp:` argument (default: unchanged behaviour) and `MerchantRule.remember!` can now return `nil` for
  transfer-like lines. The engine adds no query to an import; about 0.1 ms of CPU per row on the server.
- **FIE V2 / BAIE**: `Finance::AiCategorizer` and `Ai::Router.classification` are unchanged. Fewer rows
  reach the model tier because fewer are Uncategorized. `Categorizer#nlp_reading` (suggestion, candidates,
  reasons) is available as context for a model prompt; using it is a change to pinned inputs and is left to
  that campaign.
- **Regional rules (`regions.ts`)**: see point 6 above. The person-to-person entries in the regional lists
  no longer take effect.

## Follow-up work, in order of value

1. Run the preview on Development data, then decide OD-2 (backfill of stored Uncategorized rows).
2. An independent review of `semantics.json` (it decides what leaves the totals).
3. Counterparty rules for person-to-person payments, and storage for a person's phrase-level entries (needs a migration).
4. Use the engine's suggestion (score 0.4 to 0.7) in the review UI and as a hint for the model tier.
5. Measure on real, consented data; calibrate the score; then consider retiring the keyword lists (OD-4).
6. Line-item classification of receipts from `ReceiptUnderstanding.lineItems`.
7. Amount, date and recurrence as evidence (subscriptions, rent, payroll cadence).

## Pending coordination

The entry for `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md` is written out in
[COORDINATION.md](COORDINATION.md); that shared file was claimed by another session during the campaign.
Whoever holds it next should append the entry.
