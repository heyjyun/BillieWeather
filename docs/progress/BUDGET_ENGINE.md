# Budget Engine redesign — progress tracker

Session: `claude-ca67ea63`. Plan: `docs/architecture/budget-engine.md`. Update this file at each
checkpoint so work can resume after a context/usage interruption without repeating it.

## Status legend
DONE / IN PROGRESS / BLOCKED / NOT STARTED

## Checklist

1. Inspect existing Budgets implementation — **DONE** (2026-12-02). Findings folded into
   `docs/architecture/budget-engine.md` §1.
2. Architecture plan written — **DONE** (2026-12-02). `docs/architecture/budget-engine.md`.
3. Calculation engine (`packages/finance-core/src/budget/engine.ts` + Ruby port) — **NOT STARTED**.
4. Template library (`packages/finance-core/src/budget/templates.ts` + search) — **NOT STARTED**.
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

- `docs/architecture/budget-engine.md`, `docs/progress/BUDGET_ENGINE.md` (this file).
- (append as more are claimed)

## Next action if resuming

Pick up at the first NOT STARTED item above whose prerequisites are unblocked. As of 2026-12-02 that
is item 3 (calculation engine), which has no file-claim dependency.
