# Budget workstream: master task list

The persistent source of truth for the Budget redesign. The owner of this file is the Budget orchestrator, Claude Code session
`billieweather-cf` (claim label `claude-70fccfb2`), which reports directly to the project owner.

How to read this file:
- **Requirement-level status:** [BUDGET_TRACEABILITY.md](BUDGET_TRACEABILITY.md). It has 313 atomic requirements from the
  26-section owner specification and amendments 08, 09, 12 and 13.
- **This file tracks** workstreams, defects, dependencies, owner decisions and release status.
- **Evidence rule:** an item is **done** only when a commit SHA and a passing test are named. An agent's report on its own is not
  evidence. The orchestrator checks that every SHA below exists on `main`.

Last reconciled: 2026-12-03 14:30 CST, against `main` and the conversation records.

## 1. Sources and governing instructions

| Source | Where |
|---|---|
| Original 26-section spec (authoritative) | The owner's message in session `ca67ea63`. A recovered copy is in the orchestrator scratchpad as `spec/01_original_spec.md` |
| Amendments | "Resume" (08), "Continue" (09, 12), "Migration coordination" (13), "Unattended execution" (02) |
| Current task | 2026-12-03 owner task (scheduled start 05:50 CST), then the owner updates of 14:00 and 14:10 CST |
| Prior design | [docs/architecture/budget-engine.md](../architecture/budget-engine.md), [BUDGET_ENGINE.md](BUDGET_ENGINE.md), [docs/handoff/budget-engine/](../handoff/budget-engine/) |

Ownership and coordination, as of 14:20 CST:
- The Acting Engineering Director role is permanently terminated. Its records are historical.
- Codex is shut down. Its Budget-related duties passed to the Claude session `billieweather-ea` (`claude-4f5bc6f7`, see
  `bc75c307`).
- Agreed split, confirmed by `billieweather-ea` at 14:2x:
  - **Budget workstream:** `handlers/budget_*.rb`, the `budget.*` entries in `registry.rb`, the `packages/billie-commands` mirror,
    and handler tests.
  - **BAIE:** every eval, fixture, entity runner and the interpreter/corpus. BAIE also runs the eval gates.

## 2. Workstreams and agents

| Agent | Scope | State at 14:30 |
|---|---|---|
| A | Web homepage and shared UI | M1 is done. M2 is in progress, paused by the usage limit until 15:50: controller dispatch of B's operations, `method_status` views, change_method, the template-count test and S2 |
| B | Eight methods and calculations | Done |
| C | Draft lifecycle and Plan with Billie | Draft workflow done. S3 and S6 are in progress, paused until 15:50 |
| D | Templates, periods, scopes, lifecycle, rollover, history, notifications, migrations | Done except S1, paused until 15:50. Some hooks wait for an orchestrator assignment (see §4) |
| E | Mac, Windows and Web parity and sync | Parity fixture fix and Web-bundle guard test in progress, paused until 15:50 |
| F | Traceability, security, regression, release readiness | Matrix re-score in progress, paused until 15:50 |
| G | Billie Command budget handlers: plan_create, draft activate/discard, method-aware BudgetPlan, S4, S5 | Started at 14:2x |
| H | Wire periods, scopes and lifecycle into budget.rb and BudgetActions (W3); maintenance job (W4) | Started at 14:3x |
| Release review | Independent production-safety review of Receivables 2.0, Forecast 2.0, Report Studio and the 7 migrations | Started at 14:0x |

## 3. Completed work (verified: the SHAs exist on main, and tests are named in the commit or report)

