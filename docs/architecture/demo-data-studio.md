# Demo Data Studio

An internal, permanent, **web-only** tool for exactly one account, `admin@billieweather.com`. It generates
isolated synthetic financial workspaces, lets that account preview them and open them in the real product,
and scores the product's own prediction engines against a separately stored future ("ground truth").

Out of scope by owner decision (2026-12-01): the Stable and Development desktop apps, local SQLite, desktop
sync, and the public marketing website. None of them reference Demo Data Studio.

## Who can use it

`DemoStudio::Access` (app/services/demo_studio/access.rb). Not a role, entitlement, subscription or feature
flag. Administrators (`User#developer?`) are refused like everyone else.

| Check | Rule |
| --- | --- |
| `eligible?` | The signed-in account's **stored** address equals `admin@billieweather.com` exactly (read from the database, never from the request); not a platform agent, not an Explore Demo account, not a synthetic workspace user. Shows the sidebar entry and the one-time confirmation step. |
| `authorized?` | `eligible?` **and** a `demo_studio_operators` row binds this account's `id` to its immutable `finance_owner_uid`. Required by every page, operation and job. |

The binding is created once, from the browser: Demo Data Studio emails a signed link (30 minutes,
`Rails.application.message_verifier`) to the account's own address; opening it **while signed in to that
account** and confirming creates the row. Because the binding is keyed to the immutable id, moving another
account onto the address (or deleting and re-creating the account) never inherits access: the new account has
to prove the address again. Unauthorized callers get **404** on every route, as if the feature did not exist.

## Sidebar

`app/views/finance/shared/_module_nav.html.erb` renders `demo_studio/_nav_entry` (flask icon, sunshine-yellow
brand tokens) **immediately after Data Management**, or first in the system group (just before Settings) when the
person hid Data Management. It is not a Feature Library module, so it never appears in Settings › Features &
Sidebar, never enters the saved sidebar order and changes no preference. For every other account the helper
`demo_studio_sidebar_entry` returns nil and no markup is emitted (no disabled entry, lock or placeholder).

## Isolation

Each workspace's records belong to its **own synthetic user** (`ws-<uuid>@studio.billieweather.invalid`,
RFC 2606 reserved domain: it can never receive mail, register, verify an address or sign in with a password;
its random password is discarded). The operator's records, other accounts and shared data (FX rate sheets,
catalogs) are never written. Generation fingerprints the operator's financial tables before and after
(`DemoStudio::Isolation`) and shows the result; tests fingerprint every non-workspace account.

Reset and Delete remove the synthetic user with all its records through the same steps as Explore Demo cleanup
(`Finance::DataDeletion`).

## Workspace switcher (data context)

Owner decision 2026-12-01: the operator never signs in as a synthetic user. `admin@billieweather.com` stays the
authenticated account the whole time; the sidebar's workspace card becomes a switcher
(`demo_studio/_workspace_switcher`, only for the authorized operator) listing **Personal Workspace** and every
ready workspace of the operator (library D1–D7 first; profiles not imported yet link to the Studio's library).
**Open in BillieWeather** on a workspace selects it the same way. Switching never signs anyone in or out.

| Piece | Role |
| --- | --- |
| `DemoStudio::Context` (app/services/demo_studio/context.rb) | The selection stored in the server-side session (`demo_studio_context`: operator id, operator `finance_owner_uid`, workspace id). Re-validated on **every** request: same signed-in operator (id and immutable uid), still `Access.authorized?`, workspace `owned_by` that operator, `ready`, backed by a synthetic user. Anything else resolves to the Personal Workspace and the stale selection is dropped. |
| `DemoStudio::DataContext` (app/controllers/concerns/demo_studio/data_context.rb, included in `ApplicationController`) | `authenticated_user` = the Warden/Devise user, unchanged. For controller paths `finance/*` (every module, AI Insight, Ask Billie, the command bar, Billie Command and its preferences, imports, exports) `current_user` returns the selected workspace's synthetic user, so every existing query, write, calculation, cache key, AI call and audit event runs unchanged on that workspace. Everything else (Demo Data Studio, Support Admin, Devise, the apps' client API) sees the signed-in account. |
| `DemoStudio::ContextsController` | `POST /demo-studio/context {workspace_id}` (operator only, otherwise 404) and `DELETE /demo-studio/context` (back to Personal). Returns to the same product page (same-site `finance/*` or `demo_studio/*` paths only). |

