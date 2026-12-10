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

## 9. Category rename, merge and remove (contract, 2026-12-10, NIGHTLY_REVIEW F4)

Budgets refer to categories **by name**, the identity transactions, rules, receipts and recurring templates
use (`docs/architecture/category-hierarchy.md`). Moving scopes to category ids was evaluated and rejected:
matching is against `finance_transactions.category` text, the website and a device share no category id,
budgets do not sync between them, templates must stay portable, and a merge or remove needs a rewrite even with
ids. The decision record is `docs/campaigns/fable-deep-architecture/workstreams/WS06.md` D1.

One rule, on Rails and on devices: **a reference follows the entries it counted.**

| Change | Every reference to A becomes |
| --- | --- |
| rename A → B | B |
| merge A into B | B |
| remove A (entries move to T: its parent, a chosen category, or Uncategorized) | T |

Names compare by lowercase, as scope matching does (no Unicode folding: "ß" is not "SS"). An include list
never becomes empty, so a scope never widens to "all spending" as a side effect. A scope's **exclude** list is
the one difference: after a merge or a remove, A's entries cannot be told from the destination's, so A is
dropped from the exclude list (excluding the whole destination would empty a budget that includes it); a rename
replaces the name there too. **Every budget, plan line and history row is kept.** Some references need special handling:

- A budget that explicitly includes a category being removed to Uncategorized is **archived** with its
  original scope. Uncategorized also contains other spending. Affected allocation and percentage lines keep
  their planned amount and lose their category link.
- A compound scope that explicitly includes the merged category and excludes the destination is **archived**
  with its original scope. The former category's transactions and the destination's other transactions
  cannot be distinguished after the merge. This applies equally when removal moves the entries to an excluded
  destination. Other scopes follow the ordinary include and exclude rewrite.
- A plan line whose destination another line of the same budget already counts is **unlinked** (category nil,
  label and amount kept). One budget never counts a category twice; the plan shows the line as manual.
- A single-category budget whose destination already has a budget for the same period cannot share its slot
  (unique index `index_finance_budgets_on_scope` / `index_budgets_on_scope`). It keeps its name and history and
  is **archived** (its plan lines still follow the entries); a revision (`automation:category_merged`,
  `category_removed` or `category_renamed`) says why. The index also counts archived budgets, so the old name
  stays reserved by that archived budget until the person deletes it, and a later category that takes that name
  finds the slot taken: its budget for the same period is archived as well. Narrowing the index to live budgets
  (the reviewed follow-up in `docs/handoff/budget-engine/migrations`) removes that limit.

What is rewritten, in the same transaction as the category row and its entries:

| Store | Rails | Device (SQLite) |
| --- | --- | --- |
| single-category scope | `finance_budgets.category` | `budgets.category` |
| compound scope, include and exclude | `finance_budgets.scope_rules` | none (devices have no compound scopes) |
| plan lines | `finance_budget_allocations.category` | `budget_plans.document` → `allocations[].category` |
| percentage shares | `finance_budgets.method_inputs.percentage_meta[label].category` | `budget_plans.document` → `percentages[].category` |
| personal templates | `finance_budget_templates.recommended_scope` (scope documents, `categories` lists, legacy `category:<name>`) | none (templates live on the website) |
| restatement basis of closed periods (§10) | `finance_budget_periods.basis.scope` (rename only; a merge or remove **freezes** the period, see §10) | none |

What is deliberately **not** rewritten, because it records what was true when it was written: a closed
period's `lines` and `overrides`, `finance_budget_revisions.snapshot`, `finance_budget_notifications.payload`,
restatement triggers, and the `revisions` inside a device plan document.

Code: `Finance::BudgetCategoryReferences` (called by `Finance::Category.rewrite_name!` and `#remove!`),
`packages/finance-core/src/budget/categoryRewrite.ts`, `clients/universal/src/services/budgetCategoryReferences.ts`.
Shared fixture: `packages/finance-core/fixtures/budget-category-rewrite.json`. A schema test
(`test/services/finance/budget_category_references_test.rb`) fails when a `finance_budget*` JSON or `categor*`
column exists that is in none of `REWRITTEN`, `HISTORICAL`, `UNRELATED`: a new column must be classified.

## 10. Closed periods, late data and restatements (contract, 2026-12-10, F4 / owner decision O4)

A closed `finance_budget_periods` row is **never edited**: `planned_amount`, `carried_in`, `spent`,
`carry_out`, `lines` are the figures of the day it closed. This replaces "closed history is immutable and
therefore wrong forever" with "closed history is immutable and corrections are separate, versioned records".

