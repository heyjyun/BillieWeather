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

## JSON API contract (new)

All under the existing `resources :recurring_rules, path: "recurring"`. Existing HTML actions keep
working unchanged for no-JS fallback; add `respond_to :json` alongside.

- `GET /app/recurring.json?direction=all|income|expense|transfer&category=&tag=&account_id=&currency=&frequency=&status=active|paused|ended&date_from=&date_to=&amount_min=&amount_max=&personal_or_business=`
  → `{ rules: [RuleJSON], suggestions_count: Integer }`
- `GET /app/recurring/summary.json?period=this_month|next_month|quarter|annual|custom&from=&to=`
  → `{ period, from, to, currency, income: {total, estimated}, expenses: {total, estimated}, transfers: {total, estimated}, net_cash_flow: {total, estimated} }`
  (computed from `Domain.occurrences`/`due_dates` over the real window — never `monthly*12`; transfers excluded from `net_cash_flow`)
- `POST /app/recurring.json`, `PATCH /app/recurring/:id.json`, `DELETE /app/recurring/:id.json` — same
  params as today's form (`template: kind, amount, account_id, to_account_id, category, tags,
  merchant_name, project_id, note, description, destination_amount, fee, amount_kind,
  estimated_min, estimated_max, recording_method, personal_or_business`), plus top-level `frequency,
  interval, start_on, end_on, occurrences_limit, paused`.
- `PATCH /app/recurring/:id/toggle.json` — pause/resume (existing action, add JSON response).
- `POST /app/recurring/post_due.json` — existing action, add JSON response listing per-rule results.
- `POST /app/recurring/:id/skip.json` — new: advance `next_on` without posting (parity with desktop).
- `POST /app/recurring/:id/confirm.json` — new: post exactly the next due occurrence now
  (income "confirm receipt" / expense "mark as paid"), via `RecurringPoster` single-date path.
- `GET /app/recurring/suggestions.json` / `POST /app/recurring/suggestions/:signature/confirm.json`
  / `POST /app/recurring/suggestions/:signature/dismiss.json` — AI pattern detection
  (`Finance::RecurringDetector`, deterministic System 0/1, no LLM call for routine detection).

`RuleJSON`: `{ id, uuid, name, kind, category, tags, merchant_name, account_id, to_account_id,
currency, amount, amount_kind, estimated_min, estimated_max, frequency, interval, start_on, end_on,
occurrences_limit, next_on, paused, schedule_status: active|paused|ended, recording_method,
personal_or_business, note, description, upcoming: [ISO dates], fixed_asset_cash_flow_id }`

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

