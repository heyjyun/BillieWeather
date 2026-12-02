# Loan repayments: principal / interest split, recurring payment, forecast

Handoff for Phase 2 open item 3 (PHASE2_HANDOFF.md). Implemented 2026-12-02 by `claude-1b37c565-repay`
(sub-session of `claude-1b37c565`). Website only (Financing Engine → My Loans, modal and full page).

## What exists

| Piece | Where | Writes? |
| --- | --- | --- |
| `Finance::Financing::RepaymentSplit` | app/services/finance/financing/repayment_split.rb | pure (BigDecimal) |
| `Finance::Financing::RepaymentRecorder` | app/services/finance/financing/repayment_recorder.rb | ledger, through `Finance::Ledger` only |
| `Finance::Financing::LoanRecurringSync` | app/services/finance/financing/loan_recurring_sync.rb | one `RecurringRule` per loan |
| Forecast: loan transfer rules | app/services/finance/cash_flow_forecast.rb (`liquid_to_loan?`) | read only |
| UI | app/views/finance/financing/_repayment.html.erb (rendered per loan in `_loans`), `FinancingController#create_repayment / split_repayment / undo_repayment / create_recurring`, public/financing-engine.js (live principal), .css | |
| Routes | config/routes/finance_fixed_assets.rb: `POST /app/financing/loans/:account_id/repayments`, `…/repayments/split`, `…/repayments/:event_id/undo`, `…/recurring` | |

## Split rules (RepaymentSplit)

- `principal = payment − interest − fees − escrow`; never above the owed balance (`:payment_exceeds_balance`);
  interest + fees + escrow above the payment is refused (`:parts_exceed_payment`, no negative amortization modelled).
- Interest `basis`: `:stated` (typed by the person), `:schedule` (estimated: `cents(owed × rate / 100 / periods per year)`,
  the same nominal periodic-rate convention as `Amortization`), `:incomplete` (terms have no `contractual_rate` or no
  `payment_frequency` → status `:incomplete`, `missing: [:interest]`). A stated rate of 0 is a real 0. A rate is never
  invented and an unknown interest is never 0.
- Extra payment above `scheduled_payment` goes to principal (`extra_principal` is informational).
- Fees and escrow are only what the person types for this payment (`LoanTerms#fees` is the one-off origination cost).
- `estimated_interest(terms:, owed:)` gives the estimate alone (form prefill).

## Recording (RepaymentRecorder)

- One DB transaction under the person's row lock; every entry and the summary share one `batch_id`.
  - principal → `Ledger#create(kind: "transfer", account → loan)`; the ledger makes it a `card_payment` link, so the
    loan balance (owed) drops and the Accounting Poster books balance-sheet lines only, never an expense.
  - interest → expense on the paying account, category key `financial.interest` ("Interest charges");
    fees → `financial.bank_fees` ("Bank fees"); escrow → `housing.property_tax` ("Property tax & HOA").
    Looked up with `CategoryTree#name_for_key`, so renamed defaults still resolve. These are existing defaults;
    `default_categories.rb` / the JSON were not changed. "Bank fees" is the closest existing default for loan fees
    (there is no dedicated "loan fees" category).
- `interest` is required on every write (the form pre-fills the estimate and labels it **Estimated**); blank → refused.
  The summary records `basis: schedule` when the person kept the estimate, else `stated`.
- Idempotency: `batch_id = UUIDv5(user id + client key)`; the form carries a fresh client key. A second submit with the
  same key returns the first result (no new rows).
- Tenant isolation: loan and paying account must be the person's own; the loan must be a liability; same currency only
  (cross-currency repayments are refused).
