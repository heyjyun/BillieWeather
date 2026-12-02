# Budget Engine redesign — architecture plan

Owner ask: replace the single-table "spending limit" Budget with a full Budget Planning & Management
system (purposes, templates, methods, periods, scopes, views, lifecycle, Billie AI planning/action,
multi-currency, notifications) per the owner's spec, pasted 2026-12-01/02. Session: `claude-ca67ea63`.

## 1. Current state (verified by inspection, 2026-12-02)

- `Finance::Budget` (`finance_budgets`): user_id, uuid, period (month|year), category (free string,
  matched against `Finance::CategoryTree` — not an FK) OR project_id (exactly one of the two, or
  neither = "total"), amount, alert_percent. `status_on` computes spend via `Fx::LedgerValues`.
- `Finance::BudgetsController`: index/create/update/destroy, server-rendered views, no API serializer.
- Client: `Budget` type in `clients/universal/src/services/ledger.ts`, UI embedded inside
  `clients/universal/src/pages/Planning.tsx` (shared with Recurring/Bills, not its own page).
  SQLite table `budgets` (migration 0007) — has a scope uniqueness constraint Postgres lacks.
- Billie AI: `BillieCommand::Handlers::BudgetSet`/`BudgetQuery` only reach category-scoped budgets
  (`project_id: nil` hardcoded), via the System 1/System 2 `billie_command` gateway.
- Shared calc helpers already exist and are the right place to extend: `packages/finance-core/src/ledger/domain.ts`
  (`BUDGET_PERIODS`, `periodBounds`, `BudgetStatus`, `budgetStatus`).
- No budget test coverage client-side; one demo-data importer test server-side.

Full inventory: see subagent report folded into this plan's history; not duplicated here.

## 2. Current blockers (do not bypass; re-check `ops/main-commit.sh claims` before starting blocked work)

| Blocker | Held by | Blocks |
| --- | --- | --- |
| `db/schema.rb` | `codex-account-sync` (stale since 2026-12-01) | Any new/changed Rails table (budget_templates, budget_allocations, lifecycle columns, revisions, etc.) |
| `config/routes.rb` | `codex-account-sync` (stale) | Any new Rails route (template library API, draft endpoints, etc.) |
| `app/services/billie_command/*`, `app/controllers/finance/billie_commands_controller.rb`, etc. | `claude-e7c99098` | New/changed Billie AI action handlers for budgets, registry entries |

Per AGENTS.md these are left alone, not seized. Work proceeds on everything not requiring them; the
data-model and AI-action phases queue behind these claims clearing. Logged in
`docs/progress/BUDGET_ENGINE.md` and re-checked periodically.

## 3. Target domain model (designed now, applied once `db/schema.rb` is free)

Reuse `finance_budgets` as the "Simple Spending Limit" row shape (migration requirement: preserve
existing data, see §6). Add, as new additive tables/columns, conceptual entities from the spec:

- `finance_budgets`: add `name`, `purpose` (enum/string), `method` (enum: category/envelope/percentage/
  zero_based/goal/simple/revenue_expense/hybrid), `status` (draft/scheduled/active/paused/completed/archived),
  `currency`, `parent_budget_id` (self-join, nullable, for template/duplicate lineage and parent-child
  scoping), `view_preference`. Keep `category`/`project_id` for Simple Spending Limit compatibility.
- `finance_budget_templates`: id, user_id (nullable = system template), category (personal/travel/
  shopping/life_events/financial_goals/education/health/transportation/business/projects/custom), name,
  description, keywords (text[] or jsonb for search), recommended_method, recommended_period,
  recommended_scope (jsonb), icon, is_system (bool).
- `finance_budget_allocations`: budget_id, label, category (string, same convention as Transaction),
  planned_amount, kind (spending/savings/debt/tax_reserve/capex/...). Replaces the single `amount`
  column for category/envelope/percentage/zero-based/revenue-expense methods; Simple Spending Limit
  keeps using `finance_budgets.amount` directly (no allocations row needed).
- `finance_budget_goals`: budget_id, target_amount, target_date, current_progress (derived, not stored
  redundantly where avoidable).
- `finance_budget_scopes`: budget_id, scope_type (account/category/tag/project), scope_value,
  include_or_exclude, match_mode (and/or) — generalizes today's single category-or-project column.
- `finance_budget_revisions`: budget_id, snapshot (jsonb), changed_by, reason, created_at — satisfies
  §12 revision history without a full event-sourcing rebuild.
- `finance_budget_view_preferences`: budget_id, view (table/card/progress/pie/bar/timeline/trend/variance),
  user_id — presentation only, never read by calculation code.

All new tables are additive; no column is dropped from `finance_budgets`. Decimal columns stay
`decimal(15,2)` with explicit currency, matching the existing `amount` column and the project's
multi-currency ledger (`Fx::LedgerValues`).

## 4. Calculation engine (done — TS and Ruby both built)

Pure, deterministic (System 0) functions, no LLM involved, decimal-safe:
- Category/envelope allocation sums, remaining, overspend detection.
- Percentage-based: validate allocation percentages sum to ≤100%, report unallocated remainder.
- Zero-based: available vs. allocated vs. unallocated, savings/debt counted as valid allocations.
- Goal-based: remaining amount, required periodic contribution, projected completion date.
- Revenue & expense: operating profit/margin, explicit separation of capex/financing/tax-reserve/owner
  distributions from ordinary operating expenses.