| Area | Commits | Test evidence |
|---|---|---|
| M1: Web `/app/budgets` mounts the approved homepage, with a no-JS fallback; the legacy form is removed; drafts are labelled | 609cb1b2 | `budgetsWeb.test.tsx` 9, `budgets.test.tsx` 10, `finance_budgets_homepage_test.rb` |
| Web bundle pipeline: `public/budgets.js` in `build-overview.mjs` and in the bundle-freshness gate | 609cb1b2, 2ca6dc5a, ae336ce0, 5cedfbd0 | `ops/check_bundle_freshness.py` passes at 5cedfbd0; the vm load check passes |
| Whole-plan drafts: propose, revise, validate, preview, confirm (idempotent), reject, cancel, expire, undo | ba9adad3, b6b4feeb, 66fd7a08, bb0338d5 | `budget_drafts_test.rb` 17, controller 6, `budgetDrafts.test.tsx` |
| Eight methods: own semantics, calculations, validation, editing, persistence and monitoring, with Ruby/TS parity | c1f39554, 7fb59e51, dae8c171, a80d87e4, fe2a5c0a | B: 100 Rails, 71 vitest, 30 parity cases |
| Ask Billie page context carries budget status | 6dd8b874 | `ask_billie_page_context_test.rb` 4/4 |
| Periods (9 kinds), compound scopes, lifecycle state machine, rollover, history, notifications (TS and Ruby services) | e742c275, 97c396c7 | finance-core 810 tests; Rails 214 tests |
| Template library API: 54 templates in 11 categories; personal template CRUD on Web and device | 376d2a1c, b1b1e0b7 | `budget_templates_controller_test.rb`, `personalTemplatesPlan` |
| Additive migration 20261204010000 (period, scope, rollover, notification columns and tables) | 26275ee8 | Scratch PG up/down/up |
| SQLite 0036: budget status | a6fd3d84 | cargo test 6, schemaGate |
| Platform parity fixtures and the platform matrix doc | b2ebd610, aadcaf30 | Fixture currently RED (see §5, D-1) |
| Traceability matrix, security tests, release checklist | 8c7ef4cd, e93b9d1f, 7b260b43, 7f42fd9c, e6ba998c, e8a6d5b3 | `budget_security_test.rb` 26, 0 failures, 4 skips at e8a6d5b3 |
| Privacy fix: draft HTTP transport moved to `web/` | bb0338d5 | `privacy.test.ts` passes |
| Test stability: manualBookkeeping explicit timeout | 491cc25e | 2/2 |

## 4. Remaining work, by spec area

The matrix is authoritative for individual requirements. These are the open work packages.

