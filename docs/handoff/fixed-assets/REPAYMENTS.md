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

## Authoritative allocation (LoanPayments, Final Closure 2026-12-02)

`Finance::Financing::LoanPayments` is the one source of loan payment allocations. A **loan repayment rule** is a
`transfer` recurring rule into an account of type `loan` (credit-card payment rules are not: they still post one
transfer). For such a rule:

- **Posting.** RecurringPoster (post due / automatic recording / "mark as paid") and Billie `recurring.confirm` call
  `LoanPayments#post_occurrence!`. It allocates the occurrence with `RepaymentSplit` (rule amount, the rule's servicing
  parameters, the terms' rate and the balance owed on that date) and writes it through `RepaymentRecorder#record`:
  - the principal is a transfer;
  - interest, fees and escrow are expenses.

  The client key is the canonical payment-event identity `loan-occurrence:<rule>:<date>`, so a second post from any
  surface replays instead of writing twice. The occurrence is tagged on exactly one entry. If interest cannot be
  determined (no rate, frequency or period start), the occurrence is **refused** (`loan_interest_unknown`): nothing is
  posted and nothing is guessed. The Recurring page shows the reason, and the person records that payment on the
  Financing page with the lender's interest. The Billie card previews principal, interest, fees and escrow before
  confirmation.
- **Servicing parameters.** These live in the rule template's `"loan"` hash; there is no schema change because
  `db/schema.rb` is claimed by another session:
  - `day_count` is `periodic`, `actual_365`, `actual_360` or `thirty_360` (US NASD);
  - `escrow` and `fees` are amounts per payment.

  The rule amount is the whole cash payment: scheduled payment + escrow + fees.
- **Day counts.** The actual-day conventions count from the previous payment into the loan, else the origination date.
  If neither is known, the interest is `incomplete`, never estimated from a guessed date. The repayment form also
  offers the day count per payment.
- **Payment types** (`RepaymentSplit`, the repayment form and the audit record):
  - `regular`: anything above the scheduled payment is extra principal.
  - `principal_only`: an additional or early repayment; interest may be blank, meaning none. Basis `principal_only`.
  - `partial`: applied to interest, then fees, then escrow, then principal. What stays unpaid is reported in the audit
    record (`unpaid`) and is never capitalised or invented.
  - Payoff: a payment of owed + interest is a `final_payment`. Overpayment is refused.
- **Correction of earlier payments.** `LoanPayments#unallocated_payments` lists full-payment transfers into a loan,
  including ones a recurring rule posted before this change (flagged "posted by a recurring payment as all
  principal"), that were never recorded or split. Each one comes with the owed balance and interest for **its own
  date**. The fix is the existing "Split an existing payment" flow: preview with the estimate, confirm, audit
  (`LoanRepayment` update), then undo if needed.
- **Forecast.** `LoanPayments#forecast_exclusion_ids` removes from the statistical baseline every entry of recorded
  repayments and splits whose loan is projected by an active rule. The rule projects the whole payment once, so
  interest, fees and escrow of past payments are no longer counted a second time through the average.
- **Read contract.** `LoanPayments#totals(from:, to:, loan_ids:)` gives principal, interest, fees, escrow, payment
  count and schedule-estimated interest actually recorded per loan and period, excluding undone payments. It is for
  Reports, Tax and Accounts & Assets. It is read-only and never fills gaps.

## Loan servicing (LoanServicing)

`Finance::Financing::LoanServicing` is the canonical servicing record of a loan:
- the loan-level day count;
- fees and escrow collected with every payment;
- effective-dated rate periods. A period applies from its date until the next one; an undated period applies from the
  start; with no periods, the terms' `contractual_rate` applies on every date.

`LoanPayments#split(loan:, payment:, on:, …)` is the single split used by every surface: the repayment form, Billie,
`RepaymentRecorder`, recurring occurrences and the correction estimates. It combines:
- the terms;
- the servicing profile;
- the balance owed on that date;
- the interest period ending on that date.

Behaviour:
- **Rates across a change.** When an interest period spans a rate change, each rate applies to the days it was in
  force. Actual-day and 30/360 conventions sum the segments; the periodic convention prorates the period by days.
  Past payments keep the figures they were recorded with; nothing is recomputed silently.
- **Rate changes.** Adding a rate change records the earlier terms rate as the "from the start" period, so history
  is kept. `LoanTerms#contractual_rate` follows the rate in force today.
- **Rule amount sync.** Changing fees or escrow, or the scheduled payment in the terms, updates the repayment rule
  amount (scheduled + fees + escrow). The change is audited.
- **Audit and undo.** Every servicing change is an audited `LoanServicing` update and can be undone until something
  changes after it.
- **Storage.** Interim storage is one versioned JSON document per loan in `finance_insights` (kind `loan_servicing`;
  every reader of that table is kind-scoped; deleted with the person's data). The dedicated tables
  (`finance_loan_servicing_profiles`, `finance_loan_rate_periods`) wait for the `db/schema.rb` handoff requested from
  codex-account-sync in billie-coordination/DEMO_MASTER.md. Only the adapter methods `read_document` and
  `write_document` change then. Rules created by f3f35bab that carried a `"loan"` servicing hash are still read as
  the profile's defaults until the profile is first saved.

## Known limitations / financial-correctness risks

1. Variable rates: allocations use the dated rate history (LoanServicing). Future resets are applied only when the
   person records them; the engine never guesses a future rate. `VariableRate` projects schedules from an explicit
   rate path.
2. Schedule-based interest is an estimate of the lender's figure. It is labelled (`basis: schedule`) and correctable:
   undo, then re-record with the statement figure. Lender rounding or posting-date differences of a few cents remain
   possible.
3. Without a recurring rule, the forecast only sees loan cost through the interest, fee and escrow expenses in its
   90-day baseline (the principal transfer is not an expense). This is pre-existing behaviour; creating the rule fixes
   it.
4. Imported bank transfers cannot be split (their amount is the bank's), and cross-currency repayments are refused.
5. Desktop offline Recurring (`clients/universal/src/recurring/localBackend.ts`, owned by another session) has no loan
   terms. A transfer rule to a loan posted offline is still one transfer. Fixed Assets and Financing open the website
   from the apps, and such a payment shows up in "Split an existing payment" once synced.

## Tests

test/services/finance/financing/{repayment_split,repayment_recorder,loan_recurring_sync,loan_payments}_test.rb and the repayment
tests at the end of test/integration/finance_financing_test.rb (incl. financing_engine locale key parity).
