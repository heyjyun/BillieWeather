# Recurring & Bills redesign — architecture and phasing

Status: in progress, started 2026-12-02, session `claude-c3d3766f`.

## Why

The existing `/app/recurring` page (`Finance::RecurringRulesController`, plain ERB,
`app/views/finance/recurring_rules/`) is a database-admin-style list with a full-page `/new` form.
The product ask is a modern, AI-native page consistent with Accounts & Assets: compact header,
inline Billie panel, schedule-aware financial summary, List/Calendar/Chart views, same-page detail
expansion, a quick-add modal, and AI pattern detection. Full spec: see the task's pasted brief
(not duplicated here).

## What already exists and must be reused, not reinvented

- `Finance::RecurringRule` (`app/models/finance/recurring_rule.rb`) — `template` jsonb holds
  `kind` (`expense|income|transfer`), `amount`, `account_id`, `to_account_id`, `category`,
  `merchant_name`, `project_id`, `note`, `description`. No currency column — currency is the
  account's. `Finance::Domain.next_occurrence` (`app/models/finance/domain.rb`) does correct
  anchored, month-end-safe recurrence math in Ruby; **do not reimplement this** — call it.
- `Finance::RecurringPoster` posts due occurrences idempotently (`(recurring_rule_id, recurring_on, account)`
  uniqueness). `Finance::Ledger#create`/`#create_transfer` is the only path that may ever write a
  transaction.
- Categories: recurring rules already participate in `Finance::Category#rewrite_name!`/`#remove!`
  propagation. Do not create a parallel category system. Transfers' category is forced to
  `tree.transfer_category` at posting time — leave that behavior.
- Fixed Assets: `Finance::FixedAssetCashFlow` can optionally own a `recurring_rule_id`
  (asset → generated rule). Do not break this link; any rule UI must still show "from this asset."
- Billie Command (`app/services/billie_command/`): registry/gateway/handlers are **claimed and
  mid-edit by session `claude-e7c99098`** as of 2026-12-02. Only `recurring.query` (read) exists
  today. New mutation commands must follow the `handlers/budget_set.rb` shape: `prepare` builds an
  editable preview card + `operations`/`versions`, `execute` performs the real write through
  `Finance::RecurringRule`/`Finance::Ledger`, writes `Finance::AuditEvent.record!`, `undo` reverses
  via the stored version digest. **New handler files are safe to add now** (not claimed); wiring
  them into `registry.rb`/`gateway.rb` is blocked until that claim releases — tracked below.
- Global Billie chat: `app/views/shared/_ask_billie_widget.html.erb` + `public/ask-billie-widget.js`
  (floating, `abw-*` classes, `data-abw-*` attrs) is the real conversational component. Page-context
  suggestions already exist for `"recurring_rules"` in `app/services/finance/ask_billie_page_context.rb`.
  The spec wants a *docked, inline* panel on the page itself (same category as `AccountAssistant.tsx`
  on Accounts), not a second chat system — reuse the same backend endpoints
  (`Finance::AssistantController`/`AssistantStreamsController`, SSE) with a page-docked React shell
  instead of (or in addition to) the floating launcher.
- UI conventions confirmed in use elsewhere (`public/billie.css`): `bw-page-heading`, `bw-eyebrow`,
  `bw-heading-actions`, `bw-panel`/`bw-panel-flush`, `bw-form`/`bw-form-grid`/`bw-field`,
  `bw-button[-dark|-outline|-danger-outline|-small]`, `bw-table`, `bw-empty-state`,
  `bw-filter-bar`/`bw-search-field`/`bw-results-heading` (the real "compact toolbar", not a popover),
  `bw-segmented` (nav-link based), native `<details>/<summary>` for collapsible sections, native
  `<dialog class="bw-modal">` + `data-dialog-open="<id>"` wired for free by `public/billie.js`
  (`setupDialogTrigger`) for modals.
- React-mount-point pattern (Accounts, Dashboard): server-render a no-JS fallback into
  `<div id="X" data-...="<json>">`, ship a thin web entry under `clients/universal/web/`, build with
  `clients/universal/scripts/build-overview.mjs`-style script into `public/<x>.js`, mount with
  `createRoot` replacing the fallback children. **This is the pattern for the new Recurring & Bills
  page** — it needs live view switching (List/Calendar/Chart) and a docked chat panel that plain ERB
  can't give us, same as Accounts needed React and Budgets/Categories/Fixed Assets didn't.
- Charts: no charting library exists anywhere in the repo. Hand-rolled inline SVG, as in
  `clients/universal/src/overview/charts.tsx`. Follow that, do not add a dependency.
- Calendar: no existing pattern anywhere. New component, plain React + CSS grid, no dependency.
- Desktop (Tauri): `clients/universal/src/pages/Planning.tsx` currently combines Budgets + Recurring,
  backed by local SQLite (`store.ledger.*`: `recurringRules`, `saveRecurringRule`,
  `setRecurringPaused`, `deleteRecurringRule`, `dueOccurrences`, `postDue`, `skipOccurrence`,
  `previewOccurrences`). Its recurrence math is an **independent TypeScript reimplementation**, not
  shared with `Finance::Domain` — keep both in sync by hand if recurrence semantics change.

## Known pre-existing gaps (confirmed by research, not previously documented)

1. Cross-currency transfer rules are accepted by the current form but **fail forever** on `post_due`
   (no `destination_amount`/`fee` ever reaches `Ledger#create_transfer`). Fixing this is in scope
   (Phase 1, backend).
2. `Finance::CashFlowForecast` never reads `RecurringRule` — purely historical-transaction statistics.
   Wiring recurring schedules into the forecast is a larger change; **out of scope for this pass**,
   documented as a follow-up.