| # | Work package | Spec | Owner | Status |
|---|---|---|---|---|
| W1 | Wire B's operations into `BudgetsController#update` (JSON and HTML); `method_status` views per method; hide inapplicable forms; handle a nil `percentage_plan[:basis]`; change_method in edit | §6, §14, §16 | A | in progress |
| W2 | Plan with Billie: NL to whole plan (`budget.plan_create`), draft activate/discard by voice, method-aware BudgetPlan | §9, §11, §19 | G | in progress |
| W3 | D's hooks into `budget.rb` and `BudgetActions`: `Domain::BUDGET_TRANSITIONS`, `status_on` through BudgetScopes/BudgetPeriods, `transition_status` through `BudgetLifecycle.check`, `query` using the user's today, create/update accepting `period_config` / `scope_rules` / `rollover_policy` / `notification_preferences` / `automation` with validation | §7, §8, §12, §18 | H | in progress |
| W4 | Scheduled evaluation: `BudgetLifecycle#apply_due`, `BudgetHistory#close_due_periods` and `BudgetNotifications#evaluate` from a job or page load; notification delivery UI; auto-renew of one-off budgets | §7, §12, §18 | H (job); notification UI open | in progress |
| W5 | Views beyond cards and list: table, progress, timeline, chart, variance; view preference persisted (`view_preference`) without changing data | §2.6, §15 | A | open |
| W6 | Template names and descriptions localized in 6 languages (keywords already are) | §5, §20 | D | open |
| W7 | Period-specific overrides API (`finance_budget_periods.overrides`) | §7 | D | open |
| W8 | Device sync of the new Rails columns and status; local client writes `budgets.status` | §22, §23 | E | open |
| W9 | Inline conversation on Web, so Plan with Billie no longer hands off to the Ask Billie panel: needs a cookie or session transport for the shared Conversation (owned by BAIE's history lane) | §3.2 | coordinate with `billieweather-ea` | open, needs coordination |
| W10 | Template search context passed into Billie; initial-text prop on PlanWithBillie for desktop | §5.2.7 | C/A | open |
| W11 | Duplicate an existing budget | §5.4.4, §11 | A/D | open |
| W12 | Per-line actuals for revenue & expense lines; tag and account scopes for simple limits | §6.6, §6.7, §8 | B/D | open |
| W13 | Re-score the matrix after all of the above; final integrated regression | §24–26 | F | in progress |

## 5. Defects and failing checks

| ID | Defect | Owner | Status |
|---|---|---|---|
| D-1 | `budget-platform-parity.json` expectations out of date after 7fb59e51 (Rails and TS agree with each other) | E | in progress |
| D-2 | `module_catalog_test`: `budget_drafts` controller not mapped. The file is held, with uncommitted edits, by Data Hub `claude-583ee38e` | Data Hub (asked in DEMO_MASTER, 12:0x) | waiting |
| D-3 | `/app/forecast` duplicate id `forecast_feedback_reasons_` (page_structure_test) | Forecast `claude-d74677c3` | waiting |
| D-4 | `package.test`: `tauri.conf.json` 0.9.0 vs `package.json` 0.9.1 | release coordinator `claude-7d7a1895` | waiting |
| D-5 | `ocr/browser.real.test.ts` "Invalid workerSrc" (real-browser OCR) | OCR program | not Budget; to triage |
| D-6 | Session revocation coverage for the Reports client routes | Reports | **fixed, 6566d7b6** |
| S1 | Lifecycle `reason` unbounded (Low) | D | in progress |
| S2 | Replay of the plan form applies twice (Medium) | A | in progress |
| S3 | `applyEdit` forecast stores unknown keys (Low) | C | in progress |
| S4 | BudgetQuery reports non-active budgets as live (Medium) | G | in progress |
| S5 | `budget_plan.rb` preview and execute use different parsers (Info) | G | in progress |
| S6 | Draft `source_of` fields unvalidated (Low) | C | in progress |

## 6. Cross-module dependencies

| Dependency | Counterpart | State |
|---|---|---|
| Billie Command budget handlers, registry and evals | BAIE `billieweather-ea` (`claude-4f5bc6f7`) | Split agreed at 14:2x; G is implementing; BAIE runs the gates on G's SHAs |
| `module_catalog.rb` line (D-2) | Data Hub `claude-583ee38e` | waiting; not answered |
| Forecast duplicate id (D-3); ship-safety of Forecast 2.0 | Forecast `claude-d74677c3` | not answered; independent review running |
| Ship-safety of Receivables 2.0 | Receivables `claude-1c18f921` | not answered; independent review running |
| Report Studio stays off (`BILLIE_FEATURE_REPORTS_STUDIO`) | Reports `claude-681be306` | flag added in 3bc583af; independent review confirming |
| `db/schema.rb` and new migrations | whoever holds the claim | coordinate with the holder; new migrations must be additive |

## 7. Owner decisions pending

| # | Question | Options | Recommendation | Impact |
|---|---|---|---|---|
| OD-1 | Apply the constraint relaxations in `docs/handoff/budget-engine/migrations/20261204010100_relax_budget_period_and_scope_constraints.rb` and `sqlite_next_budget_live_scope.sql` | (a) approve as a separate database release; (b) keep month/year only | (a). The changes only widen a CHECK and narrow a unique index to live statuses; they are reversible and were verified up/down/up | Without it, budgets can't be saved with the 7 new period kinds, and a draft can't share scope with an active budget. Not strictly additive, so the release is a database release |
| OD-2 | Plan with Billie on Web: hand-off to the Ask Billie panel (current) vs an inline conversation | (a) keep the hand-off; (b) build a session transport for the shared Conversation (W9) | (b), coordinated with BAIE's history lane | §3.2 wants a persistent inline conversation on the Budgets page |

## 8. Release status

| Environment | Budget state |
|---|---|
| Development (auto-deploy from main) | Follows `main`; M1 and later Budget commits deploy automatically |
| Production | `74faa68b` (tag v0.9.1), deployed 2026-12-04 00:17 CST by another session's authorized release. Cloud Run `billie-prod-rails-00019-69z`; database release, all gates passed. **Live:** M1 and every Budget commit through `59260a09`, incl. migration 26275ee8 and SQLite 0036. Verified independently 00:5x: public `budgets.js`/`budgets.css` byte-match the commit, the live bundle load-checks, `/app/budgets` redirects to sign-in. Later Budget work ships in the next release (base `74faa68b`) under the same 7 conditions |

Production release (owner authorization, 14:00 CST). It proceeds without further confirmation once **all** of these hold on one exact SHA:
1. Full Rails + Vitest + tsc + the 3 BAIE evals pass. At 5cedfbd0: Rails 3123 tests with 5 failures (D-1, D-2, D-3, plus D-6, now fixed, and one more to identify); vitest 2784 tests with 3 failures (D-4, D-5); tsc clean.
2. Every committed Web bundle is fresh and load-checked (passes at 5cedfbd0).
3. Every included migration is reviewed and verified (review running; 26275ee8 verified).
4. Receivables 2.0 and Forecast 2.0 are confirmed production-safe or isolated (review running; silence is not approval).
5. Report Studio stays disabled.
6. No existing Production feature is degraded.
7. All gates pass: backup, full rehearsal (this is a database release), security, environment boundaries.

If isolation is impossible without disabling a live feature, hold the release and keep building.

## 9. Acceptance

Final visual and functional acceptance belongs to the owner only. Agents do no GUI acceptance testing. This list never records owner
acceptance.