- Variance: planned vs. actual, forecast end-of-period spend from pace.

Implemented: TypeScript in `packages/finance-core/src/budget/engine.ts` (mirrors the existing
`domain.ts` pattern), consumed by the universal client. A parallel Ruby port
(`app/services/finance/budget_engine.rb`, commit `f5ba33c8`) mirrors it case-for-case using BigDecimal
dollars instead of integer minor units, matching `Finance::Budget#amount`'s convention; pure functions
operating on plain hashes, no ActiveRecord dependency, so it needed none of the blocked model columns
and is unit-tested today (`test/services/finance/budget_engine_test.rb`) against synthetic data.
Neither engine is wired to a persistence layer yet — that needs §3's new tables.

## 5. Template library (unblocked — building now)

System templates ship as a structured, extensible data file (not one UI implementation per template):
`packages/finance-core/src/budget/templates.ts` — array of `{ id, category, name, description,
keywords[], recommendedMethod, recommendedPeriod, recommendedScope, icon }`. Search is deterministic
substring/keyword/synonym matching (System 0), locale-aware strings pulled through the existing i18n
registry. No backend route needed for v1 (ships with the client bundle); once routes.rb is free this
can be exposed server-side for user-created/personal templates (requires `finance_budget_templates`).

## 6. Migration / compatibility plan (queued behind db/schema.rb)

- New tables only; `finance_budgets` existing rows become `method: "simple"`, `status: "active"`
  (or `"completed"` if `period` end has passed), `currency` defaulted to the user's reporting currency.
  No data deleted, no amounts rewritten.
- Fix the Postgres/SQLite scope-uniqueness inconsistency found in inspection as part of this work
  (add the missing Postgres unique index on (user_id, period, category, project_id) — additive).
- SQLite (`clients/universal/src-tauri/migrations`) is **not currently claimed** — its additive
  migration for the new local tables can proceed independently once the Rails-side shape is final,
  to keep both schemas in lockstep per AGENTS.md §"Coordinate migrations."

## 7. Billie AI integration (queued behind billie_command claim)

Section 9/19 work (NL budget discovery, structured draft proposals, `budget.create`/`adjust`/`reallocate`
actions, template recommendation) extends the existing `Gateway` → `Registry` → `Handlers::Base` pattern;
no new architecture. Drafted as a design note inside this file's history so the next session (or this one,
once unblocked) does not have to re-derive it; not implemented against live `billie_command` files yet.

**Architecture correction (owner, 2026-12-02):** the Budgets module must not grow a second
conversational/NLP pipeline. `app/services/billie_command/*` is the one unified Billie NLP/Action
Registry (Answer ⇄ Action, multi-turn context, confirmation/undo), owned and actively developed by
another session (billieweather-eb / `claude-3387de7f`, see `.git/billie-coordination/DEMO_MASTER.md`).
The Budgets page's "Plan with Billie" panel already reuses the existing Ask Billie `Conversation`
component (no second assistant, see item 5 below) and must keep doing so as Answer naturally
transitions into a structured budget draft and then an Action — that transition is a global Billie
capability, not something the Budget module implements for itself.

What this session built instead, fully unblocked and independent of the billie_command claim:
`Finance::BudgetActions` (`app/services/finance/budget_actions.rb`) — a structured, transport-agnostic
create/update/delete/query surface over `Finance::Budget`, with no `ActionController` and no
`billie_command` dependency. `Finance::BudgetsController` already delegates to it. The file's trailing
comment is the integration contract for the billie_command-owning session: how a `BudgetSet`/
`BudgetQuery`-style handler's `#prepare`/`#execute` would call into `BudgetActions#create`/`#update`/
`#delete`/`#query` instead of touching `Finance::Budget` directly, which also lifts today's
`BudgetSet` limitation of category-only scope (`project_id: nil` hardcoded) for free. Not applied to
`app/services/billie_command/*` by this session — only documented, per "do not modify files actively
claimed/owned by the NLP agent."

Budget methods beyond today's single spending-limit shape (envelope/percentage/zero-based/goal/
revenue-expense, §6.2-6.7) need the new tables in §3 before `BudgetActions` can grow matching
`allocate`/`set_goal`/`transfer` methods; `Finance::BudgetEngine` (§4, now implemented — see
`app/services/finance/budget_engine.rb`) already has the pure calculations ready for whichever session
picks that up once `db/schema.rb` is free.

## 8. Phased build order (this session)

1. Calculation engine (TS) + tests — unblocked.
2. Template library (TS data + search) + tests — unblocked.
3. Budgets page redesign (client UI): own page, persistent Billie panel (reuses the existing Ask Billie
   component, not a new assistant), My Budgets, template browser, empty state — built against **today's**
   Budget fields; methods/lifecycle UI appears once schema lands, not faked.
4. Rails-side test coverage for the existing `Finance::Budget`/`BudgetsController` (currently zero) —
   unblocked, valuable regardless of the redesign.
5. Design docs for the schema migration and AI handler changes (this file, §3/§7) — ready to apply the
   moment `db/schema.rb` / `billie_command` claims clear.

Progress and checkpoints: `docs/progress/BUDGET_ENGINE.md`.
