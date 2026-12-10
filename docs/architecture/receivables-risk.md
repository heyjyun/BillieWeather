# Receivables Risk Analysis

Status: live in Production since 2026-12-02 00:16Z (`BILLIE_FEATURE_RECEIVABLES=1` on billie-prod-rails-00017-klt,
owner instruction; required by the feature gate in `ops/production-features.json`, see [Feature flag](#feature-flag)). The scoring model is an **uncalibrated heuristic**: no accuracy,
calibration or backtest figure exists yet, and none may be stated.

## What it is

The Cash-flow Forecast module (`forecast` in the Feature Library) has three tabs when the flag is on:

| Tab | Route | Controller |
| --- | --- | --- |
| Cash-flow Forecast | `finance_forecast` (`/app/forecast`) | `Finance::ForecastController` (unchanged page plus an optional receivables layer) |
| Receivables Risk | `finance_receivables` (`/app/receivables`) | `Finance::ReceivablesController`, `Finance::ReceivableInvoicesController` |
| Scenario Analysis | `finance_forecast_scenarios` (`/app/forecast/scenarios`) | `Finance::ForecastScenariosController` |

The tabs come from `Finance::ModuleCatalog::WEB_TABS["forecast"]`, which exists only when the flag is on
at boot.

## Data model

Three additive, owner-scoped tables (migration `20261201100000_create_finance_receivables`):

- `finance_receivable_customers`: name (unique per owner, case-insensitive), note, archived_at.
- `finance_receivable_invoices`: customer (composite owner FK), number, currency, amount, issued_on,
  due_on, status (`open`/`paid`/`written_off`), paid_on, collection_hold_until + hold_reason
  (temporary non-collection), written_off_on/written_off_amount/write_off_reason (actual bad debt).
- `finance_receivable_payments`: invoice (composite owner FK), amount, received_on, note.

Every reference carries the owner (`[id, user_id]` foreign keys), so an invoice cannot reference another
person's customer and a payment cannot reference another person's invoice. Rows are deleted with the user
(`ON DELETE CASCADE`) and by "Delete my financial data" (`Finance::DataDeletion::MODELS`). Every create,
edit, payment, hold, write-off and delete writes a `Finance::AuditEvent` (subject types
`ReceivableInvoice`, `ReceivablePayment`).

Existing structures were reviewed and deliberately not reused for storage: `BankAccount` with type
`receivable` is a balance-only asset account without customers or due dates; `Merchant` is the
spending-side dimension; `RecurringRule` produces ledger entries, not obligations. Invoices are tracked
beside the ledger, not as ledger entries: recording a payment does not create a transaction (the bank
statement import already records the cash). The tenant boundary is the user (`user_id`), as for every
other finance table; `Finance::Book` is not yet a scoping key anywhere.

### Classifications (never silent)

| Classification | Rule |
| --- | --- |
| `current` | open, not past due |
| `overdue` | open, past due, no active hold |
| `temporary_non_collection` | open, `collection_hold_until >= as_of` (dispute, agreed payment plan, other) set by the person |
| `bad_debt` | **only** an explicit write-off by the person (`write_off!`). Nothing is written off automatically. |
| `paid` | payments cover the amount |

### Invoice lifecycle

`Finance::ReceivableInvoice` has three statuses. Every operation either succeeds and keeps the invariants of the
resulting status, or is refused with a stable code and changes nothing
(`test/models/finance/receivable_lifecycle_test.rb` runs every operation from every state).

| Status | Invariant |
| --- | --- |
| `open` | amount = payments + outstanding, outstanding > 0, no `paid_on`, no write-off |
| `paid` | amount = payments, `paid_on` = the latest payment date, no hold, no promise |
| `written_off` | amount = payments + `written_off_amount`, no hold, no promise; amount and currency are final |

| Operation | open | paid | written_off |
| --- | --- | --- | --- |
| payment (`record_payment!`) | stays open, or paid when it covers the rest; more than owed: `invalid_amount`; before the issue date: `before_issue` | `not_open` | `not_open` |
| write-off (`write_off!`) | written_off (the outstanding amount) | `not_open` | `not_open` |
| promise / hold | open | `not_open` | `not_open` |
| promise missed / release hold without one | `no_active_promise` / `no_active_hold` | same | same |
| edit amount | raise: open; lower to what was paid: paid; below what was paid: invalid | raise: reopens; lower below paid: invalid | invalid |
| edit currency | only while no payment exists | invalid | invalid |
| reverse a confirmed match | the payment is deleted; owes that much more | reopens (`paid_on` cleared) | the amount joins `written_off_amount` |

A completing payment resolves an active promise (`payment_promise_fulfilled`), whatever its date. Reversing a
match does not restore a promise the payment fulfilled; both events stay on the timeline. Every mutator of an
invoice or a match candidate takes the row lock and checks the status **under** the lock, so a second request that
read a stale copy is refused (`not_open`, `not_suggested`, `no_active_promise`) instead of acting twice.
Collection events without an explicit date use the person's own day (`User#finance_today`, PWA-039).

### Money is exact (PWA-161, N-FIN-1)

The receivable money columns are `numeric(15,2)`; PostgreSQL and the Active Record decimal type would round a
third decimal silently. `Finance::Receivables::ExactAmount` is the one rule for every receivable amount (invoice,
payment, promise, credit note, imported history): a plain decimal (no exponent, separators, NaN or Infinity) with
no more decimals than the currency has (`Finance::MoneyUnits`), capped at the column's two. Anything else is
refused, never rounded: `invalid_amount` from the operations, the validation error `amount_precision` on an
invoice or payment record. Stored rows are re-checked only when their amount or currency changes.

### Recording a payment is idempotent (PWA-156)

`record_payment!(…, client_request_id:)` takes an optional id (8 to 64 characters of `A-Z a-z 0-9 . _ : -`,
chosen once per user action; anything else is `invalid_client_request_id`). Under the invoice row lock:

- an id already stored on this invoice with the same amount, date and ledger transaction returns the stored
  payment (`replayed?` true) and writes nothing: no payment, collection event, promise change, audit event or
  journal post. This check comes before the open check, so the retry of a completing payment is a replay, not
  `not_open`;
- the same id with another amount, date or ledger transaction is `client_request_id_reused`;
- a partial unique index on `(user_id, invoice_id, client_request_id) WHERE client_request_id IS NOT NULL`
  (migration `20261210070100`) backs the lock; a conflicting insert is retried once and becomes the replay;
- without an id every call is a new payment (historical behaviour). A reversed payment frees its id.

Callers: the Web form carries an id generated when the page is rendered (a double submit records one payment and
one audit event); the client API answers a replay with the same body and the header `Idempotent-Replayed: true`;
the desktop client (`src/components/receivables/actions.tsx`) keeps one id while the amount and date are
unchanged and uses a new one after a success.

## Interface contract

```ruby
Finance::Receivables::Analysis.new(user:, as_of: Date.current).to_h
```

Read-only, owner-scoped, JSON-safe (`JSON.generate` works). Amounts are strings with two decimals in the
person's base currency (`Fx::Preferences#read[:base_currency]`) unless the key says otherwise; dates are
ISO 8601. Callers must check `Finance::Receivables.enabled?` first.

```
status:            "ok" | "insufficient_data"   # insufficient: no invoices, or open invoices but none scorable
as_of, currency, missing_valuations (invoices left out: no FX rate)
totals:            total_receivables, current, overdue, temporary_non_collection,
                   expected_collections_30, expected_collections_60, expected_collections_90,
                   estimated_loss (nil when nothing is scorable), estimated_loss_label: "uncalibrated_estimate",
                   scored_outstanding, unscored_outstanding, written_off, open_count, scored_count, overdue_count
aging:             [{bucket: "current"|"1_30"|"31_60"|"61_90"|"90_plus", count, amount}]
risk_levels:       {"low"=>n, "medium"=>n, "high"=>n}   # open invoices
invoices:          [{id, uuid, number, customer_id, customer_name, currency, amount, amount_paid, amount_due
                     (invoice currency), amount_due_base, issued_on, due_on, due_date, days_overdue, aging_bucket,
                     classification, paid_on, written_off_on, written_off_amount, collection_hold_until, hold_reason,
                     probability_collect_30/60/90 (Float 0..1 or nil), probability_label
                     ("uncalibrated_estimate" | "insufficient_data" | nil), estimated_collection_date (or nil),
                     expected_uncollected (or nil), risk_level ("low"|"medium"|"high"|"realized"|"none"),
                     risk_basis ("model"|"aging_only"|nil), confidence ("insufficient_data"|"low"|"medium"|nil),
                     calibrated: false, long_term_bad_debt_risk ({status: "assessed", level} | {status: "insufficient_data"} | nil),
                     explanation_factors: [{factor, value, effect (log-odds or nil), status?}],
                     recommended_actions: [{action, requires_confirmation: true, automated: false}],
                     features: {version, values}}]
customers:         [{id, name, invoice_count, open_count, outstanding, overdue, expected_uncollected (or nil),
                     history: {status, settled_count, minimum_required, on_time_ratio, average_days_late,
                     typical_amount, write_off_count}, risk_level, confidence}]
risk_adjusted_forecast: {horizon_days: 90, label, excludes_unscored, note,
                     points: [{date, expected_cumulative, scheduled_face_value_cumulative}]}
model:             {name: "baseline-heuristic-v1", calibrated: false, feature_version, minimum_settled_invoices: 3,
                     note, confidence_levels}
```

Customer names and invoice numbers are the person's own data; an assistant or AI provider must not
receive them. `Finance::Receivables::Explainer#minimized_payload` shows the minimized shape that may leave
the server (opaque refs, aggregates, factors).

## baseline-heuristic-v1

`Finance::Receivables::Scorers::Baseline`, behind `Finance::Receivables::Scorers.fetch(name)`. It reads only
the versioned feature vector `Finance::Receivables::Features.extract` (`receivables-features-v1`).

- **History gate.** A customer needs at least 3 invoices settled by `as_of`
  (`Finance::Receivables::History::MIN_SETTLED`). Below that the scorer abstains: no probability, no
  collection date, no expected loss, confidence `insufficient_data`, and a risk level from aging alone
  (`risk_basis: "aging_only"`; current → low, 1–30 → medium, older → high).
- **Eventual collection.** `p = sigmoid(2.2 + Σ effects)`, effects on the log-odds scale: aging bucket
  (0, −0.3, −0.8, −1.3, −2.0), −0.01 per day overdue (max 365), +2.0 × (on-time ratio − 0.5), −0.03 × average
  days late (max 60), +0.1 × settled invoices (max 10), −0.8 per past write-off (max 3), −0.5 × log2(amount /
  median settled amount) when larger (max 3 doublings), +0.4 when partially paid. These are hand-set
  assumptions, not fitted values.
- **Timing.** Expected delay = days until due + average days late; when that point has passed,
  7 + 0.25 × days overdue (max 120); a collection hold pushes it past the hold date.
  `P(collected within h) = p × F(h)`, F a logistic curve over days centred on the delay (spread
  7 + 0.1 × delay), rescaled so F(0) = 0. The estimated collection date is shown only when p ≥ 0.5.
- **Risk level** from P(90 days): ≥ 0.75 low, ≥ 0.45 medium, otherwise high.
- **Confidence** `low` with 3–5 settled invoices, `medium` with 6 or more. Never `high` while uncalibrated.
- **Long-term bad-debt risk** is assessed only when the invoice is more than 90 days overdue **and** the
  history gate passes; otherwise `insufficient_data`.

Every probability is labeled "Uncalibrated estimate" in the UI and `calibrated: false` in data.

## Risk-adjusted forecast and scenarios

`risk_adjusted_forecast.points` gives cumulative expected collections per day (scored invoices only) and,
for comparison, the face value of current invoices falling due. `Finance::Receivables::ForecastLayer`
adds those to a baseline that excludes historical income explicitly linked to receivable payments. The
standalone cash-flow forecast and opening balances still use the original ledger. The same exclusion
applies before fitting Prophet or Chronos-2 and before calculating the historical average; normal
fallback rules apply if the remaining history is too sparse. The scenario results identify the model used.

The optional ledger reference (migration `20261201100100_link_receivable_payments_to_transactions`)
can be selected while recording a payment on the Web. It must be an included, positive income entry
owned by the same person with matching amount and currency. One transaction can be linked once. The
forecast rechecks the match, and deleting the ledger entry clears the reference while retaining the payment.
Previously unlinked payments are left as recorded and the forecast cannot infer their ledger links.

Scenario Analysis (`Finance::Receivables::Scenarios`) compares the projected balance at the horizon for:
base forecast (with the income/expense adjustments and linked income excluded), expected collections, top-risk invoices not
collected (the 3 open invoices with the highest expected loss or, unscored, the oldest), everything paid on
the due date, and collections 30 days late.

## AI explanations

`Finance::Receivables::Explainer` uses the existing BAIE stack only: `Ai::Gateway.complete` with the
existing `Ai::Tasks::INSIGHTS` task, so routing, consent, `Ai::Policy`, limits, `UsageMeter` and
`ProviderPrivacy` all apply. It runs only on an explicit request with consent (`consent=1`) and when
`Ai::Router.available?`. The payload has no customer names, invoice numbers, notes or ids: only totals,
aging, counts and the top factors of up to 5 invoices under opaque references (`I1`…`I5`). Without consent,
credentials or on any `Ai::Error`, a deterministic template explanation is returned
(`source: "template"`). Recommended actions are deterministic (`Finance::Receivables::Actions`) and are
suggestions; nothing is sent or changed without the person doing it.

## Future ML: backtest harness

`Finance::Receivables::Backtest` (`bin/rails "finance:receivables:backtest[USER_ID]"`) replays the
person's history at monthly cut-off dates: at each `as_of` it scores the invoices that were open and
labels them with what actually happened within 90 days. It reports metrics (Brier score, observed rate
per predicted band) **only** with at least 30 labeled outcomes whose 90-day window has fully elapsed;
otherwise it reports `insufficient_data` with the count. A trained scorer must be registered in
`Scorers.registry` under a new name and pass this harness before `calibrated` can be true.

## Feature flag

`Finance::Receivables.enabled?` is true in development and test, and in production only when
`BILLIE_FEATURE_RECEIVABLES=1`. Off: no tabs, the receivables and scenario routes do not exist (404), the
client API answers 404, and the Cash-flow Forecast page is unchanged. Enabling it in Production also
needs both receivables migrations to pass the Production migration gate.

## Client API

`GET /api/client/v1/finance/receivables` (bearer session) returns the same contract, read-only (404 while
the flag is off). `clients/universal/src/pages/Receivables.tsx` and `src/components/receivables/api.ts`
display it as a read-only tab in Reports on macOS and Windows when the active online session can
read the endpoint. Invoice and scenario changes are available on the Web. All six supported interface
locales cover the Web and desktop receivables views.

## Known issues for QA

- The tabs are computed at boot from the flag. Changing `BILLIE_FEATURE_RECEIVABLES` needs a restart. A
  runtime stub of `enabled?` (as tests do) hides routes but not the tab bar.
- Paying in a currency other than the invoice currency is not modelled. Converting to the base currency
  uses the latest stored rate sheet, not the rate on the invoice or payment date.
- Recording a payment never creates a ledger transaction. Linking applies to one whole income
  entry of the same currency and amount. Split deposits, batch deposits and unlinked historical
  payments remain in the forecast's ordinary income history.
- No undo for a write-off (it is audited; the person can delete the invoice and re-enter it).
- Scenario chart: a simple two-line SVG without axis labels.
- The backtest harness is a skeleton. It has never produced metrics (no labeled data exists).
- The AI explanation uses `Ai::Tasks::INSIGHTS`. A dedicated task type with its own limits may be wanted.
  That change belongs to `app/services/ai/tasks.rb`.