3. `Finance::OverviewData#bills` (dashboard widget) filters to `kind == "expense"` only, by design
   (it's a "bills" widget, not a recurring-everything widget). Leaving as-is; the new page itself
   must treat income/expense/transfer equally, which it does independently of the dashboard widget.
4. No tags on recurring templates. Adding `tags` (array of tag names) to the template is in scope.
5. No dedicated model test for `Finance::RecurringRule`, no TS test for `ledger.ts` recurrence math.

## JSON API contract — AS BUILT (supersedes the original draft below the line)

Everything lives under the existing `resources :recurring_rules, path: "recurring"` routes — **no
route was added**, because `config/routes.rb` is still claimed by `codex-account-sync` as of this
writing (2026-12-02). Existing HTML actions are unchanged; every action gained a `format.json`
branch alongside.

- `GET /app/recurring.json?direction=&category=&account_id=&frequency=&status=active|paused|ended&personal_or_business=&tag=&period=this_month|next_month|quarter|annual|custom&from=&to=`
  → `{ rules: [RuleJSON], summary: SummaryJSON, suggestions: [SuggestionJSON] }`. **The summary and
  suggestions are embedded directly in the index response** — there is no separate
  `/summary.json` or `/suggestions.json` route; `period`/`from`/`to` are just query params on the
  same `index` action. (`currency`/`date_range`/`amount_range` filters from the original draft are
  not implemented — `direction`/`category`/`account_id`/`frequency`/`status`/`personal_or_business`/`tag` are.)
- `POST /app/recurring.json`, `PATCH /app/recurring/:id.json`, `DELETE /app/recurring/:id.json` —
  `template:` permits `kind, amount, account_id, to_account_id, category, tag_names, merchant_name,
  project_id, note, description, destination_amount, fee, amount_kind, estimated_min,
  estimated_max, recording_method, personal_or_business` (it's `tag_names`, a comma-separated
  string exactly like manual-entry's own tag field — **not** a `tags` array; `Ledger#create` reads
  `tag_names` directly, so this avoids a translation layer at posting time). Top-level:
  `name, frequency, interval, start_on, end_on, auto_post`. (`occurrences_limit` from the original
  draft was not implemented — documented as deferred below.)
- `PATCH /app/recurring/:id/toggle.json` — pause/resume, JSON response added.
- `POST /app/recurring/post_due.json` — JSON response added: `{posted, failed: [{name, errors}]}`.
- **Skip/confirm are NOT dedicated routes.** They are `PATCH /app/recurring/:id.json` with a top-level
  `occurrence_action: "skip"` or `"confirm"` param, handled before the normal update logic in the
  `update` action. `confirm` posts exactly the next due occurrence (income "confirm receipt" / expense
  "mark as paid") via `RecurringPoster.call(rules: [rule], only_on: date)`, bypassing the
  `recording_method` auto-post gate (an explicit confirm always works); calling it again once nothing
  is due returns `422 {errors: ["nothing_due"]}`. `skip` advances `next_on` past the next due date
  without posting. **If/when `config/routes.rb` frees up**, promoting these to real
  `POST :id/skip` / `POST :id/confirm` member routes is a pure refactor (controller logic doesn't
  change, just how the action is dispatched) — do that then, and update any frontend call site built
  against this interim shape.
- **There are no suggestion-mutation routes at all**, by design — both suggested actions reuse
  existing, already-routed endpoints instead of needing new ones:
  - *Confirm a suggestion* → `POST /app/recurring.json` (the normal create action) with
    `recurring_rule[template]` fields populated from the `SuggestionJSON` the client already has
    (`name`, `kind`, `category`, `account_id`, `estimated_amount` as `amount`, `frequency`,
    `interval`, `start_on: next_expected_date`). There is nothing rule-specific to call on the
    suggestion itself.
  - *Dismiss a suggestion* → `PATCH /app/next_steps` (an existing, unrelated-looking but
    already-generic AI-Insight endpoint, `Finance::NextStepsController#update`) with body
    `{key: "discover:<SuggestionJSON.dismiss_key>", value: {status: "dismissed"}}`. This writes into
    the existing per-profile `assistant_state` jsonb via `Finance::AssistantFeedback` — no new table,
    no new migration, no new route. `RecurringDetector` reads the same state back out and excludes
    dismissed (or still-deferred) signatures on its next call.

`RuleJSON`: `{ id, uuid, name, kind, category, tag_names, merchant_name, account_id, to_account_id,
amount, destination_amount, fee, amount_kind, estimated_min, estimated_max, frequency, interval,
start_on, end_on, next_on, paused, schedule_status: active|paused|ended, recording_method,
personal_or_business, note, description, auto_post, upcoming: [ISO dates], fixed_asset_cash_flow_id }`.
No top-level `currency` — it's implied by whichever account the rule posts from, same as the model.

`SummaryJSON`: `{ period, from, to, currency, income: {total, estimated}, expenses: {total, estimated},
transfers: {total, estimated}, net_cash_flow: {total, estimated} }` — `total` is a decimal string
already formatted to the reporting currency's places (`Fx::Registry.fixed`), never a raw float.

`SuggestionJSON`: `{ signature, dismiss_key, name, kind, category, account_id, estimated_amount,
amount_range: {min, max} | null, frequency, interval, next_expected_date, confidence,
supporting_transaction_ids }`.

### Backend scope not implemented (deferred, not attempted)

- `occurrences_limit` (end a schedule after N occurrences, spec §9) — not added; `end_on` (a date)
  is the only bound today. Would need a small `RecurringRule` method plus `RecurringPoster`/`due_dates`
  changes to stop at a count instead of (or in addition to) a date; no migration needed (jsonb).
- `Finance::CashFlowForecast` still never reads `RecurringRule` (pre-existing gap, noted above) —
  schedule-aware summary (this doc's `RecurringSummary`) and the forecast remain two separate
  calculations. Forecast integration is real scope, not a quick follow-up.
- Amount/date-range filters (`amount_min`/`amount_max`/`date_from`/`date_to`/`currency`) from the
  original filter draft are not implemented on `GET recurring.json` — only the filters listed above.
- No automated matching of `smart_match` rules against imported statement rows (spec §13's actual
  "smart match" behavior) — `smart_match` currently behaves identically to `auto_record` (both post
  unconditionally on `post_due`/auto-post). This is flagged explicitly rather than silently claimed
  as working, per the "no mock-only controls" rule.

## Phasing

1. **Backend** (this session, label `claude-c3d3766f`): fix the transfer-FX gap, add
   `tags`/`amount_kind`/`estimated_min`/`estimated_max`/`recording_method`/`personal_or_business` to
   the template, add `Finance::RecurringSummary` (period-aware), `Finance::RecurringDetector`
   (deterministic pattern detection over posted transactions), new JSON endpoints above, tests.
2. **Billie Command handlers** (new files only, no registry/gateway edits yet): `recurring.create`,
   `recurring.update`, `recurring.pause`, `recurring.skip`, `recurring.confirm` following
   `BudgetSet`'s prepare/execute/undo shape. Document the exact `Registry::Command` entries to add
   once `app/services/billie_command/registry.rb` is released by `claude-e7c99098`.
3. **Web frontend**: new React-mounted page (`clients/universal/web/recurring.tsx` entry →
   `clients/universal/src/recurring/*`), consuming the JSON contract: header, docked Billie panel,
   financial summary + period selector, nav/filter toolbar, List/Calendar/Chart views, quick-add
   modal (segmented Expense/Income/Transfer, collapsed advanced `<details>`-style section), empty
   state + quick-start templates, same-page detail expansion, detection review bar.
4. **Desktop parity**: split a dedicated Recurring page out of `Planning.tsx` reusing the shared
   `clients/universal/src/recurring/*` components against the local-SQLite backend, add the missing
   `confirm`/tags/amount_kind support to `ledger.ts`.
5. **Integration pass + tests** across backend/web/desktop; update this doc with final status.

## Phase 1 (backend) — status

Shipped on `main` (commits `a305fec`, `5ed7180`, `ac3d9bb`, `85abade`):

- Cross-currency transfer gap fixed: `destination_amount`/`fee` permitted and, for a transfer
  between accounts of different currencies, `destination_amount` is now required at save time
  (`destination_amount_required` error) rather than accepted and left to fail forever at
  `post_due`. Form updated to match (`_form.html.erb`).
- Template extended (jsonb, no migration): `tag_names`, `amount_kind`
  (`fixed|variable|estimated|unknown`), `estimated_min`/`estimated_max`, `recording_method`
  (`smart_match|auto_record|confirm_before_recording|forecast_only`), `personal_or_business`.
  `amount_kind: "unknown"` is never coerced to a $0 transaction or a $0 forecast line — it's
  excluded from `RecurringSummary` totals (with `estimated: true` on the bucket) and the schedule
  itself is forced to `confirm_before_recording`/`forecast_only` at save time (an unknown-amount
  rule can never silently auto-post).
- `RecurringRule#schedule_status` (active/paused/ended) added.
- `RecurringPoster` now skips `confirm_before_recording`/`forecast_only` rules on `post_due` and
  page-open auto-post, but still posts them through the new explicit per-occurrence `confirm`
  action (`only_on:` param) — matches spec §12/§13's schedule-status vs. occurrence-status and
  recording-method distinctions.
- `Finance::RecurringSummary`: schedule-aware per-period totals, see "JSON API contract — AS BUILT"
  above for the exact shape and "Backend scope not implemented" for what it doesn't do yet.
- `Finance::RecurringDetector`: deterministic pattern detection (BAIE System 0/1, no LLM call),
  dismissal via the existing `Finance::AssistantFeedback`/`next_steps` mechanism (no new table).
- JSON added to every existing action (`index/create/update/destroy/toggle/post_due`) plus the
  `occurrence_action` skip/confirm multiplex — see "JSON API contract — AS BUILT" for why these
  aren't dedicated routes (`config/routes.rb` claimed by `codex-account-sync` throughout this work).
- Tests: `test/services/finance/recurring_summary_test.rb` (8), `recurring_detector_test.rb` (5),
  `test/integration/finance_recurring_rules_json_test.rb` (6) — all passing, plus confirmed no
  regressions in `finance_manual_bookkeeping_test.rb`, `finance_fixed_assets_test.rb`,
  `finance_person_today_test.rb`, and a throwaway all-locales render check on the new/edit forms
  (not committed — this doc's own passing-test record is the durable evidence). `standardrb` clean
  on every file touched. Ran against the local test Postgres only; Neon/Production untouched.
- Scope not implemented: see "Backend scope not implemented" above (`occurrences_limit`,
  `CashFlowForecast` integration, amount/date-range filters, real `smart_match` statement matching).

## Blockers

- `app/services/billie_command/{registry.rb,gateway.rb,execution/validator.rb,system_one/lexicon.rb,
  learning/sample_collector.rb,observability/event_stream.rb,handlers/budget_set.rb,
  handlers/account_create_batch.rb}` claimed by `claude-e7c99098` as of 2026-12-02 — blocks
  registering the new `recurring.*` mutation commands. New handler files proceed regardless; the
  registry entries are written here for drop-in once released.

## Billie Command entries to add once registry.rb is unclaimed

Five handler files exist now (`app/services/billie_command/handlers/{recurring_create,
recurring_update,recurring_pause,recurring_skip,recurring_confirm}.rb`, plus the
`SingleRecurringRule` lookup concern), following `BudgetSet`'s `prepare`/`execute`/`undo` shape,
each writing `Finance::AuditEvent.record!`. Covered by
`test/services/billie_command/handlers/recurring_handlers_test.rb` (6 tests, run directly against
the handlers — `Registry`/`Gateway` are bypassed since they're mid-edit elsewhere). Decisions made
while building them:

- `recurring.pause`/`recurring.resume` are **one handler class, two command ids** — the same shape
  `budget.create`/`budget.update` already use on `BudgetSet` — so each command keeps its own
  natural-language `description`/`examples` rather than a single generic `recurring.toggle`.
- `recurring.create`'s transfer kind refuses cross-currency outright (`raise Refused,
  "transfer_cross_currency"`), matching `transfer_create.rb`'s existing behavior for one-off
  transfers, rather than reproducing the pre-existing bug where a cross-currency recurring
  transfer is accepted and then fails forever on every `post_due` (see "Known pre-existing gaps"
  above).
- `recurring.skip` recomputes the date advance itself via `Finance::Domain.next_occurrence`
  instead of calling a `RecurringRule#skip!` method, because no such method exists yet on `main`
  and that model file is owned by a different part of this effort while this was written. If a
  `#skip!` method lands on the model later, this handler should be simplified to call it instead.
- `recurring.confirm` has **no undo** (`undo: "none"` below) — by the time someone would want to
  undo a confirmed/posted occurrence it may already be reconciled against an imported statement;
  `Finance::Ledger`'s own delete (from the Transactions page) is the supported way to remove it.
- Account/kind are not editable via `recurring.update` — changing either is close enough to "a
  different rule" that ending the old one and creating a new one is the safer, clearer path via
  commands; the Recurring & Bills page's own edit form can still change everything.
- Param naming follows existing precedent exactly: `kind` (not `transaction_type` —
  `recurring_query.rb`/the model's own `template["kind"]` already use `kind` for the 3-way
  expense/income/transfer value), `account` for a single-account kind, `from_account`/`to_account`
  for transfers (matching `transfer_create.rb`), `category_hint` (matching
  `transaction_create.rb`'s categorizer-eligible hint field, not a bare `category`), `merchant`,
  and a generic `rule` reference field (resolved by name/merchant text via `SingleRecurringRule`,
  mirroring `SingleTransaction`'s `transaction_id`/query resolution) for update/pause/resume/skip/confirm.

Ready-to-paste `Registry::Command` entries (append to the command list in `registry.rb`; adjust
`P`/`Param` constructor usage if that shape has changed since 2026-12-02):

```ruby
Command.new(id: "recurring.create", type: "mutation", module_id: "recurring",
  description: "Create a new recurring income, expense, or transfer schedule.",
  params: [
    P.new(name: "kind", type: "enum", required: true, values: %w[expense income transfer]),
    P.new(name: "amount", type: "decimal", required: true),
    P.new(name: "account", type: "account", description: "Required unless kind is transfer."),
    P.new(name: "from_account", type: "account", description: "Required when kind is transfer."),
    P.new(name: "to_account", type: "account", description: "Required when kind is transfer."),
    P.new(name: "category_hint", type: "text"),
    P.new(name: "merchant", type: "text"),
    P.new(name: "frequency", type: "enum", values: Finance::Domain::FREQUENCIES),
    P.new(name: "interval", type: "integer", min: 1, max: 365),
    P.new(name: "start_on", type: "date"),
    P.new(name: "end_on", type: "date"),
    P.new(name: "name", type: "text", max: 60)
  ],
  risk: "medium", confirmation: "confirm", undo: "yes", handler: "RecurringCreate",
  examples: ["Add my monthly rent of $1,500 on the first day of each month",
    "I receive $4,000 in salary on the 28th of every month",
    "Transfer $500 to my savings account every month"])

Command.new(id: "recurring.update", type: "mutation", module_id: "recurring",
  description: "Change the amount, category, frequency, interval, end date, or name of an existing recurring schedule.",
  params: [
    P.new(name: "rule", type: "text", required: true, description: "Name or merchant text identifying the rule."),
    P.new(name: "new_amount", type: "decimal"),
    P.new(name: "new_category", type: "category"),
    P.new(name: "new_frequency", type: "enum", values: Finance::Domain::FREQUENCIES),
    P.new(name: "new_interval", type: "integer", min: 1, max: 365),
    P.new(name: "new_end_on", type: "date"),
    P.new(name: "new_name", type: "text", max: 60)
  ],
  risk: "medium", confirmation: "confirm", undo: "yes", handler: "RecurringUpdate",
  examples: ["Change my internet bill to $65 starting next month", "Rename my Netflix subscription to Streaming"])

Command.new(id: "recurring.pause", type: "mutation", module_id: "recurring",
  description: "Pause a recurring schedule so it stops posting until resumed.",
  params: [P.new(name: "rule", type: "text", required: true)],
  risk: "medium", confirmation: "confirm", undo: "yes", handler: "RecurringPause",
  examples: ["Pause my gym membership payments", "Pause the Netflix subscription"])

Command.new(id: "recurring.resume", type: "mutation", module_id: "recurring",
  description: "Resume a paused recurring schedule.",
  params: [P.new(name: "rule", type: "text", required: true)],
  risk: "medium", confirmation: "confirm", undo: "yes", handler: "RecurringPause",
  examples: ["Resume my gym membership", "Unpause the Netflix subscription"])

Command.new(id: "recurring.skip", type: "mutation", module_id: "recurring",
  description: "Skip the next occurrence of a recurring schedule without posting it.",
  params: [P.new(name: "rule", type: "text", required: true)],
  risk: "medium", confirmation: "confirm", undo: "yes", handler: "RecurringSkip",
  examples: ["Skip next month's gym payment", "Skip the next Netflix charge"])

Command.new(id: "recurring.confirm", type: "mutation", module_id: "recurring",
  description: "Post the next due occurrence of a recurring schedule now (confirm receipt of income, or mark an expense/transfer as paid).",
  params: [P.new(name: "rule", type: "text", required: true)],
  risk: "medium", confirmation: "confirm", undo: "none", handler: "RecurringConfirm",
  examples: ["Confirm my salary arrived", "Mark my rent as paid"])
```

## Phase 3 (web frontend) — status

Shipped on `main` (commits `4c70cc6`, `136491c`, `5f44edb`):

- `clients/universal/src/recurring/{model,backend,recurringMessages}.ts` and
  `{RecurringPage,RecurringList,RecurringCalendar,RecurringCharts,QuickAddRecurring,
  RecurringAssistant,RecurringEmptyState}.tsx` + `recurring.css` — the full page: header, docked
  Billie panel, schedule-aware summary + period selector, All/Income/Expense/Transfer nav with
  expense sub-groups, independent List/Calendar/Chart view selector, `bw-filter-bar` toolbar,
  same-page detail panel with kind-aware actions, native-`<dialog>` quick-add modal (segmented
  kind control — the first in-form one in this repo; `<details>` advanced section), empty state +
  quick-start template grid. Calendar and charts are new components (no prior pattern existed for
  either); charts are hand-rolled inline SVG, no new dependency, following
  `src/overview/charts.tsx`'s convention.
- `clients/universal/web/recurring.tsx` + `recurringBackend.ts`: the React-mount-point entry and a
  CSRF-protected fetch adapter against the JSON contract above, plus the **real, verified** Ask
  Billie SSE stream (`POST assistant/stream`, events `start`/`delta`/`done`/`error`, body
  `{question, page}` — read directly from `Finance::AssistantController`/`AssistantStreamsController`,
  not guessed) for Natural-Language-to-Answer. `backend.command` (Natural-Language-to-Action
  preview/confirm) is wired to accept optional `commandPreview`/`commandConfirm` endpoint URLs from
  the server payload and is `undefined` when absent — `RecurringAssistant.tsx` already degrades to
  Q&A-only (works today via `recurring.query` + Ask Billie) and lights up the preview/confirm UI
  with no further changes once `registry.rb` unblocks and those endpoints exist. **No route for
  `BillieCommandsController`'s `interpret/clarify/confirm/cancel/undo` actions was found in
  `config/routes.rb` as of this writing** (the controller exists, mid-edit, but isn't mounted yet) —
  do not assume a fixed path for it; wire it through the server payload once it's actually routed.
- `clients/universal/scripts/build-overview.mjs`: new bundle entry, verified it produces
  `public/recurring-bills.js`/`.css`. `npx tsc --noEmit` and `npx vitest run test/recurring` (2
  files, 5 tests) both clean.
- **Not done / stubbed**: reminder preferences (disabled input, "coming soon" — no backend field
  exists for this anywhere); non-English copy (English only, `pageCopy()` falls back for the other
  five languages until translated); `fixed_asset_cash_flow_id` is always `null` in the ERB draft's
  payload (needs the same `Finance::FixedAssetCashFlow` join the live ERB view already does);
  desktop (Tauri) parity (Phase 4, not started).
- **Integration TODO** (the real `app/views/finance/recurring_rules/index.html.erb` is owned by the
  concurrent backend task, so this could only be written as a scratch draft,
  `index.html.erb.NEW-DRAFT`): merge the `#recurring-bills` mount div + payload into the real view;
  reconcile skip/confirm — the live controller snapshot observed while building this already
  implements them via a `PATCH .../:id` `occurrence_action` param on the existing update action,
  not the dedicated `POST :id/skip`/`POST :id/confirm` routes this draft and `recurringBackend.ts`
  assume; pick one shape and make the Rails routes and `recurringBackend.ts` agree; confirm the
  actual `summary`/`suggestions`/`confirmSuggestion`/`dismissSuggestion` route names and JSON key
  names the backend task landed on match this doc's contract (reconcile any drift here, this
  section, before closing out Phase 5).

## Phase 5 (integration pass) — status

Shipped on `main` (commit `c6ea2f9`), resolving every item in Phase 3's "Integration TODO":

- Merged the `#recurring-bills` mount div into the real `index.html.erb`/controller: `index` now
  computes `@summary`/`@suggestions`/`@asset_sources` once and the controller exposes
  `rule_json`/`suggestion_json` as `helper_method`s, so the SSR payload and every later AJAX
  response are built from the exact same code — they cannot drift from each other by construction.
  Deleted the scratch `index.html.erb.NEW-DRAFT`.
- Rewrote `recurringBackend.ts` against what the backend actually shipped (not the original draft):
  `summary()`/`suggestions()` re-fetch the `list` endpoint (no dedicated routes exist);
  `skip()`/`confirmOccurrence()` are `PATCH update` with `occurrence_action`; `confirmSuggestion()`
  builds a `RuleDraft` from the suggestion's own fields and calls the normal `create`;
  `dismissSuggestion()` PATCHes `finance_next_steps_path` with `{key: "discover:<dismissKey>",
  value: {status: "dismissed"}}`. Removed the now-nonexistent endpoint URLs from
  `RecurringEndpoints` (`summary`, `skip`, `confirm`, `suggestions`, `confirmSuggestion`,
  `dismissSuggestion`) — all folded into `list`/`update`/`nextSteps`.
- Fixed a real request-body bug: `create`/`update` now nest the payload under `recurring_rule` (Rails'
  `params.require(:recurring_rule)`) instead of posting it flat, and use `tag_names` (the field the
  backend actually persists and reads at posting time) instead of `tags`. The original draft would
  have 422'd on every single create/update call.
- Fixed `Suggestion`'s shape to match `suggestion_json` exactly: `amount_range` is a `{min, max}`
  object (not split `amount_range_min`/`amount_range_max` fields), dismissal needs the separate
  numeric `dismiss_key` (not `signature` — added `dismissKey`/`accountId` to the `Suggestion` type,
  since confirming a suggestion into a real rule needs the account to resolve its currency).
- **Fixed a frequency-semantics gap that would have broken every save**: `Finance::RecurringRule`
  only stores one of `Finance::Domain::FREQUENCIES` (`daily|weekly|monthly|yearly`) plus a plain
  integer `interval` — there is no `biweekly`/`twice_monthly`/`quarterly`/`annually`/`custom` value
  anywhere server-side. `QuickAddRecurring.tsx` (built independently, against the product brief's
  prose list of recurrence options rather than the server's actual enum) had invented exactly those
  five extra values as its `Frequency` type. Fixed by narrowing `Frequency` to the canonical four and
  turning the richer wording into **UI-only presets** (`PRESET_SCHEDULES` in `QuickAddRecurring.tsx`)
  that resolve to a real `{frequency, interval}` pair — e.g. "Every two weeks" → `{weekly, 2}`,
  "Quarterly" → `{monthly, 3}` — plus a "Custom" mode exposing the unit/interval directly. "Twice a
  month" has no single-rule representation at all (frequency+interval produces one date per cycle,
  never two), so choosing it creates **two linked monthly rules** (day 1 and day 15) instead of
  silently saving something that doesn't do what it says; `RecurringList`'s frequency column now
  renders `frequencyText()` (e.g. "Every 2 weeks") instead of the raw server value.
- Passed `accounts` into `webRecurringBackend()` (needed for the suggestion-confirm currency lookup)
  and rebuilt `public/recurring-bills.js`/`.css`.
- **Verified**: `npx tsc --noEmit` clean; `node clients/universal/scripts/build-overview.mjs`
  rebuilds the bundle; `npx vitest run test/recurring` (2 files, 5 tests) passes unchanged (the
  "twice a month" double-create path is exercised by `RecurringPage`, not the existing
  `QuickAddRecurring` unit tests — not separately covered yet, noted below); the Rails suite
  (`finance_recurring_rules_json_test.rb`, `recurring_summary_test.rb`, `recurring_detector_test.rb`,
  plus `finance_manual_bookkeeping_test.rb`/`finance_fixed_assets_test.rb` for regressions) —
  **46 tests, 850 assertions, 0 failures**; `standardrb` clean.

### Still open after Phase 5

- **`registry.rb`/`gateway.rb` wiring for the five `recurring.*` commands** is the one remaining
  hard blocker — still claimed/mid-edit by `claude-e7c99098` as of this writing. Everything needed
  to finish it is above ("Billie Command entries to add once registry.rb is unclaimed"); it's a
  paste-in plus a handler-name lookup registration, not new design work.
  `app/controllers/finance/billie_commands_controller.rb`'s routes also still don't exist in
  `config/routes.rb` (claimed by `codex-account-sync` throughout) — needed before
  `RecurringAssistant.tsx`'s NL-action preview/confirm path can ever light up on web, independent of
  the registry entries themselves.
### Phase 4 (desktop parity) — status

Desktop (the Tauri `clients/universal` app) now has its own "Recurring & Bills" page, mounting the
SAME shared `src/recurring/*` components as the website, backed by the local SQLite ledger instead of
Rails JSON.

- **No new SQLite migration.** `recurring_rules.template` (migration `0007_ledger.sql`) is already a
  flexible JSON `TEXT` column, exactly like Rails' `jsonb` — the new fields (`amountKind`,
  `estimatedMinCents`/`estimatedMaxCents`, `recordingMethod`, `personalOrBusiness`,
  `destinationAmountCents`, `feeCents`) are just new keys inside it.
- `services/ledger.ts`: extended `RecurringTemplate`, added `recurringRecordingMethod()`/
  `recurringNeverAutoPosts()` helpers (mirroring `RecurringRule#recording_method`/`#never_auto_post?`),
  gated `saveRecurringRule()` so an "unknown" amount requires `confirm_before_recording`/
  `forecast_only` (same two-step as Rails: validates with a placeholder amount, persists the real,
  possibly-zero one), added `confirmOccurrence(id, today?)` (posts exactly one due occurrence now,
  bypassing the auto-post gate — the local equivalent of `RecurringPoster.call(..., only_on:)`),
  excluded never-auto-post schedules from `dueOccurrences()`/`postDue()`, and added `recurringSummary()`
  — a schedule-aware period summary ported directly from `Finance::RecurringSummary` (same bounds
  math for `this_month`/`next_month`/`quarter`/`annual`/`custom`, same per-rule "actual occurrence
  dates × amount, converted once at today's rate" logic, transfers excluded from `net_cash_flow`,
  paused rules contribute nothing). Uses the existing `fxLedger.ts`/`fxCache.ts`/`convertFx` machinery
  for the currency conversion, not a new one.
- `recurring/localBackend.ts` (new): implements `RecurringBackend` against `store.ledger.*`.
  - `list`/`create`/`update`/`destroy`/`toggle`/`skip`/`confirmOccurrence`/`postDue`/`summary`: full
    parity with the website's contract, field for field.
  - **`suggestions()` returns `[]`.** `Finance::RecurringDetector`'s deterministic grouping heuristics
    (by merchant/amount/category, inferring a schedule from posted history) are **not reimplemented**
    against the local ledger in this pass — a deliberate scope cut, written down rather than half-built.
    `confirmSuggestion`/`dismissSuggestion` stay implemented for interface parity but are unreachable
    while the list is always empty (the review bar never shows on desktop today).
  - `command` stays `undefined` — same reason as web: `recurring.*` isn't registered in
    `BillieCommand::Registry` yet, and there is no local command engine on desktop regardless.
  - `ask()` calls the server's non-streaming `services/aiConversation.ts` (`askWebsiteLedger`) and
    delivers the whole answer as one `onToken` call (no SSE on desktop). **Gated the same as
    `components/AskBilliePanel.tsx`'s `Conversation`:** nothing is sent until
    `status.askBillie.permission === "allowed"` — the first build of this method sent the question
    unconditionally once a token existed, which would have skipped the one-time consent decision that
    every other Ask Billie surface requires; caught by `test/privacy.test.ts`'s closed allowlist of
    `askWebsiteLedger` callers, fixed before shipping, and the allowlist updated to name this file with
    the reason.
  - Cross-currency transfer execution (`destinationAmountCents`/`feeCents`) is stored for
    forward-compatibility only, same as the website — `createEntry`/`EntryInput` has no destination-
    amount/fee path on desktop at all yet, a larger pre-existing gap affecting every transfer, not
    specific to recurring rules.
- `pages/Recurring.tsx` (new): mirrors `pages/Accounts.tsx`'s composition pattern (`localBackend`
  built once via `useState`, live `accounts`/`getToken` read through refs so the backend closure
  always sees the current render's values without being recreated).
- **Retired `pages/Planning.tsx`** (and its test): since Budgets already moved to its own
  `pages/Budgets.tsx` in an earlier pass, Planning's only remaining content *was* the recurring
  section — once that moved to `pages/Recurring.tsx`, Planning was dead weight, not a page to keep
  around split in two. Repointed every reference: `App.tsx`'s `Page` union/`PAGE_MODULES`/page-switch/
  `NextStep` list, `components/NextStep.tsx`'s `recurring` suggestion and page-name mapping,
  `pages/Dashboard.tsx`'s `bills`/`budget` quick actions (the latter was a **pre-existing dangling
  bug**, found while touching this line: `action === "budget"` navigated to `planning`, which has had
  no budget UI since Budgets got its own page — fixed to `go("budgets")`), `pages/Manual.tsx`'s tool
  list, and `packages/shared-types/schema/module-catalog.json`'s `recurring` module
  `destination.app` (was `"planning"`, now `"recurring"`). The `m.ledger.planning`/`m.ledger.nav.planning`
  i18n keys were left alone (their *text* already correctly says "Recurring & Bills" in every locale;
  only the internal key name is stale) — renaming an i18n key across 7 locale files for a cosmetic
  consistency gain wasn't worth doing in this pass; noted here for whoever next touches `i18n/ledger.ts`.
- **Found and fixed one pre-existing, unrelated-to-recurring bug while verifying the full suite:**
  `RecurringPage.tsx` (built in Phase 3) used `window.confirm()` for the delete-schedule
  confirmation. `window.confirm` is asynchronous in the apps (it returns a Promise there, which a bare
  `if` always takes as "yes" before the person has answered) — `test/accessibility.test.tsx`'s
  "uses no browser dialogs" scan catches exactly this. Replaced with the same in-page
  `role="alertdialog"` pattern `accounts/AccountsPage.tsx`/`AccountTable.tsx` already use (local
  `confirmingDestroy` state, reset when the selected rule changes).
- **Verified**: `npx tsc --noEmit` clean across `clients/universal`. Full `npx vitest run`: **2053
  passed, 7 skipped, 1 unrelated pre-existing failure** (`packages/billie-commands/test/webBuild.test.ts`
  — stale build output against `claude-e7c99098`'s uncommitted, unrelated `packages/billie-commands`
  changes; not touched by this pass). New `test/recurring/localBackend.test.ts` (5 tests, real
  disposable in-memory SQLite via `test/helpers.ts`'s `newStore()`, no mocks): amount-kind/estimated-
  range/recording-method/personal-or-business round-tripping through create+list; the unknown-amount
  recording-method gate; `confirmOccurrence` posting exactly one occurrence, refusing a not-yet-due
  one, and never double-posting the same date on repeat confirms; `postDue` posting a `smart_match`
  schedule while skipping a sibling `confirm_before_recording` one; and the summary invariants (one
  occurrence's worth for `this_month`, not ×12; a 12-month rolling window producing 13 monthly
  occurrences, not a naive `×12`; transfers reported but excluded from `net_cash_flow`; a paused rule
  contributing nothing). Did **not** build or launch the native Tauri app bundle to visually verify —
  against repo policy; stated plainly rather than claimed.

### Still open after Phase 4

- **`registry.rb`/`gateway.rb` wiring for the five `recurring.*` commands** is still the one remaining
  hard blocker on both platforms — still claimed/mid-edit by `claude-e7c99098` as of this writing.
  Everything needed to finish it is in "Billie Command entries to add once registry.rb is unclaimed"
  above.
- **Local (desktop) recurring-pattern detection is not implemented** (`suggestions()` always returns
  `[]]`). Reimplementing `Finance::RecurringDetector`'s grouping heuristics against the local SQLite
  `transactions` table is real, separately-scoped work if the owner wants desktop parity there too.
- Cross-currency transfer execution remains unwired on desktop for recurring rules, same as every
  other transfer — a pre-existing, larger gap, not newly introduced or newly scoped into this task.
- No end-to-end desktop UI test (RecurringPage mounted with `localBackend`) exists yet — only
  `localBackend.ts` itself is covered directly; `src/recurring/*`'s own component tests (shared with
  web) already cover the UI layer generically.
- No automated test exercises the "twice a month → two linked rules" path end-to-end (unit tests
  cover the pieces it's built from: `isUnknownAmount`/model helpers, and the Rails side's
  `frequency`/`interval` handling generically — but not this specific client-side behavior).
- Everything else listed in "Backend scope not implemented" and Phase 3's "Not done / stubbed" above
  is unchanged by this pass.

## Completion and Integration Phase (2026-12-02, continuing from Phase 4)

A second round closing most of the "Still open after Phase 4" list above, run as one coordinating
session plus three parallel forks against disjoint file sets (claims checked before and after each).

- **Billie Command registry wiring — done.** `registry.rb`/`gateway.rb` were unclaimed by the time
  this round started. The five `recurring.*` entries (plus the already-registered `recurring.query`)
  are now in `Registry::COMMANDS`, pointing at the Phase 2 handlers unchanged — the handler/gateway
  contract held steady, so no handler code needed to change, and `recurring.resume` reuses the
  `RecurringPause` handler (same two-ids-one-handler pattern as `budget.create`/`budget.update` →
  `BudgetSet`). System 2's prompt compiler reads `Registry.available_for(user)` dynamically, so no
  prompt/gateway change was needed either. Gateway-level tests exercise the full preview → confirm →
  execute → audit → undo lifecycle for all six commands through the real pipeline (System 2 mocked,
  same convention as every other command), in both English and Chinese input text. Commit `a14b58bf`.
- **occurrences_limit (installment schedules) and amount/date/currency filters — done.**
  `RecurringRule#occurrence_limit` (stored in the existing `template` jsonb as `occurrences_limit` —
  no migration) caps `due_dates`/`upcoming`, and `schedule_status` reports `"ended"` once reached, the
  same mechanism serving both open-ended (`end_on`) and fixed-count (`occurrences_limit`) schedules.
  `GET recurring.json` now honors `amount_min`/`amount_max`/`date_from`/`date_to`/`currency` (sent by
  the frontend since Phase 3, silently ignored server-side until now). The frontend's compact filter
  bar gained a "More filters" `<details>` for these plus `tag`/`frequency`/`personal_or_business` —
  copy for all of these was already provisioned in `recurringMessages.ts` since Phase 3 but never
  rendered. `occurrencesLimit`/`occurrencesPosted` are now shown in the rule detail panel. Commits
  `1c293e8c`, `6399e761` (the latter also renames the wire key `occurrence_limit` → `occurrences_limit`
  to match the frontend's pre-existing plural naming instead of the other way around).
- **Cash-flow forecast integration — done** (background fork). `Finance::CashFlowForecast`'s three
  engines (linear/Prophet/Chronos) now exclude `recurring_rule_id`-tagged transactions from their
  statistical baseline and add a deterministic layer on top for each active rule's known future
  occurrences (skipping already-posted dates, excluding transfers outright, never coercing an unknown
  amount to zero, using the estimated range's midpoint for variable/estimated amounts, converting
  through the forecast's existing FX snapshot). `has_history`/stale-history messaging still looks at
  all transactions, recurring-sourced included. New assumption lines name the inclusion and any
  excluded unknown-amount rules. 14/14 tests pass (6 new + 8 pre-existing), independently re-verified
  in an isolated `git archive` export. English-only new locale keys; the other 5 locales fall back to
  English (follow-up). Commit `f6efa1d5`.
- **Desktop recurring-pattern detection — done** (background fork). `localBackend.ts`'s
  `suggestions()` no longer always returns `[]`: it ports the Ruby detector's grouping heuristic
  (median-gap/tolerance interval detection, frequency mapping, variable-amount/confidence scoring)
  against the local ledger's existing `ledgerEntries()`/`recurringRules()` reads, with no changes to
  `ledger.ts` (claimed and being actively committed to by another session throughout). Two honest,
  documented divergences forced by `ledgerEntries()` not exposing `description`/`recurring_rule_id`:
  grouping falls back to category (not a normalized description) when there's no merchant name, and
  "already has a rule" is approximated by matching a candidate's signature against existing rules'
  templates rather than a persisted transaction↔rule link. 7/7 `localBackend.test.ts` tests pass (5
  pre-existing + 2 new); a full-suite run confirmed the 24 pre-existing unrelated failures elsewhere
  (module-catalog/sidebar-ordering and `packages/billie-commands/test/webBuild.test.ts`, all tied to
  other sessions' concurrent/uncommitted work) do not touch recurring code. Commit `6064e9fa`.
- **Desktop cross-currency transfer execution — still a confirmed, documented gap, not fixed.** The
  same fork re-verified this is real and unchanged: `ledger.ts`'s `createEntry()` transfer branch
  (around line 1142–1176) builds both legs from one amount via `transferLegs(input.amountCents)`
  (equal-magnitude, opposite-signed) and never checks `account.currency === to.currency`, so a
  cross-currency transfer is silently accepted and records the *same* cents value under both
  currencies (e.g. 100.00 USD becomes a +100.00 "EUR" leg) — a value-correctness bug affecting every
  transfer type on desktop, not specific to recurring rules, and pre-existing rather than introduced
  by this task. Not fixed here: `ledger.ts` is actively claimed and being committed to by
  `claude-e7c99098` throughout this round, a live ownership conflict rather than a stale claim.
  Recommended smallest fix for whoever owns that file next: add `toAmountCents?: number | null` to
  `EntryInput`, require it via a new `entryProblems` code when the two accounts' currencies differ,
  and use it for the `to` leg instead of `legs.to` — no new migration, since each leg already has its
  own `amount_cents`/`currency` columns.
- **Smart Matching / reconciliation — done** (background fork). `Finance::RecurringMatcher` reuses
  `Finance::Transaction`'s existing `recurring_rule_id`/`recurring_on` columns (no new table): before
  `RecurringPoster` posts a `smart_match` rule's due occurrence, it asks the matcher for a real
  transaction (statement import, manual entry, receipt scan, account sync) that plausibly already is
  that bill. A confident, unambiguous candidate is linked instead of posting a duplicate; an ambiguous
  or merely-plausible one is held pending (nothing posted, `next_on` not advanced past it) and
  surfaced as a dismissable match suggestion on the page (confirmed via a new `confirm_match`
  occurrence action, which re-evaluates server-side rather than trusting the client's chosen
  transaction id blindly); a true zero-candidate case posts normally, identical to `auto_record`
  (which the matcher never touches). Scoring: exact account match required; tight tolerance (2%, $1
  floor) for `amount_kind: "fixed"`, the template's estimated range (with slack) for
  `variable`/`estimated`, a flat score for `unknown`; a 5-day date window. Dismissal reuses
  `Finance::AssistantFeedback` under a `"recurring:<key>"` namespace, distinct from
  `RecurringDetector`'s `"discover:<id>"` so the two review bars' dismissals never collide. Frontend:
  a second review bar on `RecurringPage.tsx` mirroring the existing pattern-suggestions one;
  `RecurringBackend`'s match-suggestion methods are deliberately optional so `localBackend.ts` (not
  touched by this fork) still satisfies the interface until desktop reconciliation is built as a
  follow-up. 34/34 tests pass (10 new matcher unit tests + 2 new integration tests + the full existing
  detector/summary/integration regression set), independently re-verified by me in an isolated
  `git archive` export; `tsc --noEmit` and `vitest run test/recurring` (12/12) both clean. Order-
  independence (regardless of whether the recurring due-date pass or the real transaction's import
  happens first) comes from scanning the live pool of unlinked transactions on demand rather than
  hooking any import/sync write path, so none of those other sessions' files needed to be touched.
  Commit `ec5f8ea0`.
- **Localization — done** (background fork, resumed once after an account-level rate limit interrupted
  it mid-task; no work was redone). `recurringMessages.ts` now follows `accounts/pageMessages.ts`'s
  `Record<locale, PageMessages>` pattern with full parallel translations for zh-CN, zh-TW, ja, ko, es
  (title/nav/filters/list/status/detail/empty-state/pattern-detection/smart-match review
  bar/quick-add/assistant/context bar), all `{placeholder}` tokens preserved; `pageCopy()` now looks up
  by locale instead of always returning English, with no caller changes needed since
  `RecurringPage.tsx` already threaded the user's locale through. The two new forecast assumption keys
  (`forecast_recurring_included`/`forecast_recurring_unknown_excluded`) are now translated in all 5
  `config/locales/billie_finance_backend.*.yml` files, matching the register of their existing
  `forecast_*` neighbors. Terminology grounded against `billie_tax.*.yml` and
  `accounts/pageMessages.ts`'s own translations. 12/12 `test/recurring` tests and `tsc --noEmit`
  independently re-verified clean in an isolated `git archive` export. Commit `2dd8fa23`, deployed to
  Development (build 660).

### Remaining scope after the Completion and Integration Phase

- **Real bank-statement-level reconciliation heuristics beyond amount/date/account scoring** (e.g.
  counterparty name normalization across statement formats) were intentionally not built — the
  `RecurringMatcher` scoring above is deliberately simple and auditable rather than a second
  classification model, consistent with "no unnecessary LLM calls for routine processing."
- **Desktop smart-match reconciliation** is not built (`localBackend.ts`'s interface accepts it
  optionally; desktop pattern *detection* is done, reconciliation is not — a separate, larger piece of
  work on top of the already-documented local-ledger read limitations).
- **Desktop cross-currency transfer execution** remains the pre-existing, documented gap above —
  blocked on `ledger.ts` ownership, not on anything in this phase.
- Everything listed as "Still open after Phase 4" that isn't called out as done above — NL support for
  installment/occurrences_limit creation (the registry's `recurring.create` params don't yet expose
  `end_on`'s installment-count sibling) and an end-to-end desktop UI test mounting `RecurringPage`
  with `localBackend` — remains open.

## Final Closure and Cross-Platform Parity Phase (2026-12-02, continuing from the Completion and Integration Phase)

A third round, closing most of the remaining-scope list above and the explicit gaps the owner's brief
named. Ruby work done directly by the coordinating session; independent pieces run as background forks
against disjoint file sets (claims checked before and after each, same discipline as the prior phases).

- **Localization parity gap found and fixed — done.** A locale-completeness audit (flagged by a peer
  session's unrelated sweep) found `config/locales/billie_ledger.{zh-CN,zh-TW,ja,ko,es}.yml` were all
  missing ~20 `billie.ledger.recurring.*` keys (skip/confirm_receipt/mark_paid/nothing_due/
  additional_details/amount_kind(s)/estimated_min/max/recording_method(s)/personal_or_business(es)/
  schedule_statuses) — a pre-existing gap from an earlier phase, not introduced by this one, invisible
  until now because `test/i18n/locale_completeness_test.rb`'s `assert_empty` inside a `.each` over
  locales stops at the first failing locale per group, so only zh-CN was ever reported even though all
  5 non-English locales had the identical gap. All 5 filled in, matching each file's existing
  terminology/register; full 43-test locale suite now passes. Commit `2492224d`.
- **Advanced statement-level reconciliation — done.** `Finance::RecurringMatcher` extended:
  - *Refunds, reversals, cancellations*: a linked occurrence now self-heals. `pending_dates` checks the
    linked transaction is still live and still the rule's own kind; if a refund, deletion, or kind
    change made it stale, the matcher nulls the link itself (audited as an `"auto_reversal"`, which does
    *not* count as a learning signal) and the occurrence reopens for a fresh match or a normal post,
    instead of staying permanently (and wrongly) matched.
  - *Cross-currency transactions*: recurring `transfer` rules are matched now too (previously excluded
    outright). Matching is against the FROM leg only — the template's `account_id` is always the paying
    side — which handles cross-currency transfers for free: the FROM leg's amount is always in the FROM
    account's own currency, exactly like the template's `amount`, regardless of what currency the TO leg
    settles in, so no FX conversion is needed in the matcher itself.
  - *Installment schedules*: already fully covered by the existing `occurrences_limit`/`due_dates` math
    from the prior phase — confirmed via a dedicated test rather than assumed.
  - *Partial payments / multiple payments against one obligation*: when no single transaction matches,
    the matcher now looks for exactly two unlinked transactions (same account/kind, in the date window)
    whose sum matches the expected amount, and surfaces them together as a suggestion — but this is a
    hard, confirmed schema limit, not a choice: `finance_transactions`'s own unique index
    (`recurring_rule_id, recurring_on, bank_account_id`, in `db/schema.rb`) allows only one linked
    transaction per occurrence, so only one of the pair is ever actually linkable (the one nearer the
    due date); the other stays an ordinary, uncategorized-by-this-rule transaction — a real record, not
    a duplicate and not lost, but true many-transactions-to-one-occurrence linking would need a schema
    change this phase did not attempt (`db/schema.rb` is also the file `codex-account-sync` has held
    claimed for the entire project duration). A combination match is never auto-linked, regardless of
    score, for exactly this reason.
  - *Duplicate statement imports / missing-or-incomplete metadata*: no code change needed — confirmed
    (not assumed) via the existing order-independence test and the pre-existing nil-safe
    `.presence`/`blank?` guards throughout scoring.
  - *Merchant name variations/aliases, conflicting/competing candidates*: see the BAIE item below and
    the pre-existing best/second-candidate comparison (unchanged, already correct).
  - An explicit, reversible **undo**: a new `occurrence_action: "unlink_match"` (reusing the existing
    PATCH .../:id route, no new routes needed — `config/routes.rb` ownership status didn't matter
    because nothing new was added there) releases a confirmed or auto-linked match. Undoing means
    posting normally again, not immediately re-proposing the same rejected transaction: an explicit
    (`source: "user_correction"`) unlink is remembered per (rule, transaction) and that transaction is
    excluded from that rule's future candidate pool, verified by an integration test.
  10 new/changed unit tests in `recurring_matcher_test.rb` (27 total incl. pre-existing), 1 new
  integration test, all independently re-verified by me in an isolated `git archive` export alongside
  the full pre-existing cash-flow-forecast and Billie-Command-gateway suites (no regressions: 55 tests,
  then 27 + 12 after the follow-up fixes, all green). `bundle exec standardrb` clean. Commit `4d033beb`.
- **BAIE integration and adaptive learning — done, reusing existing infrastructure rather than building
  a new engine.** Studied `Finance::Knowledge`/`Finance::KnowledgeRevision`/`Finance::LearningOrchestrator`
  first: that pipeline's candidate→shadow→active promotion is schema- and logic-coupled specifically to
  merchant-to-*category* classification (`finance_knowledge_revisions` has a DB check constraint
  requiring either a `category_id` + merchant-shaped `match_key`, or a fixed pattern-observation key —
  reconciliation evidence fits neither, and bending that constraint would need a `db/schema.rb`
  migration, the same contested file as above). Forcing reconciliation signals through it would be
  "introducing a second engine in disguise," not reuse — so instead:
  - `RecurringMatcher` reuses **`Finance::Knowledge.merchant(description)`** directly as its merchant
    normalization (no second, independently-evolving normalizer), and reuses **`Finance::AuditEvent`**
    (already written on every link/unlink) as its evidence ledger — no new table. `link!`/`unlink!` now
    tag each event with `merchant_key`, `matched_transaction_id`, and a `source` (`"auto"` |
    `"user_confirmed"` | `"user_correction"` | `"auto_reversal"`).
  - A single user-confirmed match proves nothing by itself; a **second independent, still-standing**
    user-confirmed match for the same (rule, merchant key) raises a later lone candidate's confidence by
    +0.2 (capped at 0.97) — enough to carry an already-plausible single candidate over the 0.7 floor,
    *never* enough to resolve an ambiguous (multi-candidate) occurrence on its own, matching the brief's
    "prevent unverified or ambiguous feedback from automatically becoming trusted rules." An unlink
    revokes exactly the evidence that specific transaction contributed — other still-confirmed evidence
    for the same merchant key stays trusted — mirroring `Finance::Knowledge`'s own "a contradictory edit
    revokes the previous rule" behavior without touching that table.
  - Volume accounting reuses **`Finance::LearningScope.for_user(user).record!(...)`** with the
    already-defined kinds `"user_review"` (a human confirmed) and `"correction"` (a human corrected) —
    exactly the existing semantics those kinds were defined for, so no change to
    `Finance::LearningEvent::KINDS` or the orchestrator was needed. Match-suggestion dismissals already
    produced a `"decision_feedback"` signal for free, via the pre-existing
    `Finance::AssistantFeedback.apply` → `LearningScope#record!` path the `"recurring:<key>"` dismissal
    namespace already went through — this phase didn't have to add anything for the "reject" signal.
  - Tenant isolation: every query is scoped by `user_id`; nothing is promoted globally or across tenants
    (no change to `ReviewedKnowledge`/the global learning scope at all).
  - **Not done**: syncing this learned evidence between cloud and local. It derives entirely from
    `Finance::AuditEvent`, which is Postgres-only server-side history with no local-SQLite counterpart,
    so there's nothing to sync yet — this is tracked together with desktop smart-match reconciliation
    below, not a separate gap.
- **Desktop local smart matching (Section 1) — partially done, hard-blocked on `ledger.ts` for the rest.**
  A reusable, pure, cross-platform TypeScript port of the matcher's scoring core — `scoreCandidate`/
  `amountScore`/`dateScore`/`combinationCandidates`/`candidatesFor`/`evaluate`, all deterministic, no
  I/O — lands in `clients/universal/src/recurring/matching.ts` (no BAIE/self-healing ported: those need
  `Finance::AuditEvent`/`Finance::Knowledge`, which have no local-SQLite counterpart yet, documented in
  the file's own header rather than silently omitted). 9 new tests in
  `clients/universal/test/recurring/matching.test.ts` (21/21 total with the pre-existing suite),
  `tsc --noEmit` clean, both independently re-verified by me in an isolated `git archive` export.
  Commit `ebf2b8a5`. What it cannot do yet: desktop Local
  Mode has no way to *read* which local transactions are already linked (`ledgerEntries()`'s
  `DenominatedEntry` doesn't expose `recurringRuleId`) or to *write* a link onto an existing transaction
  row (no such method exists on the local `Ledger` class — every existing write path only sets
  `recurring_rule_id`/`recurring_on` at INSERT time, via `postDue`'s `recurrence` parameter). Both gaps
  are in `clients/universal/src/services/ledger.ts`, confirmed still actively claimed by
  `claude-acctredesign` throughout this phase (a real, live ownership conflict, not a stale claim —
  coordinated directly with that session, which confirmed and will ping on release). Desktop **Cloud**
  Mode already has full smart matching today (it talks to the same Rails backend as web), so this gap is
  Local Mode only. Recommended exact fix for whoever has the claim next: add
  `linkRecurringOccurrence(transactionId, ruleId, on)` / `unlinkRecurringOccurrence(transactionId)` to
  `Ledger`, and add `recurringRuleId`/`description` to `DenominatedEntry`/`ledgerEntries()`; then
  `localBackend.ts` can call the already-built, already-tested scoring module directly.
- **Desktop cross-currency transfer execution bug (Section 2) — confirmed still real and unfixed, same
  root cause as before, same blocker.** Re-checked directly against the current working tree (not
  assumed from the prior phase's note): `ledger.ts`'s `createEntry()` transfer branch still builds both
  legs from one amount via `transferLegs(input.amountCents)` with no `account.currency === to.currency`
  check, so a cross-currency transfer still silently records the same cents value under the wrong
  currency. Confirmed server-side Rails transfers already handle this correctly end-to-end (fee +
  destination-amount support in `Finance::Ledger#create_transfer`/`#transfer_amounts`, exercised by
  `finance_recurring_rules_json_test.rb`'s cross-currency transfer tests, both still green) — this is
  purely a desktop-local gap. Not fixed here, for the same reason as Section 1: `ledger.ts` is actively
  claimed by `claude-acctredesign`. Coordinated directly (not just documented) this time: pinged that
  session with the exact two asks (this fix, plus the Section 1 write methods); they confirmed they're
  mid-edit on an unrelated background fork (local-SQLite CRUD for Accounts & Assets) and asked me to pick
  both up once they release, rather than racing concurrent edits into the same file. No fixed ETA.
- **Cross-module integration (Section 5) — verified, no bugs found** (background fork, read-mostly,
  no edits to any file it doesn't own). Checked against commit `4d033beb`'s actual diff, not assumed:
  - *Budget Engine*: `Finance::Budget`'s spend query has no `recurring_rule_id` filter at all — a
    matcher-linked transaction is the same row with the same amount/category/kind, so it counts toward
    budgets identically before and after linking. 13/13 `budget_engine_test.rb` pass.
  - *Categories & Tags*: confirmed by direct diff reading that `link!`/`unlink!` only ever touch
    `recurring_rule_id`/`recurring_on` — never `category`, `tags`, or any classification field.
  - *Cash-flow Forecast*: 13/13 `cash_flow_forecast_test.rb` pass in an isolated export, including the
    already-posted/double-counting test; the forecast's dedup check and the matcher's link both read/
    write the same two columns, so no special-casing was needed and none exists.
  - *Billie Command / NL*: 32/32 `gateway_test.rb` pass (all `recurring.*` commands, English and
    Chinese) — nothing from other sessions' Intent Router work broke routing.
  - *Statement Import*: imported transactions never set `recurring_rule_id` (grep-confirmed zero
    references across the importer services), so they land with it `NULL` by default and are
    automatically visible to the matcher's candidate pool — no integration code needed, none exists.
  - One cosmetic (non-financial) gap it flagged: the `index` action's `@due` badge counter used the old
    naive existence check instead of the new self-healing-aware one. Fixed in commit `91f77f6d`.

## Desktop cross-currency transfer bug — actually fixed, plus a correction to the earlier analysis

`ledger.ts` was released by `claude-acctredesign` and re-claimed here (with `localBackend.ts`). The fix
landed, but the prior phase's "no new migration, since each leg already has its own `amount_cents`/
`currency` columns" note was wrong — building the fix end-to-end surfaced a second, previously
undocumented blocker underneath the one already known:

- `EntryInput` gained `destinationAmountCents`/`feeCents` (mirroring `RecurringTemplate`'s fields of the
  same name, reserved since the Completion phase) and a new, `ledger.ts`-local `LedgerEntryProblem`
  type (`EntryProblem | "destination_amount_required"`) — local rather than widening the shared
  `EntryProblem` union in `packages/finance-core/src/ledger/domain.ts`, which stayed unedited and
  unclaimed throughout (still owned by `claude-ca67ea63`'s Budget Engine work at the time). `validate()`
  now requires an explicit `destinationAmountCents` whenever the two accounts' currencies differ or a
  fee is given; `createEntry()`'s transfer branch uses it for the "to" leg instead of always negating
  the "from" leg via `transferLegs()`. Scoped to `createEntry()` only — `updateEntry()` has the identical
  bug for editing an already-posted transfer, left as a documented, not-yet-fixed boundary (comment at
  its own `transferLegs` call site) because that statement already spans both legs' CASE-based UPDATE
  plus undo-stack/`transaction_links` interactions, too much to safely fold into this change.
- **The real, previously-missed blocker**: migration 0007's `transactions_link_pair` trigger aborts any
  transfer insert with `transfer_leg_missing` unless the two legs sharing a `link_group` are exactly
  equal-and-opposite in `amount_cents` — found by writing the regression test for a fee-bearing transfer
  and watching it fail at the SQL layer even after the TS-level fix above. The trigger's amount-based
  sibling lookup was never necessary for correctness (each transfer's `link_group` is a fresh UUID, so
  there is always exactly one sibling row to find); migration `0020_transfer_fx_legs.sql` drops and
  recreates the trigger matching the sibling by `link_group` alone. Additive, no data migration, no
  `transaction_links` schema change. Claimed and released `clients/universal/src-tauri/migrations`
  (no other session held it).
- **A genuine cross-primary-currency transfer is not actually reachable today**, independent of either
  fix above: `createAccounts()`/`applyWebData()` both enforce exactly one currency for every account in
  a local book ("Confirm the book currency" / `currency_mismatch`); migration 0017's multi-currency
  support is a currency *subledger* under one account (e.g. a card billing in a different currency than
  its account), not a second standalone account in another currency, so `createEntry()`'s "to" account
  can never actually have a different primary `currency` than the "from" account's on this platform as
  currently built. The `account.currency !== to.currency` branch is therefore defensive/forward-looking
  (kept because it costs nothing, matches the Rails side which has no such restriction, and the matching
  `RecurringTemplate` fields were already reserved for this), not something a real user can hit yet. The
  one scenario that **is** reachable and **was** actually broken is a same-currency transfer with a fee
  (destination leg smaller than the source leg) — e.g. an international wire fee or a cash-advance
  surcharge modeled as a transfer rather than a separate expense.
- Tests added to `test/ledger-store.test.ts`: a same-currency/no-fee regression (unchanged behavior),
  a same-currency-with-fee case (rejected without `destinationAmountCents`, correct asymmetric legs once
  given — the case that is actually reachable), and a cross-currency case using a directly-SQL-inserted
  second-currency account (since no supported path creates one) to keep the defensive branch covered.
  `EntryForm.tsx`'s manual transfer UI has no field for `destinationAmountCents`, so its "to account"
  picker now filters to same-currency accounts only, to avoid regressing a manual transfer into an
  unfixable `destination_amount_required` dead end; its `problems` state widened from `EntryProblem[]`
  to `LedgerEntryProblem[]` to type-check against `validate()`'s widened return type. Added the
  `destination_amount_required` message to `clients/universal/src/i18n/ledger.ts` and to all 5 other
  locales in `ledgerLocales.ts`.
- `postDue()`/`confirmOccurrence()` already spread `rule.template` straight into `createEntry()`'s
  `EntryInput`, so a `smart_match`/`auto_record` recurring transfer rule with `destinationAmountCents`/
  `feeCents` set now posts correctly with no additional wiring — Section 1/2's desktop recurring
  execution gap for cross-currency/fee transfer rules is closed by this same change.

## Desktop Local smart-match reconciliation (Section 1, Final Closure phase)

Ports `Finance::RecurringMatcher`/`RecurringPoster`'s `smart_match` recording method to Desktop Local
(SQLite), reusing the pre-existing, platform-agnostic scoring core in `recurring/matching.ts`
(`evaluate()`/`candidatesFor()`/`combinationCandidates()`, `MATCH_WINDOW_DAYS = 5`,
`CONFIDENCE_FLOOR = 0.7`) rather than writing a second scorer. That core predates this phase and was not
changed; only the write path around it is new.

- **`postDue()` rewiring**: for a `smart_match` rule, each due date now calls a new private
  `evaluateMatch(rule, on)` (builds a `MatchTemplate` from the rule, pulls unlinked live transactions in
  the rule's account and a `MATCH_WINDOW_DAYS`-wide date window via the new `shiftIsoDate()` helper, and
  calls `evaluate()`). The outcome is handled exactly like `recurring_poster.rb`'s
  `if only_on.nil? && rule.recording_method == "smart_match"` gate: `"linked"` links the transaction and
  advances `next_on` without creating a new ledger entry; `"pending"` leaves the occurrence unposted and
  **does not** advance `next_on`, so it is retried (and surfaced to the person) on the next open; `"none"`
  falls through to the ordinary `createEntry()` posting. `confirmOccurrence()` (the explicit single-
  occurrence "confirm"/"mark as paid" action) is deliberately untouched — confirmed against
  `recurring_poster.rb` that `only_on.nil?` is false on that path, so Rails never consults the matcher
  there either, making this parity rather than an omission.
- **New `ledger.ts` methods**: `linkRecurringOccurrence(transactionId, ruleId, on)` /
  `unlinkRecurringOccurrence(transactionId)` (set/clear the link, audited as `"link"`, same category as
  the existing transfer/refund link actions), `pendingMatches(today = localToday())` (the ambiguous/
  no-decision occurrences across all `smart_match` rules, as `PendingMatch` records —
  `{ruleId, ruleName, date, transactionId, transactionLabel, transactionAmountCents, currency,
  confidence, alternativeCount, partialWithIds}` — the "live" matches currently awaiting a decision, not
  a stored table), `confirmMatch(ruleId, date, transactionId)` (person resolves a pending match by
  picking one candidate; links it and advances the schedule, audited as `"schedule"` like
  `confirmOccurrence`), and `dismissMatch(ruleId, date)` (person rejects every candidate for that
  occurrence; recorded as an `audit_events` row rather than a new table, since the only state that needs
  to persist is "don't offer this one again" and the append-only log already does that — same reasoning
  as the pre-existing no-op `dismissSuggestion()` it replaces). `today` is threaded as an explicit
  parameter (defaulting to the real wall clock) so tests can simulate a fixed date instead of
  `pendingMatches()` silently using `localToday()` internally.
- **`localBackend.ts` wiring**: `matchSuggestions()`, `confirmMatchSuggestion(suggestion)`,
  `dismissMatchSuggestion(suggestion)` call the above and map the local `PendingMatch` shape into the
  shared `MatchSuggestion` contract (`recurring/model.ts`). `MatchSuggestion` gained `partialWithIds`/
  `combinedAmount` in the later commit `6317b9cc` ("Reserve and audit every payment in a recurring
  match on web and desktop"), so this mapping now carries the combination through to the shared type —
  see "Confirmed partial payments and correction history" below.
- **`fxLedger.ts`**: `DenominatedEntry` gained `recurringRuleId?: number | null` and
  `description?: string | null`, sourced from `ledgerEntries()`'s now-extended query
  (`t.recurring_rule_id, t.description`). Local-only additions on the Desktop Local type, not on the
  shared `LedgerEntry` from `domain.ts` (which stayed unclaimed and unedited, as above).
- **`history/policy.ts`**: registered the new writes so `test/history.test.ts`'s regex-based "every
  write method is accounted for" scan stays exhaustive — `linkRecurringOccurrence`/
  `unlinkRecurringOccurrence` as `"link"`, `confirmMatch` as `"schedule"` in `RECORDED_LEDGER`; `dismissMatch`
  documented in `NOT_RECORDED` for completeness (the scanner doesn't actually flag it, since it delegates
  to the existing `audit()` helper rather than calling `db.execute`/`db.transaction` directly in its own
  body, but the entry keeps the registry's coverage honest for a human reader).
- **Shared cross-platform parity fixtures** (the Section 1 "shared test fixtures and parity tests"
  requirement): `packages/finance-core/fixtures/recurring-matching-cases.json` is a new fixture file —
  8 cases covering fixed/variable amounts, a just-outside-tolerance rejection, an ambiguous-pending pair,
  a transfer rule matching its FROM leg regardless of the TO account's currency, a two-transaction
  partial-payment combination, account isolation, and the no-candidate case — replayed by both
  `clients/universal/test/recurring/matchingFixtures.test.ts` (calls `matching.ts`'s `evaluate()`
  directly) and `test/services/finance/recurring_matcher_fixtures_test.rb` (calls
  `Finance::RecurringMatcher#evaluate`). Both pass on all 8 cases, so the deterministic scoring core is
  verified identical across platforms, not just independently plausible on each. BAIE's learned-evidence
  confidence boost and its rejected-transaction memory (Rails-only; `matching.ts`'s own file header notes
  it has no TS equivalent yet) are out of scope for this fixture and stay covered by the pre-existing
  `recurring_matcher_test.rb` instead. The Ruby test creates a fresh `user`/accounts inside its per-case
  loop (not in a shared `setup`) so one case's leftover unlinked transaction can never contaminate the
  next case's candidate pool.
- **Gap closed in a later commit**: the paragraph above originally flagged that `MatchSuggestion`
  (`recurring/model.ts`) had no field for a partial-payment combination's other member transaction IDs.
  Commit `6317b9cc` ("Reserve and audit every payment in a recurring match on web and desktop", landed
  after this phase's close) added `partialWithIds`/`combinedAmount` to the shared `MatchSuggestion`
  contract, wired them through `localBackend.ts`'s and `recurringBackend.ts`'s mappings, rendered them in
  `RecurringPage.tsx` (the `matching.payments` string, localized in all 5 languages), and exposed the
  Rails equivalent (`Finance::RecurringMatcher::Suggestion#partial_with_ids`/`#combined_amount`) through
  both `Finance::RecurringRulesController` and `ClientApi::V1::RecurringMatchesController`. See "Confirmed
  partial payments and correction history" below for the follow-on reservation work.


## Confirmed partial payments and correction history (2026-12-02)

Migration `20261203152000` and SQLite migration `0022` add a unique transaction reservation for every
member of a smart match. The primary transaction keeps the existing occurrence key. The other payments
retain their original amounts and account assignments. Posting, cash-flow and installment calculations
therefore see one resolved occurrence and the original financial transactions. Both clients display
the combined amount and member IDs. Confirmation reserves the set atomically, and undo releases the set.
The rule detail shows the latest matched date available to undo.

The review action “Not a match” rejects the exact member set for that occurrence. A different set can
still be reviewed. When no candidate remains, the usual schedule posting rules apply. Corrections are
audited per member. The desktop backup and editing history include the membership rows. Web and local
books retain their own match and audit data. These changes do not add a protocol for synchronizing an
entire recurring schedule or its audit history between books.

The transfer currency and financing allocation contracts remain with Accounts & Assets and Financing.
Match review consumes existing ledger transactions and never changes a payment’s amount, principal,
interest, FX rate or financial classification. Historical handoff notes above describe earlier builds.
