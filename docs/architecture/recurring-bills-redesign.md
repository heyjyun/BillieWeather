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
