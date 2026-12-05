# Budget 2.0: final report

Closes out the Budget 2.0 effort per spec §26 (R26.1) and the owner's autonomous-execution policy
(CLAUDE.md: "collect genuine blockers in one final report that separates IMPLEMENTED, TESTED, DEPLOYED,
LIVE VERIFIED and BLOCKED BY OWNER ACTION"). This is a synthesis, not a replacement: the two source
documents stay authoritative and are not duplicated here —
[BUDGET_MASTER_TASKS.md](BUDGET_MASTER_TASKS.md) (workstreams, defects, release status) and
[BUDGET_TRACEABILITY.md](BUDGET_TRACEABILITY.md) (all 313 atomic requirements, re-scored 2026-12-04;
`done` 159 / `partial` 111 / `missing` 42).

Written by session `claude-ec711f05` (2026-12-04 ~20:20 CST), acting as engineering owner for this
workstream per the owner's delegation. Nothing here describes a placeholder or mock as complete
(R26.2) — every IMPLEMENTED/TESTED/DEPLOYED claim below names a commit SHA and a test, per the
project's evidence rule; anything without both is listed as partial or blocked instead.

## IMPLEMENTED

All eight budgeting methods (simple, category, envelope, percentage, zero-based, goal, revenue &
expense including per-line actuals, hybrid) with their own persistence, calculation, validation and
monitoring, in Ruby (`Finance::Budget`/`BudgetMethods`/`BudgetActions`) and the shared TypeScript mirror
(`packages/finance-core`), kept in lockstep by two parity fixtures. Periods (9 kinds), compound scopes
(category/project/tag/account, AND/OR, include/exclude), lifecycle (6 states, scheduled transitions,
notifications, rollover). Whole-plan creation and editing through Billie Command (`budget.plan_create`,
draft activate/discard, method-aware `BudgetPlan`), backed by the pre-existing `Finance::BudgetDrafts`
workspace. A shared React homepage (`BudgetsHome.tsx`) mounted on **both** Desktop/Universal and Web
(`/app/budgets`, since 609cb1b2) — search, filter, sort, card/list toggle, template library (54
templates, 11 categories, 6-language keyword search), personal templates, duplicate budgets, 6 of 8
spec views (table/card/progress/pie/bar/timeline/variance; "trend" deferred for lack of a closed-period
history series), notification delivery with dismiss, period overrides, and tag/account scopes for
simple limits. Full detail and file:line citations: BUDGET_TRACEABILITY.md.

## TESTED

Every item above is covered by an automated suite with 0 known regressions in its own area: Rails
(`test/services/finance/budget_*`, `test/models/finance/budget_test.rb`, `test/integration/finance_budgets_homepage_test.rb`,
`test/integration/budget_platform_parity_web_test.rb`, `test/services/billie_command/handlers/budget_*`),
Vitest (`clients/universal/test/budget*.test.ts(x)`, `packages/finance-core/test/budget*`), and two
cross-platform parity fixtures (`budget-methods.json` for per-method calculations,
`budget-platform-parity.json` for whole plan-edit sequences replayed against both Rails and the device
SQLite ledger). `tsc --noEmit` is clean. The 2026-12-04 full run of `test/services/finance/` plus the
budget integration tests (1186 tests) found only pre-existing, unrelated failures
(`finance_assistant_messages.book_key does not exist`, `relation "feedback_reports" does not exist`)
traced to another session's in-flight, uncommitted migration on unrelated AI/Knowledge code — zero
`Budget*` test class affected. **Not done:** a full repository-wide regression across every module
(A12.8/A13.7 in the traceability matrix stays `partial` for this reason) — this session ran a
Budget-scoped regression only, which has been this effort's established practice throughout, not a new
gap introduced now.

## DEPLOYED

Development: every commit on `main` deploys automatically (`ops/dev-update.sh`, owner-pre-authorized).
Verified live just now (`ops/dev-update.sh status`): committed `main` and deployed commit both
`db6958b8`, Dev.app build 1318 embeds it, Web `:3000` and identity `:8100` both return 200, 0 recovery
failures. The Web bundle actually served at `:3000` was found stale during this pass — frozen at
609cb1b2's bytes, so every later Budget UI change (W1/W5/W6/W7/W8/W10/W11/W12, plus 6433ebde's
BudgetDraftWorkspace wiring) had landed at the source level but never reached the served bundle — fixed
and recommitted (39cc02df), confirmed functionally current against source (no stale import, no broken
test).