**Basis.** When a period closes, the row records what it was measured with: `basis = {scope, rollover_policy,
currency, close_policy}`. A re-measurement uses the basis, never the budget's current settings, so editing a
budget's scope or rollover later does not restate its past. The basis is a definition, not a figure; its scope
follows category renames (§9). Rows closed before the basis existed have none and are never restated.
A **merge or remove** of a category the basis names cannot be followed: the category's entries now sit in the
destination together with the destination's own, so re-measuring the old window would count the destination's
spending too, and keeping the old name would measure 0. Such a period is **frozen**: `basis.scope` becomes null and
`basis.frozen = {operation, category, into, at}` records why; it is never restated again, and a carry chain does
not pass through it.

**Restatement.** `Finance::BudgetRestatements#restate` re-measures the latest 24 closed periods of a budget.
When the ledger now says something else it appends a `finance_budget_period_restatements` row:

| Column | Meaning |
| --- | --- |
| `version` | 1, 2, … per period (unique with `budget_period_id`); rows are append-only |
| `previous_spent`, `previous_carried_in`, `previous_carry_out`, `previous_unconverted_count` | the figures in effect before this version |
| `spent`, `carried_in`, `carry_out`, `unconverted_count` | the corrected figures |
| `reason` | `late_transactions` (entries recorded after the last measurement), `transaction_corrections` (entries in the window edited since), `reclassification` (neither: an entry is gone, the tree changed, a missing rate arrived), `carry_chain` (only the carried-in amount changed) |
| `trigger` | `since`, `measured_at`, ids and counts of the late and changed entries (first 50), their statement ids, and for a chained row the upstream period and version |
| `policy`, `applied` | the policy in force, and whether the figures count |
| `created_at` | when it was recorded |

**Effective figures.** `BudgetPeriod#effective_spent / effective_carried_in / effective_carry_out` are the
latest applied restatement, else the original. `BudgetHistory#closed_records`, `#current` (carry into the open
period) and `#close_due_periods` (carry into the next closing period) read effective figures; a restated record
also returns `restated` (version) and `original`. `BudgetHistory#restatements` lists the audit trail.

**Policy** (`Finance::BudgetClosePolicy`; TypeScript twin `budget/restatement.ts`; shared fixture
`budget-restatements.json`), set with `BILLIE_BUDGET_CLOSED_PERIOD_POLICY` and `BILLIE_BUDGET_CLOSE_GRACE_DAYS`:

| | `restatement` | `grace_period` |
| --- | --- | --- |
| A finished period closes | the day after it ends (as before) | `grace_days` after it ends (30 by default, at most 120) |
| Carry into the open period while a finished one waits | n/a | measured live and chained (`BudgetHistory#carry_into`) |
| A difference found after the close | applied restatement; the carry into every later closed period is restated too (`carry_chain`) and the open period follows | recorded once with `applied = false`; no figure changes |
| Closed row edited | never | never |

**Default (O4 is the owner's decision and is not taken).** With nothing configured, or an unknown value, the
policy is `grace_period` with **0** grace days: a period closes the day after it ends, exactly as the engine did
before this section existed, its figures never change afterwards, and a later difference is only recorded
(`applied = false`). So the default never changes a figure anyone has already seen, while the audit trail starts
filling. Choosing `grace_period` explicitly without a length means 30 days. Choosing `restatement` is an explicit
setting. Switching from `grace_period` to `restatement` applies differences that were only on record, as a new
version. `restatement` may also be given grace days.

**Order in `Finance::BudgetMaintenanceJob.maintain`:** lifecycle transitions, restatements, closing,
notifications. Everything is idempotent; restatements are written under the budget's row lock. The job still has
no Production schedule (owner-approved release item); until it runs, no period closes and nothing is restated.

**Time.** Closing and grace are counted in the person's own calendar days (`User#finance_today`), windows come
from `Finance::BudgetPeriods` (month with a start day, year, and the other §7 kinds once storable), and an entry
belongs to a window by its `booked_on` date.

**Limits.** Periods older than the 24 most recent are not re-checked. Per-line carry (`per_line` rollover) is
restated at budget level only, as closing does today. Devices keep no closed periods, so there is nothing to
restate there. Rows closed before the basis existed keep their figures.

### Envelope carry and closed-period rollover

A manually entered envelope carry amount belongs to one allocation label and one period start.
Rails stores the period start with the amount in `method_inputs`. The device stores the same fields
in its budget plan document. A status or transfer reads carry only for the window it is measuring.
An older device amount without a period uses the date of its recorded rollover edit. An amount with
no such edit contributes zero because its period is unknown.

A command preview reads the effective amount for that period. Confirming a rollover edit requires
the same period as the preview. Undo can restore an effective amount within that period. Removing
an allocation and undoing its removal in a later period can restore the allocation but carries
nothing into the new period.

Automatic rollover is a budget-level figure from a closed period and its effective restatement.
An envelope's manual carry is a line-level input. These figures have separate sources and scopes.
The device has no closed-period records, so the current contract needs no shared persistence model
or change to the closed-period policy. Future automatic per-line carry would need its own recorded
basis before it could be used in a live envelope balance.