Account-level actions inside the finance product always act on the signed-in account even while a Demo
workspace is shown: Settings › Account and Language tabs, region, nickname, password, sessions, password reset,
supporter recognition, AI response language and subscription. Refused while a Demo workspace is shown (they would
attach a device, capture link or credential to a synthetic user): local devices, capture tokens, account capture,
cloud database name. Account deletion (`RegistrationsController#destroy`) is refused and its form is hidden. The
interface language, greeting, sidebar account footer and community dialog always use the signed-in person.

Isolation is unchanged and enforced by ownership: every financial row is keyed by `user_id`, and the workspace's
rows belong to its synthetic user only; the operator's own rows and other accounts' rows are never read or
written while a Demo workspace is selected (`test/integration/demo_studio_context_test.rb` fingerprints them).
Browser-side preferences that the pages key by `finance_owner_uid` (the Overview period, the accounts table
layout) are therefore kept per workspace. BillieWeather AI policy, consent, plan limits and metering are those of
the data owner: a Demo workspace has its own AI consent and usage, separate from the operator's.

The retired flow that signed the browser in to the synthetic user (`sessions#return_to_studio`, the return ticket)
remains only so a browser still signed in that way can get back; nothing issues new tickets.

Production and Development stay isolated by environment: each runs its own database (Neon production vs the
synthetic Neon `development` branch); workspaces are created in whichever environment the browser uses.

## Generation (deterministic)

`DemoStudio::Simulator` (pure Ruby, seeded `Random`) simulates a persona day by day from `as_of - months` to
`as_of + 90` days. Same profile + seed + months + currencies + `as_of` ⇒ identical plan.
Profiles (`DemoStudio::Profiles`): **Stable household** (USD+EUR), **Freelance designer** (USD+GBP, irregular
client income, late payers, a tax bill ahead), **Small business** (USD+CAD, payroll, supplier bills, equipment
loan, many invoices, one customer heading to bad debt, a large repair ahead), **Overextended household**
(EUR+GBP, rising card balances, pay cut, spending growth). Reporting currency and the foreign currency are
configurable (any `Finance::Profile::CURRENCIES`, zero-decimal JPY handled).

`DemoStudio::Generator` writes only the history (≤ `as_of`) through the product's own write paths:

| Data | Path |
| --- | --- |
| Accounts: checking, savings, investment, credit cards (limits, due days), loans, foreign-currency account | `Finance::BankAccount` |
| Bank statements: one CSV per account per month with categories and the bank's closing balance | `Finance::StatementImporter` (the real importer; profile-currency statements only, as for a person) |
| Foreign-currency activity | `Finance::Ledger` manual entries (the importer refuses other currencies) |
| Transfers, card and loan payments | `Finance::Ledger` (stored as `transfer` / `card_payment` legs) |
| Receivables: customers, invoices, partial payments, write-offs | `Finance::ReceivableInvoice#record_payment!` / `#write_off!` |
| Payables / recurring bills | `Finance::RecurringRule` per bill, next date after `as_of` |
| Budgets, fixed assets (loan linked as liability) | `Finance::Budget`, `Finance::FixedAsset`, `Finance::FixedAssetLiability` |
| Receipts | synthetic receipt text through `Finance::ReceiptIngestion` (parser, duplicate check, reconciler) |

Scenarios: 30/60/90-day cash flow, cash shortfall (overextended starts and stays below zero; small business
declines), late payment and bad debt (customer behaviours prompt/late/very_late/defaulter), labelled anomalies
(duplicate charge, spending spike, new large merchant, duplicate supplier bill), recommendation signals
(negative flow, spending growth, card utilisation).

## Synthetic library import

The Studio page also lists the pre-generated library profiles D1–D7. They come from the BillieWeather
Synthetic Financial Dataset, generator 1.2.0, and are shipped in `vendor/demo_studio_library` (see its README).
**Import** creates a workspace, synthetic user included, like a generated workspace. `DemoStudio::LibraryImporter`
then writes 1–60 months up to the library's fixed `as_of` (2026-11-30), by default the full 60-month history (the window is `summary.history_months`; the `months` column, CHECK 1..24, holds it capped at 24, so no schema change) through the product's own write paths:

- Bank CSV rows: regrouped into monthly statements with the bank's month-end balance and imported by
  `Finance::StatementImporter`. The files carry no category, so the product's classifier categorizes them.
- Accounts: bank and ledger accounts open at the window start. Snapshot-only accounts (brokerage, loans) are
  balance snapshots.
- Foreign-currency rows: `financial_ledger.csv` through `Finance::Ledger`. A transfer between two ledger accounts
  is a two-leg transfer; a single foreign leg is an adjustment.
- Also imported: invoices with their payments, credit notes and write-offs, recurring bills (from their next
  date), budgets, and fixed assets with valuations and their linked loan.

The test profiles T1–T6 are not shipped and cannot be imported. Every file is checked against its manifest
SHA-256. `ground_truth_v1.json` goes only to the workspace's `ground_truth` column. History anomaly labels
are added there, and `expected_results.csv` is read only by the Evaluator, which adds a **classification**
section. That section compares the product's category and kind for every imported bank row with the library
label; ambiguous rows are not scored. The consistency checks read back from the database and compare against
the library:

- each account's balance at `as_of`;
- every bank row in the window stored;
- nothing dated after `as_of`;
- each invoice's status and outstanding amount;
- ownership.

The library's `as_of` is fixed. Forecasts start from the real calendar date, so the evaluation is marked
stale after 2026-11-30. Regenerating for the load date needs the external generator (`--as-of`).

Learning: every learning scope is a single tenant, and the global catalog is the repository-reviewed
alias list in `Finance::ReviewedKnowledge`. Nothing from a workspace
user reaches another user or the shared catalog.

## Ground truth and evaluation

Stored only in `demo_studio_workspaces.ground_truth` (downloadable as JSON; never a ledger row): the 91-day
daily balance path, the 30/60/90 outcomes (end balance, net change, minimum, shortfall, primary-account
overdraft), every future event, each open invoice's real settlement date or default, anomaly labels and signals.
Foreign balances are converted at fixed reference rates (stated in the file).

`DemoStudio::Evaluator` runs the real engines; nothing is hardcoded:

- `Finance::CashFlowForecast` for every engine (`prophet`, `chronos`, `linear`) at 30/60/90 days. The report shows
  which method actually ran (Chronos falls back to linear without its service), the predicted vs actual change,
  the error and shortfall outcomes.
- `Finance::Receivables::Analysis` (Brier score of P(collected ≤ 30/60/90 days), late-payment and bad-debt
  confusion matrices) and `Finance::Receivables::Backtest`.
- `Finance::InsightGenerator` (rules; BillieWeather AI only when the operator ticks the billed option and AI is
  available to the workspace).
- Capability gaps are reported, not faked: **no anomaly-detection engine** (the importer keeps identical rows in
  one statement by design), **no payables module** (bills are recurring rules), rules-based AI Insight does not
  mention **card utilisation**, and the Receivables tabs depend on `BILLIE_FEATURE_RECEIVABLES`.

## Operations and limits

Generation runs synchronously (`DemoStudioGenerateJob.perform_now`, about 1–3 s for 12 months, plus about 2–3 s of
evaluation); the job re-checks authorization when it runs. Up to 12 workspaces per operator, 1–24 months of
history. `DemoStudio::Workspaces.cleanup_orphans!` removes synthetic users whose operator account was deleted
(the workspace's `owner_user_id` is nullified, never cascaded). Routes live in `config/routes/demo_studio.rb`,
appended by `config/initializers/demo_studio.rb`.

A full library import takes about 5–16 s locally (D4: 7,048 bank rows, 881 invoices), well inside the Cloud Run request timeout. Importing a profile that already has a workspace opens that workspace instead of creating another; Reset re-imports it. Generation and import refuse to write into a synthetic user that already holds records, so a retried job cannot duplicate rows.

Tests: `test/services/demo_studio/*`, `test/integration/demo_studio_access_test.rb`,
`test/integration/demo_studio_workflow_test.rb`, `test/integration/demo_studio_library_test.rb`. Release and rollback: `docs/operations/DEMO_DATA_STUDIO_RELEASE.md`.
