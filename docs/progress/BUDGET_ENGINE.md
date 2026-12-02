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
   `950a3af`). 21 tests (551 in the full finance-core suite — confirmed green by running vitest from
   `clients/universal`, see "vitest invocation" note below), design-tokens (12) green, tsc clean.
   Ruby port — **DONE** (2026-12-02, commit `f5ba33c8`): `app/services/finance/budget_engine.rb`
   mirrors it case-for-case (BigDecimal dollars, not integer minor units — matches
   `Finance::Budget#amount`'s convention, a deliberate adaptation not a literal port). Pure functions,
   no ActiveRecord, so it needed none of the blocked method/allocation columns. 11 tests
   (`test/services/finance/budget_engine_test.rb`), verified in an isolated `git archive` snapshot (see
   "testing under concurrent schema contention" below) and standalone outside the Rails boot process.
   Neither engine (TS or Ruby) is wired to persistence yet — both wait on §3/`db/schema.rb` for the
   method/allocation columns a real envelope/goal/percentage/zero-based/revenue-expense budget needs.
4. Template library (`packages/finance-core/src/budget/templates.ts` + search) — **DONE** (2026-12-02,
   commit `950a3af`). 33 system templates across all 11 categories; covered by the same test file.
   Not yet wired into a UI (item 5). User-created personal templates need `finance_budget_templates`
   (item 7, blocked).
   - **Known gap:** not re-exported from `packages/finance-core/src/index.ts` — that file is claimed
     by `claude-fc3986bc`. Consumers import `@billie/finance-core/src/budget/{engine,templates}`
     directly (relative path) until that claim clears, then add one `export * from "./budget"` line.
   - Template display names/categories/methods/periods are now in the i18n `Messages` objects for
     every supported locale (done as part of item 5). Search keywords: every one of the 33 templates
     now has at least one Simplified Chinese synonym (2026-12-02, commit `6dcd7c0`; was 4/33), locked
     in by a regression test (commit `a1314317`: every template asserted to contain a Han-script
     keyword, plus three direct Chinese-query assertions). es/ja/ko synonyms are still **NOT
     STARTED** — English keywords still match in those locales (the search is substring matching on
     the raw keyword list, not locale-filtered), just without a native-language synonym.
   - User-created/saved personal templates ("create, save, reuse, edit, delete their own templates")
     — still **NOT STARTED**, needs `finance_budget_templates` (item 7, blocked on `db/schema.rb`).
   - **Correction, 2026-12-02:** the earlier "vitest environment is broken" finding in this file was
     wrong. `packages/finance-core` has no `vitest.config.*` of its own; it must be run via
     `clients/universal`'s config (`cd clients/universal && node node_modules/vitest/vitest.mjs run
     ../../packages/finance-core/test/`), the only one with `globals: true` and the include glob that
     covers `packages/*/test`. Running vitest from the repo root or from inside
     `packages/finance-core` resolves the wrong (or no) config and fails with
     `ReferenceError: describe is not defined` — a wrong invocation, not a broken shared environment.
     Confirmed: 551 tests green that way.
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
9. Budget domain action service (`app/services/finance/budget_actions.rb`) — **DONE** (2026-12-02,
   commit `edb283ff`). Owner's "Architecture Correction" / "Coordination with the Concurrent Billie
   NLP Development" messages: do not build a second conversational/NLP pipeline for budgets, and do
   not touch `app/services/billie_command/*` (owned by another session, see Blockers). Built instead:
   `Finance::BudgetActions`, a structured create/update/delete/query surface over `Finance::Budget`
   with no `ActionController` and no `billie_command` dependency — same capability
   `Finance::BudgetsController` already had (category/project/everything scope, amount, alert_percent,
   period), now behind one reusable, independently-testable service. The controller was refactored to
   delegate to it (behavior-preserving; same 12 controller + 10 model tests still green, plus 11 new
   service tests — 46 tests, 164 assertions total, 0 failures). The file's trailing comment is the
   integration contract for the billie_command-owning session: how `BudgetSet`/`BudgetQuery` would
   call into this service instead of `Finance::Budget` directly, which also lifts their current
   category-only limitation (`project_id: nil` hardcoded) for free — not applied to `billie_command`
   files by this session. `docs/architecture/budget-engine.md` §7 has the full note.
   - Does not yet cover methods beyond today's single spending-limit shape (allocate/transfer/
     set_goal/etc.) — those need §3's new tables first.

## Testing under concurrent schema contention (read before running `bin/rails test`)

As of this update, `db/schema.rb` and `db/migrate/` are under very active concurrent use: at least
three other sessions (`claude-acctredesign`, `claude-ebdfd0-tax`, and the credit-facility work that
landed as commit `0ce2ee4e` mid-session) have uncommitted migration files on disk at various points,
which makes Rails' `maintain_test_schema!` pending-migration check fail for **any** test file,
regardless of what it touches — not specific to Budget Engine work and not something to fix by running
`db:migrate` on another session's behalf (that would touch their uncommitted schema/migration claim).
Worked around per AGENTS.md's own suggestion ("to test exactly what is committed, export it with
`git archive <sha> | tar -x` into a scratch directory"): `git archive HEAD` into a scratch dir (which
naturally excludes everyone's uncommitted files, including pending migrations), overlay the
not-yet-committed files being tested, then `RAILS_ENV=test bin/rails db:test:prepare && bin/rails
test` in that scratch copy — its test database gets a plain, unsuffixed name (the suffix in
`config/database.yml` is derived from the git worktree path, which a plain `tar` extraction has none
of), so it is fully isolated from the shared repo's own test database. Used for both commits `f5ba33c8`
and `edb283ff` in this session.

## Blockers (re-check `ops/main-commit.sh claims` before retrying)

- `db/schema.rb` — claimed by `codex-account-sync` since 2026-12-01, but genuinely live: re-checked
  several times this session and found real, changing, concurrent uncommitted hunks from multiple
  other sessions (`claude-ebdfd0-tax`'s `tax_workspace_revisions`/`tax_workspaces`,
  `codex-account-sync`'s `official_account_sync_runs`), plus commit `0ce2ee4e` (credit facility
  tables) landing mid-session through the proper claim/lock flow. This is not a stale/abandoned claim
  to recover — it is a busy, correctly-functioning shared file under heavy load right now. A documented
  technique exists for adding one more hunk without disturbing others' (`schema-rb-hunk-commits` in
  this session's memory, owner-approved for a prior single-competing-hunk case), but attempting it
  during the observed level of concurrent flux (the file's git status briefly showed a conflicting
  staged-delete-plus-untracked-recreate state for one migration file mid-session, resolving on its
  own) was judged too likely to corrupt another session's in-flight work; not attempted this session.
  Blocks: the full budgeting-methods/lifecycle data model (§3), `finance_budget_templates` for
  user-saved templates, the Postgres unique-index fix noted in §6.
- `config/routes.rb` — held by `codex-account-sync`; its actual diff is small, stable, and unchanged
  across repeated checks this session (one isolated 7-line `account_sync` resource block) — a good
  candidate for the hunk-merge technique if a session takes on a route that's needed before
  `codex-account-sync` finishes, but no route was needed this session (the controller already existed;
  this session only changed its internals). Blocks: a template-library API, draft/action endpoints.
- `app/services/billie_command/*` — not currently listed in `ops/main-commit.sh claims`, but owned and
  actively developed by another session per `.git/billie-coordination/DEMO_MASTER.md` (billieweather-eb
  / `claude-3387de7f`: Billie Command Phases 6-9 shipped this cycle, including a dedicated NLP-tables
  migration). Per the owner's explicit "Architecture Correction" messages this session, not to be
  duplicated or modified independently even while unclaimed — coordinate via the integration contract
  in item 9/§7 instead of editing these files directly.

## Claims held by this session

- `docs/architecture/budget-engine.md`, `docs/progress/BUDGET_ENGINE.md`
- `packages/finance-core/schema/financial-schema.json`, `packages/finance-core/src/ledger/domain.ts`,
  `app/models/finance/domain.rb`, `packages/finance-core/src/budget`,
  `packages/finance-core/test/budget.test.ts`, `test/services/finance/domain_contract_test.rb`
- `app/services/finance/budget_engine.rb`, `test/services/finance/budget_engine_test.rb`,
  `app/services/finance/budget_actions.rb`, `test/services/finance/budget_actions_test.rb`,
  `app/controllers/finance/budgets_controller.rb`

All Phase 5 (UI) paths were released after committing `a12d73e`: `clients/universal/src/pages/{Planning,Budgets}.tsx`,
`App.tsx`, `components/{PlanWithBillie,AskBilliePanel,NextStep}.tsx`, `pages/Manual.tsx`, `styles.css`,
`i18n/{ledger,ledgerLocales}.ts`, `packages/shared-types/schema/module-catalog.json`,
`packages/design-tokens/src/tokens.ts`, and the three `clients/universal/test/*.tsx` files above.

## Next action if resuming

Items 1-2 and 4-9 are all done (design, or implementation, as noted above). Everything genuinely
unblocked without `db/schema.rb`/`config/routes.rb`/`app/services/billie_command/*` has been built,
including the Ruby calc engine and the structured budget domain action service (items 3 and 9). The
only remaining Budget Engine work is on the other side of those three claims; re-check
`ops/main-commit.sh claims` (and `.git/billie-coordination/DEMO_MASTER.md` for billie_command, since
it isn't always in the claims file) before starting any of:
  1. The full budgeting-methods/lifecycle data model (new tables in §3) — needs `db/schema.rb` free
     long enough to use the hunk-merge technique safely (see "Blockers" above on why this session
     judged the moment too volatile to attempt it); once applied, extend `Finance::BudgetActions` with
     `allocate`/`set_goal`/`transfer`/lifecycle methods backed by `Finance::BudgetEngine`.
  2. `finance_budget_templates` for user-created/saved personal templates — same schema dependency.
  3. A template-library API / draft endpoints — needs `config/routes.rb` free (its current hunk is
     small and stable; low-risk for the hunk-merge technique if routes are actually needed).
  4. Wiring `BudgetSet`/`BudgetQuery` (or new `budget.allocate`/`budget.delete` commands) to
     `Finance::BudgetActions` per the integration contract in `budget_actions.rb`'s trailing comment
     and architecture doc §7 — coordinate with the billie_command-owning session rather than editing
     those files directly.
  5. es/ja/ko template search-keyword synonyms (zh-CN/zh-TW already done).
  6. Re-run the full repo-wide `bin/rails test` (not just the Budget Engine files) once the
     cross-session pending-migration contention documented above has cleared, to catch anything this
     session's isolated-snapshot testing couldn't (cross-file interactions with the newly-landed
     tables from other sessions).
