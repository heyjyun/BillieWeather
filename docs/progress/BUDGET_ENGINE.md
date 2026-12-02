# Budget Engine redesign — progress tracker

Session: `claude-ca67ea63`. Plan: `docs/architecture/budget-engine.md`. Update this file at each
checkpoint so work can resume after a context/usage interruption without repeating it.

## Status legend
DONE / IN PROGRESS / BLOCKED / NOT STARTED

## Checklist

1. Inspect existing Budgets implementation — **DONE** (2026-12-02). Findings folded into
   `docs/architecture/budget-engine.md` §1.
2. Architecture plan written — **DONE** (2026-12-02). `docs/architecture/budget-engine.md`.
3. Calculation engine (`packages/finance-core/src/budget/engine.ts`) — **DONE** (2026-12-02, commit
   `950a3af`). TS only; Ruby port still **NOT STARTED** (needs the method/allocation columns, so it
   waits on item 7/`db/schema.rb`). 19 tests, full finance-core suite (551) and design-tokens (12)
   green, tsc clean.
4. Template library (`packages/finance-core/src/budget/templates.ts` + search) — **DONE** (2026-12-02,
   commit `950a3af`). 33 system templates across all 11 categories; covered by the same test file.
   Not yet wired into a UI (item 5). User-created personal templates need `finance_budget_templates`
   (item 7, blocked).
   - **Known gap:** not re-exported from `packages/finance-core/src/index.ts` — that file is claimed
     by `claude-fc3986bc`. Consumers import `@billie/finance-core/src/budget/{engine,templates}`
     directly (relative path) until that claim clears, then add one `export * from "./budget"` line.
   - Template display names/categories/methods/periods are now in the i18n `Messages` objects for
     every supported locale (done as part of item 5). Search keywords: every one of the 33 templates
     now has at least one Simplified Chinese synonym (2026-12-02, commit `6dcd7c0`; was 4/33).
     es/ja/ko synonyms are still **NOT STARTED** — English keywords still match in those locales
     (the search is substring matching on the raw keyword list, not locale-filtered), just without a
     native-language synonym.
5. Budgets page redesign (own page, persistent Billie panel, My Budgets, template browser, empty
   state) against today's `Budget` fields — **DONE** (2026-12-02, commit `a12d73e`). New
   `clients/universal/src/pages/Budgets.tsx`: own nav entry (`budgets`, separated from
   `recurring` in `App.tsx`/`module-catalog.json`), persistent "Plan with Billie" panel
   (`components/PlanWithBillie.tsx`, embeds the *existing* Ask Billie `Conversation` — no second
   assistant), "My Budgets" list, searchable/filterable 33-template browser (search box +
   per-category buttons, "view all"/"show less"), and a first-time empty state with the three
   creation paths (Billie / templates / manual). `Planning.tsx` now holds only Recurring & Bills.
   `clients/universal/test/budgets.test.tsx` and `test/planning.test.tsx` added;
   `test/manualBookkeeping.test.tsx` updated for the new layout (old combined-page assertions no
   longer matched). Full client suite green except two pre-existing failures that are other
   sessions' uncommitted work (`RecurringPage.tsx` window.confirm check, billie-commands stale-build
   check) — not touched by this session.
   - Not done, by design (still blocked on item 7): the 8 budgeting methods, periods beyond
     month/year, lifecycle states, and multi-allocation/envelope/goal UI. A template's recommended
     method/period are shown as a hint only; "Use this template" still creates today's single
     category-or-project spending-limit `Budget`. `x.templates.methodPending` says so in the UI.
   - Billie AI wiring here is informational only (existing Ask Billie conversation, e.g. "How much
     can I afford to spend?"); it does not yet turn a reply into a budget draft via
     `billie_command`'s `budget.create`/`budget.update` handlers (that pipeline is still being built
     by `claude-e7c99098`, see Blockers).
   - Still imports `packages/finance-core/src/budget/{engine,templates}` by relative path, not
     `@billie/finance-core` — `src/index.ts` is still claimed by `claude-fc3986bc` as of this update.
6. Rails test coverage for existing `Finance::Budget`/`Finance::BudgetsController` — **DONE**
   (2026-12-02, commit `d2d5e12`). `test/models/finance/budget_test.rb` (validations, scope_label,
   `status_on` incl. category subtree/refunds/project scope/non-default month-start day/alert
   levels) and `test/integration/finance_budgets_controller_test.rb` (create for every scope kind,
   update, destroy, cross-user 404s, invalid params, audit trail). 22 tests, all green alongside the
   existing `finance_manual_bookkeeping_test.rb`/`finance_manual_mode_test.rb` coverage.
7. Schema/migration design for new tables (§3 of plan) — **DONE** (design only, not applied).
8. Billie AI handler design for budget actions (§7 of plan) — **DONE** (design only, not applied).

## Blockers (re-check `ops/main-commit.sh claims` before retrying)

- `db/schema.rb`, `config/routes.rb` — held by `codex-account-sync`, stale since 2026-12-01. Blocks
  items needing new tables/columns or new routes (full budgeting-methods data model, lifecycle states,
  template-library API, draft/action endpoints). Already flagged stale in
  `.git/billie-coordination/DEMO_MASTER.md` ~14h before this session started; not resolved by this
  session either, since seizing another session's claimed/uncommitted file is against AGENTS.md.
- `app/services/billie_command/*` and related controllers — held by `claude-e7c99098`. Blocks new
  Billie AI budget-planning actions (NL budget creation/adjustment beyond the existing `budget.create`/
  `budget.update`/`budget.query` handlers).

## Claims held by this session

- `docs/architecture/budget-engine.md`, `docs/progress/BUDGET_ENGINE.md`
- `packages/finance-core/schema/financial-schema.json`, `packages/finance-core/src/ledger/domain.ts`,
  `app/models/finance/domain.rb`, `packages/finance-core/src/budget`,
  `packages/finance-core/test/budget.test.ts`, `test/services/finance/domain_contract_test.rb`

All Phase 5 (UI) paths were released after committing `a12d73e`: `clients/universal/src/pages/{Planning,Budgets}.tsx`,
`App.tsx`, `components/{PlanWithBillie,AskBilliePanel,NextStep}.tsx`, `pages/Manual.tsx`, `styles.css`,
`i18n/{ledger,ledgerLocales}.ts`, `packages/shared-types/schema/module-catalog.json`,
`packages/design-tokens/src/tokens.ts`, and the three `clients/universal/test/*.tsx` files above.

## Next action if resuming

Items 1-2 and 4-8 are done (design, or implementation, as noted above); item 3's Ruby port is the one
`DONE` item with an explicit follow-up still outstanding. Everything genuinely unblocked without
`db/schema.rb`/`config/routes.rb`/`app/services/billie_command/*` has been built. Re-check
`ops/main-commit.sh claims` for those three before starting: the full budgeting-methods/lifecycle data
model (new tables in docs/architecture/budget-engine.md §3), the Ruby port of the calc engine (needs
the same new columns), and Billie NL-to-budget-draft action wiring beyond the existing
`budget.create`/`budget.update`/`budget.query` handlers.