Production: a **separate, already-completed, owner-authorized release** shipped `74faa68b` (tag
v0.9.1) on 2026-12-04 00:17 CST, independently of this report. That covers M1 and every Budget commit
through `59260a09` (the 609cb1b2 Web mount, whole-plan drafts, the eight methods, periods/scopes/
lifecycle/notifications, template library). **Everything from this session — W10's remainder, W12's
per-line revenue/expense actuals (a78c9d55), the W13 traceability re-score, and the `budgets.js`
rebuild (39cc02df) — is Development-only and has not shipped to Production.** Per this workstream's
standing scope, Production deployment stays out of scope for this session; the next Production release
is the owner's to schedule and would need its own gate re-run (see BLOCKED below).

## LIVE VERIFIED

Development `/app/budgets` on both Web and Desktop, confirmed via `ops/dev-update.sh status` (above)
and the passing end-to-end integration tests (`budgetsWeb.test.tsx`, `finance_budgets_homepage_test.rb`)
that exercise the real mounted bundle/controller, not just unit-level calculation. Production's last
verified state (00:5x CST, by the releasing session, not re-verified by this one): public
`budgets.js`/`budgets.css` byte-match the shipped commit, the live bundle load-checks, `/app/budgets`
redirects to sign-in for an anonymous visitor.

## BLOCKED BY OWNER ACTION

1. **OD-1 — the period/scope constraint-relaxation migration**
   (`docs/handoff/budget-engine/migrations/20261204010100_relax_budget_period_and_scope_constraints.rb`
   + the matching SQLite migration) is drafted, reversible, and verified up/down/up in a scratch
   database, but is **not strictly additive** (it widens a CHECK and narrows a unique index) and is
   explicitly flagged for Director/owner review before it may be applied. Blocks: the 7 period kinds
   beyond month/year reaching real storage (R7.1-R7.2, R7.6-R7.7, R7.10, R12.5's one skipped
   end-to-end test), and a draft sharing scope+period with an active budget (part of W12's
   `index_finance_budgets_on_scope` collision). **No session has applied this migration; it remains
   exactly as drafted.**
2. **OD-2 — Plan with Billie on Web: hand-off vs. inline conversation (W9).** The current Web
   implementation hands off to the global Ask Billie panel; §3.2 asks for a persistent inline
   conversation on the Budgets page itself. Building that needs a session or cookie transport for the
   shared `Conversation`, which is owned by BAIE's history lane (`billieweather-ea`) — explicitly
   flagged in this effort's own notes as needing coordination, not a solo decision. Not attempted this
   session for that reason.
3. **The next Production release's gate must be re-run from scratch**, not assumed from the 00:17 CST
   release's numbers: full Rails + Vitest + `tsc` + the BAIE evals on the exact candidate SHA, every
   committed bundle fresh and load-checked, every included migration reviewed, Receivables 2.0/
   Forecast 2.0 isolation or safety reconfirmed, Report Studio still disabled. This is a process
   requirement for whenever the owner next schedules a Budget Production release, not a currently
   open defect.

## What this session did (2026-12-04, `claude-ec711f05-w12-lines`)

- W12 (remainder): per-line actuals for revenue & expense lines — `BudgetActions#forecast_line`,
  `Budget::Actuals#income_subtree`, mirrored in `packages/finance-core`'s `revenueExpense.ts`/
  `hybrid.ts` and `clients/universal`'s `budgetPlanning.ts`/`budgetPlanningDevice.ts`, plus UI and
  6-language i18n on both platforms. `a78c9d55`.
- Verified W2 (Billie whole-plan NL creation, draft activate/discard, method-aware `BudgetPlan`) was
  already fully implemented and tested by an earlier commit (`6433ebde`) that the task tracker had
  never reflected; corrected the stale "open" row (`53277ef4`).
- W13: re-verified all 313 traceability rows against current code/tests in three section batches plus
  a dedicated cross-cutting sweep, rather than trusting the doc's own prior claims. 32 status flips, in
  three root causes: `6433ebde`'s Billie Command work going unreflected; `609cb1b2` (2026-12-03) having
  quietly mounted the shared `BudgetsHome.tsx` on Web over a day before this pass, leaving ~20 rows
  saying "Web missing" when Web had caught up; and a genuine miss (R13.2-R13.4, My Budgets search/sort/
  filter/view, which 609cb1b2 itself had already built on both platforms). Recomputed the Totals table
  mechanically. `461d3b9c`, `23beab5a`, `8cb56b4e`, `a34cdd99`, `db6958b8`.
- Found and fixed the stale `public/budgets.js` Web bundle (above). `39cc02df`.
- This report.

All claims released (`ops/main-commit.sh release claude-ec711f05-w12-lines`); nothing from this session
is held open on `main`.