- Audit: the ledger's usual per-entry `AuditEvent`s plus one `AuditEvent(subject_type: "LoanRepayment",
  subject_id: <loan id>)` with the figures in `changes_data.after` and what undo needs in `undo_data`
  (`mode`, `entry_ids`, amounts; for a split also `transfer_id`, `partner_id`, `original_amount`, `principal`).
- **Split an existing payment**: for a live *manual* transfer into the loan (incl. one RecurringPoster posted). After
  `confirm=1` the transfer amount becomes the principal (`Ledger#update`, both legs) and interest/fees become expenses on
  the same paying account and date. Imported (bank-statement) transfers are refused: their amount is the bank's.
- **Undo** (history list in My Loans): a recorded repayment's entries go to the trash; a split restores the original
  transfer amount and trashes the expenses. Refused (`changed_since`) when anything written was edited or deleted since.
  An undo writes a `LoanRepayment` "delete" event pointing at the undone one.
- Simulations (`FinancingScenario`) never call the recorder.

## Recurring payment and forecast (LoanRecurringSync)

- "Create recurring payment" (after a confirmation checkbox) creates ONE `transfer` rule paying account → loan with the
  terms' `scheduled_payment`, `payment_frequency` (weekly, biweekly = weekly×2, monthly, quarterly = monthly×3,
  annually = yearly; semimonthly is refused), `next_payment_on` as start and `maturity_on` as end. Created like
  `BillieCommand::Handlers::RecurringCreate` does (`Domain.entry_problems`, `finance_recurring_rules.create!`,
  `AuditEvent` "create"). A second rule for the same loan (active or paused, matched on `template.to_account_id`) is
  refused (`rule_exists`).
- `recording_method: "forecast_only"`: RecurringPoster never posts it on its own initiative.
- Forecast: before this change every transfer rule was excluded, so a loan payment rule counted **zero** times. Now a
  transfer rule from a liquid account (cash/checking/savings/payment_app) to a `loan` account is projected as one outflow
  per occurrence (no expense-scenario factor). Credit-card payment rules stay excluded (card purchases are already in
  the baseline). `LoanTerms` are never projected, so the payment is counted once.
- A repayment recorded within half a period of an unposted rule occurrence tags one of its entries with
  `recurring: [rule, date]` (the interest expense when interest > 0, else the principal transfer). That marks the
  occurrence paid for RecurringPoster and the forecast, and keeps that interest out of the statistical baseline.

## Known limitations / financial-correctness risks

1. **A recurring template cannot carry a split.** If an occurrence is posted from Recurring & Bills ("mark as paid" /
   confirm posts regardless of recording method), or the person changes the rule's recording method to
   `auto_record`/`smart_match`, RecurringPoster posts the full payment as one transfer: the interest is credited to the
   loan as principal, so the owed balance is understated by the interest. Mitigations: `forecast_only` default, the
   UI hint text on the recurring section, and "Split an existing payment" to correct the posted transfer. A real fix
   needs a split-capable template (RecurringPoster / RecurringRule are other sessions' code; not changed).
2. Only one entry of a repayment can carry the rule occurrence (unique index on rule + date + account), so fees/escrow
   expenses of a repayment that matched a rule occurrence still enter the forecast's statistical baseline. A split of
   a RecurringPoster-posted transfer leaves its new interest expense untagged (the transfer leg already holds the
   occurrence), so that interest also enters the baseline. Both are small, bounded over-counts of outflow.
3. Without a recurring rule, the forecast only sees loan cost through the interest/fee expenses in its 90-day baseline
   (the principal transfer is not an expense). That is pre-existing behaviour.
4. The schedule estimate is one nominal period of interest on today's owed balance; it ignores day counts, payment
   timing and variable-rate resets. It is always labelled Estimated and editable; the lender's statement wins.
5. Payments below the interest due (negative amortization / capitalised interest) are refused rather than modelled.
6. Imported bank transfers cannot be split (their amount is the bank's); cross-currency repayments are refused.
7. Desktop apps: not implemented (website only, like the rest of Fixed Assets).

## Tests

test/services/finance/financing/{repayment_split,repayment_recorder,loan_recurring_sync}_test.rb and the repayment
tests at the end of test/integration/finance_financing_test.rb (incl. financing_engine locale key parity).
