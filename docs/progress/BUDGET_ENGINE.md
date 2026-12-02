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
   - **Known gap:** only English + a handful of seeded Chinese keywords; §5.2 "localized search terms"
     is not done for es/ja/ko, and template display names aren't yet wired into the i18n `Messages`
     objects (that's part of item 5, the UI phase).
5. Budgets page redesign (own page, persistent Billie panel, My Budgets, template browser, empty
   state) against today's `Budget` fields — **NOT STARTED**.
6. Rails test coverage for existing `Finance::Budget`/`Finance::BudgetsController` — **NOT STARTED**.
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
- `packages/design-tokens/src/tokens.ts`

## Next action if resuming

Pick up at item 5 (Budgets page redesign): own page under `clients/universal/src/pages`, persistent
"Plan with Billie" panel (reuse the existing Ask Billie component — do not build a second assistant),
My Budgets list, template browser wired to `searchTemplates`, empty state (§4). Build against today's
`Budget` type in `clients/universal/src/services/ledger.ts` (not claimed as of 2026-12-02) — do not
fake method/lifecycle UI that has nowhere real to write to yet. Then item 6 (Rails test coverage for
the existing model/controller, currently zero).
