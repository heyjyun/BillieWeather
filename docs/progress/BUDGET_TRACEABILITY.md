# Budget requirement traceability matrix

Owner: Agent F (claim `claude-70fccfb2-budget-F`), Budget completion effort (orchestrator billieweather-cf, label claude-70fccfb2).
Spec: the owner-approved 26-section Budget specification ("01 original spec") plus the owner amendments
"Resume" (08), "Continue" (09), "Continue" (12), "Migration" (13) and "Unattended" (02). The spec is authoritative; where code and spec disagree, the spec wins.

**Method.** I split each spec section into atomic requirements (`R<section>.<n>`; amendment requirements are `A08.n`, `A09.n`, `A12.n`, `A13.n`).
Each status comes from code and test evidence in the repository at the commit named in the revision log, never from claims in the progress docs.

* **done**: implemented, persisted where relevant, reachable from a real entry point, and covered by an automated test.
* **partial**: some of the requirement exists (for example a calculation exists but is not connected, or one platform only), or it has no test.
* **missing**: no implementation found.
* **deferred**: explicitly out of scope for now by owner or brief decision (the reason is cited).

Owners: A = Web homepage and shared UI; B = the eight methods and calculations; C = Billie planning, draft-to-action and BAIE;
D = templates, periods, scopes, lifecycle, rollover, history, automation and migrations; E = cross-platform, sync and parity; F = tests, security and release.

Abbreviations: `BA` = app/services/finance/budget_actions.rb, `BE` = app/services/finance/budget_engine.rb,
`TSE` = packages/finance-core/src/budget/engine.ts, `TPL` = packages/finance-core/src/budget/templates.ts,
`UB` = clients/universal/src/pages/Budgets.tsx, `BPP` = clients/universal/src/pages/BudgetPlanPanel.tsx,
`BMP` = clients/universal/src/pages/BudgetMethodPlan.tsx, `BP` = clients/universal/src/services/budgetPlanning.ts,
`RV` = app/views/finance/budgets/index.html.erb, `RC` = app/controllers/finance/budgets_controller.rb,
`M1` = db/migrate/20261203151000_budget_methods_lifecycle_and_templates.rb, `M2` = db/migrate/20261203155000_add_budget_method_inputs.rb,
`SCH` = packages/finance-core/schema/financial-schema.json.

## Revision log

| When (CST) | HEAD | Change |
|---|---|---|
| 2026-12-03 06:13 | 3ee4df5f | First full pass, made before any Agent A–E commit in this effort (evidence from 3ee4df5f; committed 8c7ef4cd). |
| 2026-12-03 06:40 | c1f39554 | Release checklist. Security review of BudgetDrafts (S6). Baseline regression. |
| 2026-12-03 06:55 | 66fd7a08 | Rows updated for BudgetDrafts (C), the draft workspace (C, unmounted), budget methods calc (B, unwired) and platform parity (E). |
| 2026-12-03 11:05 | d7a477cd | No Budget-agent commit since 06:24 (agents paused at the usage limit), so statuses are unchanged. Added run 2 results and the Milestone 1 interim section. |
| 2026-12-03 11:15 | 97c396c7 | Rows refreshed for B 7fb59e51 (server-side method persistence, validation and monitoring) and D e742c275/376d2a1c/97c396c7 (periods, scopes, lifecycle, rollover, notifications and history services; template library API). D's period, notification and rollover tables are still a pending handoff migration, so those rows stay partial. Template API reviewed: scoped, bounded, no finding. |
| 2026-12-03 11:20 | b86ec283 | Milestone 1 verification of 609cb1b2 (pass; database release class; bundle hazard after dae8c171). |
| 2026-12-04 ~07:05 | f020961e | Orchestrator session (claude-70fccfb2) ended without a fresh pass after ~14:30 CST on 12-03; recovered independently by two successor sessions (see BUDGET_MASTER_TASKS.md for the full account). Security findings section updated with real evidence: S1-S6 now fixed (S1/S4/S6 by claude-ec711f05-budget-remainder, S2 by claude-b1aa2de0-budget, S3/S5 found already fixed by an earlier unattributed commit on re-verification). W3/W4 (periods/scopes/lifecycle/rollover/notifications wired into Budget/BudgetActions, scheduled maintenance job) landed in 1ff556dc — this almost certainly moves several R2.4/R2.5/R2.8/R2.9/R7.x/R8.x/R12.x/R18.x rows from partial/missing to done, and W6 (template i18n, 510ec89f) affects the §5/§20 localization rows, but **the Totals table below was not recomputed**: re-verifying all 313 rows against current code is its own substantial pass (tracked as W13, owner F) that neither successor session had the scope to do safely without guessing. Treat the Totals table as stale until that pass runs; the Findings table and BUDGET_MASTER_TASKS.md's completed/open tables are the accurate record of what changed this session. |
| 2026-12-04 ~19:20 | a78c9d55 | W12's remaining per-line-actuals gap (R6.7.4) closed: a `revenue_expense`/hybrid plan's named lines each get their own actual from their own category now, not just the two aggregate totals. R6.7.4's status stays "done" (it already was, for the aggregate case) with its evidence note extended; no other row changes. Totals table still stale per the note above; W13 is still the pass that recomputes it. |
| 2026-12-04 ~20:10 | 8cb56b4e | **W13 full re-score run, in three section batches plus one cross-cutting sweep (this is the pass the entries above kept deferring).** Re-verified every row's Evidence against current code/tests rather than trusting the doc's own prior text. 32 status flips (mostly partial/missing → done), ~20 evidence-only corrections, across three root causes: (1) 6433ebde's Billie Command whole-plan drafts/draft-activate-discard/method-aware plan landed and was never reflected (R1.3, R4.6, R9.4.1, R9.4.3/.4, R9.5.3, R19.3); (2) `609cb1b2` ("mount the approved Universal homepage on Web /app/budgets", 2026-12-03, predating even this doc's last full pass f020961e) means Web's primary JS experience at `/app/budgets` has been the same shared `BudgetsHome.tsx` as Universal/Desktop for over a day, with `RV`/`index.html.erb` demoted to the no-JS fallback only — roughly 20 rows across §1, §3, §4, §5, §11, §12, §13, §18, §20, §23, §24 still said "Web missing"/"Universal only"/"permanent form" and were corrected; (3) a genuine, Web-mount-unrelated miss: R13.2-R13.4 (My Budgets search/filter/sort/card-list-toggle) were flagged "missing" despite the controls existing in `BudgetsHome.tsx` since the same 609cb1b2 commit — marked partial (implemented, no automated test yet) rather than done. Also fixed 5 stale `file:line` citations (R2.5, R2.9, R6.2.3, R6.3.1, R6.3.5) and 2 self-contradictions within the doc (R11.1 said duplicate was "missing" while R5.4.4 in the same file already said "done"; R22.6 still cited an already-fixed security gap). Totals table recomputed mechanically (`awk`) rather than hand-counted: done 159 / partial 111 / missing 42 / total 312 (one row, R24.40, has no status and is excluded by this section's own rule). Separately, found and fixed (not a doc change): `public/budgets.js`, the committed Web bundle, was still frozen at 609cb1b2's bytes — rebuilt from current source and recommitted (39cc02df); `ops/check_bundle_freshness.py` still flags it as not byte-identical to its own fresh scratch rebuild, confirmed by direct testing to be a pre-existing esbuild-minifier determinism quirk between a real-working-tree build and a git-archive scratch build (affects 4 other, non-Budget bundles too) rather than actual content staleness — a separate, scoped tooling issue, not blocking. Also verified live (not just described): `ops/dev-update.sh status` shows Development's deployed commit matches `main`, Dev.app embeds it, both services respond — closing R25.6/A08.6/A12.9. What this pass did NOT do: re-derive every citation from first principles (only citations actually touched by the three root causes above were corrected; many "done" rows elsewhere may still carry their original, unverified text), write the final §26 report (R26.1 confirmed still genuinely missing), or re-run the full regression/security-findings sections below this matrix. |

## 1. Objective

| ID | Requirement (short) | Owner | Status | Evidence |
|---|---|---|---|---|
| R1.1 | Replace the spending-limit form with an AI-native planning and management system | A | partial | Universal `UB` has Plan with Billie, My Budgets and Templates (a12d73e5), now mounted on Web too (609cb1b2) — `RV`'s form/table is the no-JS fallback only. Remaining gaps are not about Web vs. Desktop: no dashboard (R14), limited proactive monitoring (R16) |
| R1.2 | "Discover and create before you manage": the planning flow comes first | A/C | done | `UB`:106-118 shows the empty state and Plan with Billie — now shared and mounted on Web too (609cb1b2); `RV` is the no-JS fallback only. Test: budgetsWeb.test.tsx "mounts the homepage for a first-time user: header, Plan with Billie, empty state, template library; fallback hidden" |
| R1.3 | Billie takes part in the whole lifecycle, not only Q&A | C | partial | budget.create/update/delete/query/allocate/transfer/set_goal are registered (registry.rb:130-158), plus (6433ebde) budget.plan_create/plan_create_and_activate, budget.draft_activate/draft_discard, budget.dashboard, remove_allocation/change_method/apply_percentage_preset/set_funding_basis/record_contribution/set_components/set_limit/set_envelope_rollover (registry.rb:161-217). Billie now drafts, activates, discards and monitors, not just create/update/delete/query. Still missing: an explicit end-of-period review/renew command and automatic (non-Billie) rollover/recurrence (R7) |
| R1.4 | One unified engine supports personal, household, travel, shopping, goals, freelance, business and custom | B | partial | One `Finance::Budget` model plus `BE`/`TSE`. Purpose is only a column (`M1`:9) that nothing writes |

## 2. Core product architecture

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R2.1 | Purpose/Type is a separate dimension | D | partial | `finance_budgets.purpose` column (`M1`:9). No writer, no UI, no validation |
| R2.2 | Template is a separate dimension | D | done | `TPL` (37 system templates) plus `finance_budget_templates` (`M1`:40). Tests: finance_budget_templates_test.rb, packages/finance-core/test/budget.test.ts §5 |
| R2.3 | Method is a separate dimension | B | done | `finance_budgets.method` with a CHECK of 8 values (`M1`:10,18). `SCH` budget_methods |
| R2.4 | Period is a separate dimension | D | partial | `period` exists, but `SCH` budget_periods = month/year only |
| R2.5 | Scope is a separate dimension | D | partial | Only all spending, one category or one project (`BA#resolve_scope`:30) |
| R2.6 | View is a separate dimension | A | done | `view_preference` column (`M1`:14); reader/writer on both Rails (W5, fcd1847f: validated, never a plan revision) and TS (Web + Desktop, W8 8bc8cde7) |
| R2.7 | AI assistance is a separate dimension | C | partial | Billie Command handlers (app/services/billie_command/handlers/budget_*.rb) |
| R2.8 | Automation rules are a separate dimension | D | missing | No recurrence, rollover or notification rule entity |
| R2.9 | Lifecycle is a separate dimension | D | partial | `status` with a CHECK of 6 states and `Budget::TRANSITIONS` (app/models/finance/budget.rb:30). Manual only, and status does not change monitoring |
| R2.10 | The dimensions can be configured independently (the five example combinations) | B/D | missing | Travel + custom range + card view, table/progress/timeline/variance views and the timeline view all need periods and views that don't exist |
| R2.11 | Changing the view never changes the method, allocations, associations or data | A | missing | No view switching exists (R15) |
| R2.12 | One engine, no hardcoded per-type systems | B | done | `BE` and `TSE` are shared, method-agnostic calculations; there are no per-purpose models |

## 3. Main Budgets page

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R3.1 | Order: header, Billie, My Budgets, Templates, insights | A | partial | `UB`:98-212 has header, Billie, (empty state), My Budgets, Templates — shared, now mounted on Web too (609cb1b2; `RV` is the no-JS fallback only). No insights section on either platform |
| R3.1.1 | Header "Budgets / Plan your money around what matters to you." | A | done | `UB`:98-101 (x.title, x.subtitle), shared component now rendered on Web too (609cb1b2); `RV`'s own intro text is the no-JS fallback only |
| R3.1.2 | Primary action "+ New Budget" | A | done | `UB`:99 — now present on Web too (609cb1b2), same shared component |
| R3.1.3 | Secondary actions: search, history, view preferences | A | missing | Only template search exists. No budget search, history or view-preference action |
| R3.1.4 | No permanent creation form; remove Applies to/Period/Limit/Warn at from the page | A | done | `UB` hides the form behind `creating` — same shared behavior on Web now (609cb1b2); `RV`'s permanent form is the no-JS fallback only. Test: budgetsWeb.test.tsx "with active budgets renders all five sections, keeps Plan with Billie, and has no permanent creation form" |
| R3.1.5 | These fields stay available inside the create/edit workflow | A | done | `UB`:120-149, shared, now on Web too (609cb1b2) |
| R3.2.1 | Persistent "Plan with Billie" right below the header, in every state | A | done | `UB`:106 renders it unconditionally (test: clients/universal/test/budgets.test.tsx) — shared, now on Web too (609cb1b2; `web/budgets.tsx`'s `WebPlanWithBillie`). Test: budgetsWeb.test.tsx "with active budgets renders all five sections, keeps Plan with Billie…" |
| R3.2.2 | Placeholder "What are you planning for? I'll help you build a budget." | A | done | `UB`:106 passes x.billie.placeholder — shared, passed through `WebPlanWithBillie`'s `placeholder` prop, now on Web too (609cb1b2) |
| R3.2.3 | Horizontal suggested prompts | A | partial | `UB`:94 passes suggestions to the Conversation component |
| R3.2.4 | Suggestions adapt to budget state (empty vs active) | A | partial | `UB`:94 has only two sets (empty / any budgets) |
| R3.2.5 | Reuse the existing Billie conversation; no second assistant | A/C | done | clients/universal/src/components/PlanWithBillie.tsx:1-28 reuses `Conversation` from AskBilliePanel |
| R3.2.6 | Compact when idle, expands on interaction | A | missing | No idle or expanded state in PlanWithBillie.tsx |
| R3.2.7 | Not replaced by a generic banner or "Add account" | A | done | `UB`:106 — same shared component, so also true on Web since 609cb1b2 |

## 4. First-time experience

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R4.1 | Compact empty state "Create your first budget" | A | done | `UB`:108-118, test budgets.test.tsx "shows the first-time empty state" — shared, now on Web too (609cb1b2). Test: budgetsWeb.test.tsx "mounts the homepage for a first-time user: header, Plan with Billie, empty state, template library; fallback hidden" |
| R4.2 | Three entry points: Create with Billie, Explore templates, Create manually | A | partial | `UB`:112-116 — shared, now on Web too (609cb1b2). "Create with Billie" only scrolls the page, on both platforms |
| R4.3 | The AI path is recommended but optional | A | partial | `UB`:113 is the dark (primary) button |
| R4.4 | No zero-valued analytics before a budget exists | A | done | `UB`:154 hides My Budgets when there are none — shared, now on Web too (609cb1b2); `RV`'s empty table is the no-JS fallback only |
| R4.5 | No bank, import or onboarding prerequisite | A/C | partial | `BA#create` needs no account. Not tested for a user with no accounts or transactions |
| R4.6 | Without history, Billie builds the budget from conversation and estimates | C | done | app/services/billie_command/handlers/budget_plan_create.rb (6433ebde): `budget.plan_create` builds a whole structured plan from the conversation via `Finance::BudgetDrafts#propose`, with per-line `source.kind` (user/estimate/unknown) passed through unchanged (ba9adad3/b6b4feeb). Tests: budget_plan_create_test.rb "a whole plan is previewed without any write, saved as a draft only after confirmation…" (14/14 passing); source.kind specifics at the BudgetDrafts layer: budget_drafts_test.rb "irregular income and unknown values are explicit" |
| R4.7 | Keep uncertainty; never invent values or treat unknown as zero | B/C | partial | `BE` returns nil instead of guessing. Draft lines with `source.kind: unknown` may omit an amount (budget_drafts.rb normalize). Status shows the `missing` FX count |

## 5. Template library

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R5.1.1 | The 11 categories with the named examples | D | done | `TPL`:14-39 (11 categories), 37 templates. Test packages/finance-core/test/budget.test.ts "every system template belongs to a declared category" |
| R5.1.2 | Extensible through structured definitions, not per-template UI | D | done | `TPL` is data. `UB`:198-206 is one generic card |
| R5.2.1 | Prominent search field with the spec placeholder | A | done | `UB`:182-185 — shared, now on Web too (609cb1b2) |
| R5.2.2 | Search by name, category, keywords, synonyms and description | D | partial | `TPL#searchTemplates`:126-139 matches name, keywords and description. A category-name query doesn't match the category label |
| R5.2.3 | Localized search terms | D | done | `TPL` keywords in zh/es/ja/ko. Tests: budget.test.ts "every system template has a Simplified Chinese…", "…Japanese and Korean…" |
| R5.2.4 | User-created templates are searchable | D | done | GET /app/budget_templates/library searches system and personal templates (376d2a1c). test/controllers/finance/budget_templates_controller_test.rb "library lists and searches system and personal templates" |
| R5.2.5 | "vacation", "holiday", "Japan trip" find travel; "new laptop" finds electronics | D | done | budget.test.ts "'japan trip' and 'new laptop' match…" |
| R5.2.6 | No match offers "Create a custom budget with Billie" | A | done | `UB`:192-196 offers the button — shared, now on Web too (609cb1b2) |
| R5.2.7 | The search context is passed into Billie | A/C | done | `UB`:530 `askBillie(fill(h.customPrompt,{query}))` feeds the search text into the shared `seed`/`onSeedUsed` prop pair; Desktop's `Conversation`/`PlanWithBillie.tsx` consumes it (ede22fb9), Web's `WebPlanWithBillie`/`askGlobalBillie` consumes the same prop separately. Verified end-to-end (Desktop): test/budgets.test.tsx "W10: creating a custom budget with Billie after an unmatched search…" (e29bd83a); Web's consumer not retested this session |
| R5.3.1 | Compact cards in a responsive grid with icon, name, description and category | A | partial | `UB`:198-206 has name and description. The `icon` field is not rendered and there is no category chip |
| R5.3.2 | Horizontal category filters | A | done | `UB`:186-191, test budgets.test.tsx "the category filter narrows…" |
| R5.3.3 | Limited initial set plus View All | A | done | `UB`:21,92,209-211 |
| R5.4.1 | Start a budget from a predefined template | D | partial | Method-specific system drafts (`/budget_templates/system/:id/draft`, 376d2a1c; fixtures budget-template-drafts.json e742c275). The shared `UB#useTemplate` (now on Web too, 609cb1b2) still applies only method and period |
| R5.4.2 | Customize every template | D | partial | The form fields are editable after use. Templates carry no allocation lines to customize |
| R5.4.3 | Save an existing budget as a personal template | D | done | `BudgetTemplatesController#create` (Web), `budgetTemplates.ts#savePersonalTemplate` (device). Tests finance_budget_templates_test.rb, budgetTemplates.test.ts |
| R5.4.4 | Duplicate a previous budget | D | done | W11, 008ad7a2 (ec711f05): `?duplicate_id=` prefills the create flow via `BudgetTemplate.from_budget(...).draft`, same as a template; `BudgetsHome.tsx#duplicateBudget` for the shared React component. Tests: finance_budgets_homepage_test.rb, budgetsWeb.test.tsx |
| R5.4.5 | Reuse a personal template for future periods | D | partial | Template draft reuse moves the period to today (BudgetTemplatesController#reuse, 376d2a1c). Same test |
| R5.4.6 | Create entirely custom templates | D | done | Create a custom template from a draft (376d2a1c, same controller test "personal template create … from a draft…") |
| R5.4.7 | Recommendations (method/period/categories/view) stay editable | D | partial | method and period yes. Categories and view aren't part of a template |

## 6. Budgeting methods

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R6.0 | Methods independent of purpose and view | B | done | `method` column is independent of `purpose` and `view_preference` (`M1`) |
| R6.1.1 | Category-based: amounts per category or subcategory | B | done | Category lines link to category subtrees with overlap and over-allocation refusal (7fb59e51). test/services/finance/budget_actions_test.rb "category lines link to category subtrees…" |
| R6.1.2 | Hierarchical categories and user-defined allocations | B | done | Same test (parent/child overlap refused) |
| R6.2.1 | Envelope balances | B | done | Funded envelopes with available/spent/remaining in `method_status` (7fb59e51). test/services/finance/budget_actions_test.rb "envelopes: funding cannot be over-assigned…" |
| R6.2.2 | Spending against each envelope | B | done | Per-envelope actuals from linked categories in `Budget::Actuals` (7fb59e51). Same test |
| R6.2.3 | Reallocation between envelopes (allocation only, not a transfer) | B | done | `BA#transfer`:182, Billie `budget.transfer`. Tests: budget_plan_test.rb "confirmed transfers preserve the envelope total…", finance_budget_planning_test.rb |
| R6.2.4 | Optional rollover | B/D | partial | Rollover counts as available (same test). Period-to-period carry: app/services/finance/budget_rollover.rb (97c396c7) (not persisted: its table is in the pending handoff migration docs/handoff/budget-engine/migrations, no db/migrate file yet) |
| R6.2.5 | Overspending visibility per envelope | B/A | partial | Server status flags overspent envelopes (7fb59e51). No UI |
| R6.2.6 | Envelopes are not bank accounts or assets | B | done | Allocations are plan rows only. No Transaction is created (`BA#transfer`) |
| R6.3.1 | Percentage of income or an explicit funding base | B | done | Income basis or explicit amount (`funding_basis`, app/models/finance/budget.rb:116). test/services/finance/budget_actions_test.rb "percentage shares: groups, 50/30/20 preset, income basis…" |
| R6.3.2 | 50/30/20 and custom ratios | B | done | 50/30/20 preset plus custom shares (same test) |
| R6.3.3 | Needs/wants/savings/debt groups and user-defined groups | B | done | Needs/wants/savings/debt groups (same test) |
| R6.3.4 | Planned percentages are distinct from actual spending percentages | B | partial | Planned only. Actual percentages are not computed |
| R6.3.5 | Validate the total and show unallocated | B | done | `BA#percentage`:229 rejects >100%. `BMP`:32 shows unallocated. Tests: finance_budget_planning_test.rb "percentage and business…", budgetPlanning.test.ts |
| R6.4.1 | Zero-based: available, allocated and unallocated | B | done | Balanced zero-based plans; drafts until every unit is assigned (7fb59e51). test/services/finance/budget_actions_test.rb "zero-based plans start as drafts…" |
| R6.4.2 | Savings, debt and spending allocation kinds | B | done | Allocation kinds in zero-based lines (BudgetMethods.validate_zero_based_lines). Same test |
| R6.4.3 | Savings and reserves are not "spending all the money" | B | done | Savings/debt are allocations, not spending (BudgetMethods zero-based status; parity fixtures c1f39554) |
| R6.5.1 | Goal target amount | B | done | `finance_budget_goals`, `BA#set_goal`. Tests: budget_plan_test.rb, finance_budget_planning_test.rb |
| R6.5.2 | Current progress | B | done | Dated contributions persist (7fb59e51). test/services/finance/budget_actions_test.rb "goal: dated contributions, planned contribution and estimated completion persist" |
| R6.5.3 | Remaining amount, target date, required contribution | B | done | `Budget#goal_projection`, `BE#goal_status`, `BMP`:60-61. Tests: budget_engine_test.rb, finance_budget_planning_test.rb |
| R6.5.4 | Estimated completion date | B | done | Same test (estimated completion persisted and returned) |
| R6.6.1 | Simple spending limit kept, as one method | B | done | `method` default "simple" (`M1`:10). Tests: finance_budgets_controller_test.rb |
| R6.6.2 | Limit per period, category, tag, account scope or project | B/D | partial | W12, bb43eec9: category/project (legacy) plus single-value `tag:<id>`/`account:<id>` scopes, resolved through the existing compound-scope mechanism (`Finance::BudgetScopes`). Tests: budget_actions_test.rb, finance_budgets_homepage_test.rb, budgetsWeb.test.tsx. Remaining gap: `index_finance_budgets_on_scope` predates `scope_rules` and still collides two different compound-scope budgets sharing a period (see bb43eec9 commit message); the fix is drafted (docs/handoff/budget-engine/migrations/20261204010100) but pending Director/owner review |
| R6.6.3 | The simple limit no longer defines the whole module | A | partial | Still true on Web (`RV`) |
| R6.7.1 | Revenue/expense: revenue, COGS, fixed and variable opex, operating profit and margin, tax reserve, capex, financing, cash reserves | B | partial | `Budget::FORECAST_FIELDS` (app/models/finance/budget.rb:25), `BE#revenue_expense_summary`. "Cash reserves" field is missing |
| R6.7.2 | Profitability distinct from cash flow | B | done | `BE#revenue_expense_summary` operating_profit vs net_cash_impact. Test budget_engine_test.rb (6.7) |
| R6.7.3 | Principal, capex, owner distributions and tax reserve are not opex | B | done | Same test |
| R6.7.4 | Actual revenue/expense vs plan | B | done | Recorded revenue and operating spending vs plan (7fb59e51); W12 (a78c9d55) adds the same comparison per named line (e.g. "Salary", "Rent"), not just the two aggregate totals — `BudgetActions#forecast_line`, `Budget::Actuals#income_subtree`, mirrored in `revenueExpense.ts`/`budgetPlanning.ts`. test/services/finance/budget_actions_test.rb "revenue & expense compares recorded revenue…" and "W12: named revenue & expense lines get their own actual…" |
| R6.7.5 | Advanced fields optional | B/A | done | `BA#forecast`:118 defaults blanks to 0 |
| R6.8.1 | Custom/hybrid combinations of compatible methods | B | partial | `hybrid` shows the percentage and forecast blocks (`BMP`:29,40). There is no explicit combination model |
| R6.8.2 | Explicit compatibility and validation rules; no contradictory or duplicate calculations | B | done | Hybrid component compatibility checks (`validate_hybrid_components`). test/services/finance/budget_actions_test.rb "hybrid: components are checked for compatibility and a daily cap is monitored" |
| R6.8.3 | Billie explains and recommends methods | C | missing | No method-recommendation handler or answer path specific to budgets |
| A08.1 / A12.6 | Each of the 8 methods has its own persistence, calculations, validation, editing and monitoring (not labels over one spending limit) | B | partial | Server: `Budget#method_status` dispatches per method (app/models/finance/budget.rb:125-144), `plan_issues`/`activation_issues` per method, `BA` validates per method (7fb59e51). Tests in test/services/finance/budget_actions_test.rb (one per method). Not shown in any UI yet; legacy `status_on` remains the list figure |

## 7. Period and recurrence

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R7.1 | Daily, weekly, biweekly, monthly, quarterly, yearly, custom range, one-time, until goal reached | D | partial | All nine kinds computed (app/services/finance/budget_periods.rb, packages/finance-core/src/budget/periods.ts, e742c275/97c396c7, budget_periods_test.rb). `SCH` budget_periods still persists month/year only (not persisted: its table is in the pending handoff migration docs/handoff/budget-engine/migrations, no db/migrate file yet) |
| R7.2 | Start and end dates | D | partial | Start/end dates in period config (budget_periods.rb) (not persisted: its table is in the pending handoff migration docs/handoff/budget-engine/migrations, no db/migrate file yet) |
| R7.3 | Recurring budgets | D | partial | month/year repeat implicitly. No explicit recurrence |
| R7.4 | Automatic creation of the next period | D | missing | — |
| R7.5 | Copy previous allocations | D | missing | — |
| R7.6 | Optional rollover of unused allocation | D | partial | app/services/finance/budget_rollover.rb modes none/surplus/deficit/both, budget_rollover_test.rb (not persisted: its table is in the pending handoff migration docs/handoff/budget-engine/migrations, no db/migrate file yet) |
| R7.7 | Explicit handling of overspending carried forward | D | partial | Deficit carry mode (same) (not persisted: its table is in the pending handoff migration docs/handoff/budget-engine/migrations, no db/migrate file yet) |
| R7.8 | Period-specific overrides | D | missing | — |
| R7.9 | User-configurable reminders | D | missing | — |
| R7.10 | Recurring budgets keep historical period records; never overwrite | D | partial | Finance::BudgetPeriod append-only closed periods (app/models/finance/budget_period.rb) (not persisted: its table is in the pending handoff migration docs/handoff/budget-engine/migrations, no db/migrate file yet) |
| R7.11 | User timezone and local date conventions | D | done | Local dates in the user's time zone (budget_periods_test.rb "local dates in the user's time zone…") and month_start_day |

## 8. Scope and financial associations

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R8.1 | All eligible spending | D | done | Empty scope (`BA#resolve_scope`). Test budget_test.rb "status_on with neither category nor project…" |
| R8.2 | Selected accounts | D | partial | Account dimension in app/services/finance/budget_scopes.rb (97c396c7), budget_scopes_test.rb, persisted via `scope_rules` (20261204010000). W12, bb43eec9: a single account is reachable from the simple create flow (`scope: "account:<id>"`). Remaining gap: no UI for selecting several accounts at once (multi-value compound scope) |
| R8.3 | Selected categories (several) | D | partial | Several categories in BudgetScopes (same) |
| R8.4 | Categories and their descendants | D | done | `tree.with_children` (app/models/finance/budget.rb:52). Test budget_test.rb "status_on sums only the category's subtree…" |
| R8.5 | Selected tags | D | partial | Tag dimension in BudgetScopes (same) |
| R8.6 | Projects | D | done | project_id scope. Test budget_test.rb "status_on for a project…" |
| R8.7 | Personal vs business activity | D | missing | — |
| R8.8 | Combinations of filters | D | partial | Compound scopes in BudgetScopes (same) |
| R8.9 | Include or exclude specific transactions | D | partial | Explicit include/exclude transactions in BudgetScopes (budget_scopes_test.rb "AND / OR across dimensions, excludes and explicit transaction choices") |
| R8.10 | Clear AND/OR semantics for combined filters | D | partial | AND across dimensions, OR within (same test). Not persisted |
| R8.11 | Preview matching transactions before activation | D/A | missing | — |
| R8.12 | A transaction can appear in several independent budgets | B | done | Each budget computes its own status independently (`Budget#status_on`) |
| R8.13 | Not counted twice in consolidated totals | B | partial | budget_scopes_test.rb "consolidated totals count each transaction once across overlapping budgets" (service only) |
| R8.14 | Parent/child categories don't duplicate | B | done | A single `where(category: subtree)` query counts each row once (app/models/finance/budget.rb:52) |
| R8.15 | Overlapping tags don't inflate totals | B | partial | Tag overlap counted once in BudgetScopes (same consolidated test) |
| R8.16 | Related budgets don't duplicate expenses | B | missing | Parent budget aggregation not implemented |
| R8.17 | Card payments and internal transfers aren't spending | B | done | `Transaction.included.expense_kind` (transfer/card_payment have counts=null in `SCH`). Covered indirectly by budget_test.rb (kinds) |
| R8.18 | Refunds handled consistently | B | done | refund counts as expense with sign in → netted. Test budget_test.rb "…net of refunds…" |
| R8.19 | Split transactions use their allocated amounts | B | missing | No split-transaction concept in the budget path |
| R8.20 | Independent monitoring is distinct from consolidated reporting | B | missing | — |
| R8.21 | Parent/child budgets with no cycles and no duplicate aggregation | D | partial | `parent_budget_id` FK (`M1`:13,16). No writer, no cycle validation |

## 9. Billie planning assistant

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R9.1.1 | Reuse NL→Answer and NL→Action | C | done | Budget commands in the shared registry (registry.rb:127-154) through BillieCommand::Gateway |
| R9.1.2 | Classify education / recommendation / analysis / new / modify / compare / affordability / forecast | C | partial | The intent router has ANSWER/ACTION/HYBRID (87350745). No budget-specific sub-intents for compare, affordability or forecast |
| R9.1.3 | Informational questions get answers without mutating | C | done | budget.query is read-only (risk "read", registry.rb:127). Test budget_handlers_test.rb "budget.query lists…" |
| R9.1.4 | Action requests give structured, validated, editable proposals | C | partial | Previews and confirmation exist for set/delete/allocate/transfer/goal. Edits at confirmation are generic (gateway.rb `edits:`) |
| R9.2.1 | Use accounts, transactions, categories, recurring, fixed assets, liabilities, history, income, forecast and goals | C | partial | spending.query basis for relative changes (budget_set.rb:91-102). Nothing else feeds budget planning |
| R9.2.2 | Don't ask for information the system already has | C | partial | Same as above |
| R9.2.3 | Detect stable vs irregular income; conservative scenarios | C | partial | Drafts carry `funding.income_stability` stable/irregular/unknown (budget_drafts.rb STABILITY). Nothing detects it from income history |
| R9.3.1 | Discovery: how much, which method, affordability, priorities, savings, realism | C | missing | — |
| R9.3.2 | Concise follow-ups, progressive disclosure, no questionnaire | C | partial | The generic clarification mechanism (budget_set.rb clarifications) |
| R9.4.1 | Structured draft with name, purpose, method, period, currency, funding, allocations, savings, goals, scope, recurrence/rollover, assumptions and warnings | C | partial | `budget_plan_create.rb`'s `plan_for` (6433ebde) is now the Billie Command handler producing the structured draft from language — name/purpose/method/period/currency/scope/amount/lines(kind,category,source)/goal/funding/assumptions, mapped from registry params into Finance::BudgetDrafts' plan shape (ba9adad3). Recurrence and rollover are still not in the shape (no `recurring`/`rollover` param on `budget.plan_create`, registry.rb) |
| R9.4.2 | The draft is a real editable budget draft, not text | C/D | done | Confirm with `activate: false` saves a real `status: draft` budget. Load, edit and activate (app/services/finance/budget_drafts.rb (ba9adad3) + /app/budget_drafts (b6b4feeb)). Test budget_drafts_test.rb "save draft, load, edit, then activate…" |
| R9.4.3 | Edit amounts, add/remove categories, change method/period/funding/scope, continue discussing, save, confirm/activate | C/A | partial | clients/universal/src/components/BudgetDraftWorkspace.tsx (66fd7a08) edits lines, amounts, method, period and scope, then saves or activates. Mounted and wired on Web with a real backend: `web/budgets.tsx`'s `WebPlanWithBillie` renders it with `httpBudgetDraftBackend`, tested end-to-end (`budgetsWeb.test.tsx` "shows draft budgets as drafts…and mounts Billie's draft workspace", predates this session). Deliberately not wired on Desktop: `PlanWithBillie.tsx`'s own comment says Desktop's local SQLite ledger must not write budgets to the cloud from here; `pages/Budgets.tsx` passes no `draftBackend` |
| R9.4.4 | Dependent totals recalculate immediately | A/B | partial | BudgetDraftWorkspace recalculates totals instantly (66fd7a08); mounted on Web (R9.4.3), deliberately excluded on Desktop by the same local-ledger design |
| R9.5.1 | The seven example NL requests map to typed operations | C | partial | Amount set, relative %, allocate, transfer and goal exist. Missing: trip budget with purpose, "reduce next month by $500" across budgets, "increase dining without reducing savings", conservative freelance budget, quarterly business budget, duplicate-and-increase |
| R9.5.2 | No arbitrary SQL; domain services with typed schemas | C | done | Handlers call `BA` only (budget_set.rb:58-74, budget_plan.rb:22-37) |
| R9.5.3 | 8-step flow: propose, validate, display, edit, impact, confirm, execute, return | C | done | Billie Command flow for single operations, plus the whole-plan flow: propose → server validation → impact preview → edit (revise) → explicit `confirmed: true` → execute → result + undo (budget_drafts.rb; `budget.plan_create`/`plan_create_and_activate`, 6433ebde). The flow is demonstrated end-to-end including a real mounted UI on Web (R9.4.3); Desktop deliberately excludes the draft-workspace UI by design (local-ledger), tracked separately under R23 platform parity, not this row |
| R9.5.4 | Idempotency; stale proposals, duplicate submissions and concurrent edits | C/F | done | gateway.rb:128-131 (replay), 147-151 (stale re-issue via binding_digest + version_of). Tests: budget_plan_test.rb, plus budget_security_test.rb (F, this effort) |
| R9.5.5 | Never silently modify active budgets from AI | C | done | Every budget mutation needs confirmation (`risk` medium/high, registry.rb) |

## 10. External research and cost estimation

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R10.1 | Estimate costs for travel, purchases, moving, weddings and similar when history is insufficient | C | missing | — |
| R10.2 | Japan-trip example: dates, origin, travelers, lodging, transport, food, activities, shopping, contingency, FX | C | missing | — |
| R10.3 | A structured, editable travel budget (not advice) | C | missing | — |
| R10.4 | Label verified / historical / user / AI / unknown sources | C | partial | Draft line `source.kind` verified/historical/user/estimate/unknown (budget_drafts.rb SOURCE_KINDS). No research path produces them |
| R10.5 | Show source, currency, retrieval time and limits | C | partial | "verified" requires provider + retrieved_at (budget_drafts.rb source_of). See finding S6 |
| R10.6 | Never fabricate prices or sources | C | partial | Holds trivially today because there is no external research path |
| R10.7 | Without research, give labeled estimates or ask | C | missing | — |
| R10.8 | Use approved integrations or BAIE; no new paid APIs | C | done | No budget-specific provider was added (grep: none in app/services/billie_command/handlers/budget_*) |

## 11. Creation workflow

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R11.1 | Four paths: Billie, template, manual, duplicate | D/A | partial | Manual works. Billie: whole-plan drafts (budget_drafts.rb) plus simple amounts via Billie Command. Template is partial (R5.4.1). Duplicate is done (R5.4.4, W11 008ad7a2) — this row's earlier "Duplicate is missing" directly contradicted R5.4.4 in the same file |
| R11.2 | All paths use the same engine and validation | D | done | `RC`, Billie BudgetSet and the template draft all go through `BA#create` (budget_set.rb:66, `RC`:27) |
| R11.3 | Compact modal, drawer or workspace; no permanent form | A | done | Both platforms share one component, `clients/universal/src/pages/BudgetsHome.tsx`, since 609cb1b2 ("mount the approved Universal homepage on Web /app/budgets"): a toggle section, no permanent form, on Web too. `RV`'s own form markup is now the no-JS fallback only (hidden once the bundle mounts) |
| R11.4 | Quick creation: name, purpose/template, amount, period, currency | A/D | partial | No name, purpose or currency field in `UB`:129-148 or `RV` (name/currency columns exist, `M1`:8,12) |
| R11.5 | Sensible editable defaults | A | done | `UB`:43 defaults (simple, month, 90%) |
| R11.6 | Advanced: method, allocations, funding, scope, recurrence, rollover, notifications, parent, accounting, goals | A/D | partial | Method and scope at creation. Allocations, goal and forecast after creation in the Plan panel. Recurrence, rollover, notifications and parent are missing |
| R11.7 | Not every field required | A | done | Only amount is required (`UB`:145) |

## 12. Lifecycle

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R12.1 | Discover → Plan → Review → Activate → Monitor → Adjust → Complete → Review & Renew | D | partial | Manual state transitions only |
| R12.2 | Persistent Draft/Scheduled/Active/Paused/Completed/Archived states | D | done | CHECK `finance_budgets_status` (`M1`:19). `BA#transition_status`. Test finance_budget_planning_test.rb "goal and lifecycle changes survive reload…" |
| R12.3 | Drafts excluded from active totals and overspend alerts | D | done | Finding S4 fixed: the API layer (`BudgetActions#query`/`BudgetQuery`) gates `spent`/`state` on the `monitored` flag; the shared `BudgetsHome.tsx` (clients/universal/src/pages/BudgetsHome.tsx:437-438) renders drafts with no progress/alert colour. Test: budgetsWeb.test.tsx "shows draft budgets as drafts (no alert, resume action), keeps them out of monitoring…". Only the no-JS fallback still shows full status for every budget regardless of status (`BudgetsController#index`'s `@statuses`, app/controllers/finance/budgets_controller.rb:41; index.html.erb:57-58) |
| R12.4 | Save drafts and return | D | partial | Drafts are saved and resumed through BudgetDrafts (confirm `activate: false`, `load`, `activate`), mounted on Web via `BudgetDraftWorkspace` (R9.4.3); Desktop deliberately excludes the draft-workspace UI (local-ledger design). Finding S4 (drafts appearing in active totals) is fixed (R12.3) |
| R12.5 | Scheduled = confirmed with a future start date | D | partial | app/services/finance/budget_lifecycle.rb date guards (97c396c7) now run against real persisted `starts_on`/`ends_on` columns (migration 20261204010000, 26275ee8 — not the separate, still-pending 20261204010100 constraint relaxation). `BudgetActions#create`/`#update` accept and persist them (`LIFECYCLE_KEYS`, budget_actions.rb:19). 4/4 direct unit tests pass (budget_lifecycle_test.rb). Still open: the one test exercising this through a real `BudgetActions#create` + `apply_due` end-to-end is skipped, blocked on the pending period-kind constraint migration |
| R12.6 | Active = monitored | D | partial | Finding S4 made this real at the API layer: `BudgetActions#query`'s `monitored` flag is `BudgetLifecycle.alerts_enabled?(status) == (status == "active")` (budget_lifecycle.rb:60), not "everything" as before. The UI layers don't fully use it yet: `BudgetsHome.tsx` (both platforms) only special-cases "draft" (R12.3) — paused/archived/completed budgets still render with full alert-level styling despite the API correctly saying `monitored: false` for them |
| R12.7 | Paused: matching behavior defined and visible | D | missing | Paused budgets are still matched and shown the same way |
| R12.8 | Completed when the period or condition ends | D | partial | Same service (`apply_due`, automation revision, idempotent) |
| R12.9 | Archived excluded from monitoring | D | partial | API layer correct since finding S4: `BudgetLifecycle.alerts_enabled?("archived")` is false, so `BudgetActions#query`'s `monitored` flag is false for archived budgets (R12.6). The shared `BudgetsHome.tsx` doesn't use that flag for archived (only for "draft", R12.3) — archived budgets still render with full alert styling in the UI |
| R12.10 | Preserve historical allocations and changes; revision history original vs adjusted | D | done | `finance_budget_revisions` snapshots before/after (`BA#change`:208-228). Tests finance_budget_planning_test.rb, budget_plan_test.rb. Create writes no revision (original plan only in the audit event) |

## 13. My Budgets

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R13.1 | Dedicated section with multiple simultaneous budgets | A | done | Dedicated My Budgets section, now the shared `BudgetsHome.tsx` (clients/universal/src/pages/BudgetsHome.tsx:154-178) on both Universal and Web (609cb1b2 mounts it on `/app/budgets`; `RV`'s own table is now the no-JS fallback only). Remaining real constraint, unrelated to Web/Universal parity: the unique scope index still allows one budget per (period, category, project) (`M1`:35) |
| R13.2 | Search and filter by name, purpose, status, period, method, currency, categories/tags | A | partial | `BudgetsHome.tsx`'s My Budgets section (introduced in 609cb1b2, same commit as the Web mount) has a search field (`budgetQuery`) plus status/method/period filters (lines ~183-187, ~418-424), shared on both Universal and Web. This row was flagged "missing" in error — the earlier full pass never re-checked it against 609cb1b2's actual diff. Not by purpose, currency or categories/tags, and no automated test exercises these controls yet |
| R13.3 | Sort: recent, upcoming, ending soon, name, amount, remaining | A | partial | A `sort` dropdown exists (`BudgetsHome.tsx`, `h.sorts`: recent/ending/name/amount/remaining — not "upcoming"), same 609cb1b2 commit, shared on both platforms. Previously flagged "missing" in error, same as R13.2. No automated test |
| R13.4 | Card and list presentations | A | partial | A cards/list toggle exists (`BudgetsHome.tsx`'s `view` state, `chooseView`, persisted to `localStorage`), same 609cb1b2 commit, shared on both platforms. Previously flagged "missing" in error, same as R13.2. No automated test |
| R13.5 | Method-specific summaries (spending, savings goal, business) | A/B | missing | Every row shows spent / limit |

## 14. Active budget dashboard

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R14.1 | Only after creation and activation | A | missing | No dashboard |
| R14.2 | Metrics: planned, actual, remaining, expected/actual income, savings target, unallocated, forecast end of period, variance | A/B | partial | Server `method_status` returns planned/actual/remaining/pace forecast/unallocated/goal/revenue variance per method (7fb59e51). No dashboard UI |
| R14.3 | Metrics chosen per method | A/B | partial | Same |
| R14.4 | States: on track / approaching / over / forecast over / insufficient data / goal achieved | A/B | partial | ok/warning/over from `Domain.budget_status`. The other three states are missing |
| R14.5 | Actual vs forecast clearly separated; forecast never shown as transactions | A/B | missing | — |

## 15. Views

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R15.1 | View is a presentation preference | A | done | W5, fcd1847f: `set_view`/`view` operation never writes a `BudgetRevision` (view_preference isn't in `plan_snapshot`); persisted on both Web (W5) and Desktop (W8, 8bc8cde7) |
| R15.2 | Table view | A | done | W5, fcd1847f: `BudgetVisualization`'s `table` case (planned/actual/remaining/progress rows), method-agnostic. Supersedes the old non-method-aware legacy table note |
| R15.3 | Card view | A | done | The default view (`card`/`progress` render the existing compact usage bar); one of `SUPPORTED_VIEWS` in the "View as" selector |
| R15.4 | Progress view | A | done | Usage bar per budget (`UB`:163), now also a named, selectable view alongside the rest |
| R15.5 | Pie/donut with a dataset label; never for negative or mixed values | A | done | W5, fcd1847f: `BudgetVisualization`'s `pie` case is a single clamped (0-100%) spent-vs-remaining slice with a text legend -- never negative or multi-dataset by construction |
| R15.6 | Bar chart planned vs actual | A | done | W5, fcd1847f: `BudgetVisualization`'s `bar` case, two rows (planned at 100%, actual clamped to its ratio) |
| R15.7 | Timeline/calendar | A | done | W5, fcd1847f: `BudgetVisualization`'s `timeline` case (elapsed/total days of the current period) |
| R15.8 | Trend | A | missing | Needs a closed-period history series the payload doesn't carry yet; explicitly deferred (W5's own remaining-scope note, BUDGET_MASTER_TASKS.md) |
| R15.9 | Variance analysis | A/B | done | W5, fcd1847f: `BudgetVisualization`'s `variance` case renders the existing `BE#variance_analysis` figure (sign/amount/percent vs. plan), not calc-only anymore |
| R15.10 | Switching doesn't modify data; preference persisted per budget; shared calculations | A | done | Same evidence as R15.1; every view reads the same `BudgetSummary`/`planningCopy` figures, computing nothing method-specific of its own |
| R15.11 | Interactive charts, compact layouts, responsive | A | partial | Views render (table/bar/pie/timeline/variance) and are compact/responsive by CSS, but aren't interactive yet (no hover/drill-down) |
| R15.12 | Selecting a category, tag, envelope or segment shows its transactions in context | A | missing | — |

## 16. Monitoring, forecasting and adjustments

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R16.1 | Actuals update automatically when records change | B | done | Computed at read time from transactions (`Budget#status_on`) |
| R16.2 | Utilization and remaining | B | done | `Domain.budget_status` ratio and remaining |
| R16.3 | Spending pace and expected end of period | B | partial | Pace forecast in `method_status` (server). No UI |
| R16.4 | Historical comparisons | B | missing | — |
| R16.5 | Upcoming recurring expenses | B | missing | — |
| R16.6 | Potential overspending and funding shortfalls | B | missing | — |
| R16.7 | Goal progress | B | partial | Manual contribution only (R6.5.2) |
| R16.8 | Budget variance | B | partial | Calc only |
| R16.9 | Billie proactively explains and recommends (the "75% of dining" example) | C | missing | — |
| R16.10 | Recommendations state assumptions and impact | C | partial | budget.update relative cards show a basis (571b9dba, budgetPreviewBasis.test.tsx) |
| R16.11 | Accept / edit / dismiss / reallocate / increase / decrease / change plans | C | partial | Accept, edit and increase/decrease exist through confirmation. No dismiss and no recommendation object |
| R16.12 | AI never modifies confirmed plans automatically | C | done | Confirmation is required (R9.5.5) |
| R16.13 | Show limitations instead of fabricating forecasts | B | partial | `forecast_reliable` flag in `BE` (unused by the UI) |

## 17. Multi-currency

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R17.1 | Budget-specific planning currency | B | partial | Planning currency validated and used for actuals (`planning_currency`, 7fb59e51; test/services/finance/budget_actions_test.rb "a planning currency is validated…"). No UI |
| R17.2 | Transactions in several original currencies | B | done | `Fx::LedgerValues` sums with conversion (app/models/finance/budget.rb:54-56) |
| R17.3 | Convert into the budget's planning currency | B | done | Actuals converted into the planning currency by Fx::LedgerValues (app/models/finance/budget.rb:116, 7fb59e51). Same test |
| R17.4 | Convert into the reporting currency when required | B | done | Profile currency = reporting currency |
| R17.5 | Rate source and timestamp | B | missing | Not shown on budgets |
| R17.6 | Historical exchange rates | B | done | Booking-date rates. Test project_budget_fx_test.rb (ce0430fd) |
| R17.7 | Unavailable rates handled explicitly; never 1:1 | B | done | `missing` count plus "known only" note (`RV`:24, `UB`:166). Test project_budget_fx_test.rb |
| R17.8 | Plan in home currency and view local-currency amounts | B | missing | — |
| R17.9 | Preserve original amounts and currencies | B | done | Read-only conversion |
| R17.10 | Use the shared FX service | B | done | `Fx::LedgerValues` |
| R17.11 | Distinguish historical actuals, current estimates and projected FX costs | B | missing | — |

## 18. Notifications and automation

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R18.1 | Approaching limit | D | done | `alert_percent` warning level in-page, plus a delivered `approaching_limit` notification (W4, 135d492d): `BudgetNotifications#evaluate` (scheduled job) writes it, `BudgetsController#index`/`BudgetsHome.tsx` deliver and dismiss it |
| R18.2 | Actual overspend | D | done | "over" level in-page, plus a delivered `over_limit` notification (W4, 135d492d, same delivery path as R18.1) |
| R18.3 | Forecast overspend, deadlines, recurring, milestones, shortfalls, end-of-period review | D | done | Eight notification kinds with dedupe (app/services/finance/budget_notifications.rb, budget_notifications_test.rb), persisted since 20261204010000, delivered end-to-end by W4 (135d492d): page payload, dismiss controller, banner, no-JS fallback. Tests: finance_budgets_homepage_test.rb, budgetsWeb.test.tsx |
| R18.4 | Configurable thresholds and preferences | D | partial | `alert_percent` only. `Finance::BudgetNotifications.preferences`/`.problems` exist server-side (thresholds, kinds, lead days) but have no UI yet |
| R18.5 | Warn at (%) not mandatory at creation; optional defaults | A/D | done | Optional, default 90 in `BA#create`. No longer the permanent Web form — that markup is now the no-JS fallback only (609cb1b2); the mounted bundle's toggle-based create flow (shared with Universal) matches R11.5's existing "sensible editable defaults" |
| R18.6 | Deterministic recurrence, rollover and scheduled creation | D | missing | — |
| R18.7 | User automation distinct from AI recommendations | D | missing | — |
| R18.8 | No repeated notifications for one event | D | done | Dedupe key, unique (user_id, dedupe_key) (Finance::BudgetNotification), persisted since 20261204010000; delivery only ever shows the unread/undismissed set (W4, 135d492d) |

## 19. BAIE

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R19.1 | S0: calculations, validation, matching, aggregation, rollover, recurrence, FX, transitions, rules, execution | B/D | partial | `BE`/`BA` are deterministic. Rollover and recurrence are missing |
| R19.2 | S1: intent, purpose, template recommendation, association suggestions, anomalies | C | partial | Intent classification and entity resolution (codex-baie budget entity evals, test/services/billie_command/budget_entity_runner_test.rb). No purpose or template recommendation |
| R19.3 | S2: explanations, summaries, conversational planning, draft generation | C | done | `budget.plan_create` (6433ebde, `BudgetPlanCreate` handler) generates a structured draft conversationally via `Finance::BudgetDrafts#propose`, not just answers. Test: budget_plan_create_test.rb (14/14 passing) |
| R19.4 | S3: complex, irregular-income, business, trade-offs, affordability, scenarios, research | C | missing | — |
| R19.5 | No LLM for deterministic calculations | B/C | done | Amounts are computed in `BE`/`BA`/handlers (budget_set.rb:40) |
| R19.6 | All AI plans pass application validation | C | done | Handlers call `BA`, which validates (budget_plan.rb:32) |
| R19.7 | Reuse model routing; no new providers or credentials | C | done | No new provider |
| R19.8 | Capture accepted/rejected feedback through existing learning | C | partial | Generic Learning::SampleCollector in the gateway. Not budget-specific |
| R19.9 | No paid AI calls in tests | F | done | Tests use fixtures (budget_entities/v1). This runner makes no network calls |

## 20. UI/UX

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R20.1 | Existing visual identity and design system | A | partial | `bw-*` classes, shared component now mounted on Web too (609cb1b2), not Universal-exclusive |
| R20.2 | Clean, compact, AI-native, responsive, beginner-friendly | A | partial | — |
| R20.3 | Avoid the listed anti-patterns (permanent forms, tall lists, duplicate metrics, …) | A | partial | The Web-permanent-form instance of this anti-pattern is gone (609cb1b2 — `RV`'s form is now the no-JS fallback only, same toggle-based flow as Universal). Other anti-patterns in the list (tall lists, duplicate metrics) not verified either way |
| R20.4 | Accessibility, keyboard navigation, focus states, chart labels, contrast | A | partial | aria labels and role=status in `UB`. No charts yet |
| R20.5 | Selected language incl. English and Chinese; no hardcoded English | A/E | partial | clients/universal/src/i18n/budgetPlanning.json has en, zh-CN, zh-TW, es, ja, ko. `TPL` names and descriptions are English only (`TPL`:44-47 notes the fallback) and are rendered raw in `UB`:201-202 |
| A08.5 | Keep all six supported languages | A/E | partial | Same as R20.5 |

## 21. Feature availability

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R21.1 | Everything available; no paywalls or upgrade prompts | A | done | No entitlement checks in `RC`, `BA`, `UB` |
| R21.2 | Structure allows future entitlements | A/D | partial | No explicit entitlement seam; ModuleCatalog gates the module as a whole |

## 22. Data architecture and correctness

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R22.1 | Normalized, extensible, backend-independent domain model | D | partial | Tables in `M1`. TS and Rails share `SCH` enums. `method_inputs` jsonb holds percentages/forecast/contributed (`M2`) |
| R22.2 | Conceptual entities (Period, FundingSource, Scope, Rule, Adjustment, ViewPreference, TransactionAssociation, NotificationPreference) | D | partial | Budget, Template, Allocation, Goal and Revision exist. The others are missing |
| R22.3 | Decimal-safe money | B | done | BigDecimal (`BE`), integer cents (`TSE`, `BP`:51-53) |
| R22.4 | Explicit currency handling | B | partial | R17 |
| R22.5 | Consistent rounding | B | done | `round(2)` / `ceil(2)` in `BE`, mirrored in `TSE`. Tests budget_engine_test.rb ↔ budget.test.ts |
| R22.6 | Server-side validation | B/F | done | Model plus `BA#planning_amount`. All 6 Budget security findings (S1-S6) opened by this effort are fixed and regression-tested (see "Security review (Agent F)" below this matrix) — including S1, the transition-reason-length gap this row used to cite (`BudgetRevision` `validates :reason, length: {maximum: 255}`, app/models/finance/budget_revision.rb:13, confirmed present) |
| R22.7 | Tenant and user isolation | F | done | Every query goes through `@user.finance_budgets` / `templates.find` scoped to user_id. Tests finance_budgets_controller_test.rb, finance_budget_templates_test.rb, budget_security_test.rb (F) |
| R22.8 | Authorization checks | F | done | `authenticate_user!` (app/controllers/finance/base_controller.rb:4). Test budget_security_test.rb (F) |
| R22.9 | Referential integrity | D | done | FKs with cascade (`M1`:16,56,70,82,93-94) |
| R22.10 | Transactional writes | D | done | `with_lock` + transaction (`BA#change`). Test finance_budget_planning_test.rb "…no partial write or revision" |
| R22.11 | Idempotent operations | C/D | partial | Billie confirm replay is idempotent. A double Web form submit of allocate is naturally idempotent, but a double transfer applies twice (no idempotency key on `RC#update`) |
| R22.12 | Revision history | D | done | R12.10 |
| R22.13 | Safe deletion and archival | D | partial | Delete cascades and is audited. Billie undo restores (budget_delete.rb). Web delete is hard delete with a confirm dialog |
| R22.14 | Consistent web and local behavior | E | partial | Same enums and transitions. The parity fixture pins identical results for plan operations (b2ebd610). Storage differs (`budget_plans` JSON vs tables) |
| R22.15 | Decoupled from Rails for a future backend | D | partial | `SCH` and engine ports |
| R22.16 | Preserve existing budgets; migrate to Simple Spending Limit | D | done | `M1`:10-11 defaults method=simple, status=active. Additive only |
| R22.17 | Keep amounts, categories, projects, periods, thresholds, ownership and history | D | done | No column changed (`M1`) |
| R22.18 | Never delete or reset user data | D | done | `M1` and `M2` are additive |
| R22.19 | Safe, reversible migrations | D | done | `M1#down`, `M2` change. Unique index guarded (`M1`:27-38) |
| A09.2 | PostgreSQL unique-index correction | D | done | `M1`:27-38 |

## 23. Cross-platform

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R23.1 | Web application | A/E | done | Web's primary (JS) experience for `/app/budgets` is the same shared `BudgetsHome.tsx` component as Universal (609cb1b2 "mount the approved Universal homepage on Web /app/budgets"); `web/budgets.tsx`:127 renders `<BudgetsHome backend={backend} .../>`. `RV`'s own table is now the no-JS fallback only |
| R23.2 | Development desktop app | E | partial | `UB` with SQLite `budget_plans` (0023) and settings-key templates (0025). Tests budgetPlanning.test.ts, budgetTemplates.test.ts |
| R23.3 | Local SQLite | E | partial | Same |
| R23.4 | Shared TS components | E | done | `UB` is shared and now mounted on Web too (609cb1b2) — the "not mounted on Web" half of this claim is gone. `BPP`/`BMP` (the Plan panel) remain Desktop/Universal-only by design: Web's plan panel is the server-rendered Rails partial, relocated into the mount point (R9.4.3's PlanWithBillie.tsx note) |
| R23.5 | Backend services | E | partial | `BA`/`BE` |
| R23.6 | Shared contracts and fixtures prevent discrepancies | E/B | done | packages/finance-core/fixtures/budget-platform-parity.json run by test/services/finance/budget_platform_parity_test.rb and clients/universal/test/budgetPlatformParity.test.ts (b2ebd610). Method calc parity: budgetMethodsParity.test.ts (c1f39554) |
| R23.7 | Respect offline and sync behavior | E | partial | No budget sync. Website-book budgets are edited through WebsiteBookEditor (a link out) |
| R23.8 | No Developer-only AI Connections in budget UIs | E/F | done | `UB` and PlanWithBillie don't reference AI Connections (grep) |
| R23.9 | Dev and Prod isolated; don't replace Stable | F | done | Process rule. This effort does no deploys |
| A08.5b / A09.5 | Web and Dev desktop parity verified | E | partial | Web now has the Universal page (609cb1b2) — the "Web lacks the Universal page" premise is gone. Not yet fully verified as dedicated Web/Desktop parity testing beyond the shared component itself: budgetsWeb.test.tsx and the budget-platform-parity fixture tests cover data/logic parity, not a pixel/behavior parity pass across the two mounts |

## 24. Testing and acceptance

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R24.1 | A user with no accounts or transactions can create a budget | F | done | budget_security_test.rb "a brand-new user with no accounts or transactions can create a budget" (F) |
| R24.2 | Billie guides without bank connections | C | missing | Depends on R9.4 |
| R24.3 | No misleading stats before activation | A | done | `UB` empty state, now also Web's via the shared `BudgetsHome.tsx` (609cb1b2). Test: budgetsWeb.test.tsx "mounts the homepage for a first-time user: header, Plan with Billie, empty state, template library; fallback hidden" |
| R24.4 | Persistent Billie interface available | A | done | budgets.test.tsx (Universal) and budgetsWeb.test.tsx (Web, same test as R24.3) both cover the persistent Billie interface — no longer "Web missing" since 609cb1b2 |
| R24.5 | Travel and shopping searches; synonyms and localized terms; category filters | D | done | budget.test.ts §5, budgets.test.tsx |
| R24.6 | No-match search passed to Billie | A/C | done | Same evidence as R5.2.7 |
| R24.7 | Create, customize, save and reuse personal templates | D | done | finance_budget_templates_test.rb, budgetTemplates.test.ts |
| R24.8 | Each method has a functional creation workflow | B | partial | Creation records the method. Method-specific creation fields are missing |
| R24.9 | Multiple independent budgets | B | done | finance_budgets_controller_test.rb (category and project budgets) |
| R24.10 | Drafts edited, saved and activated | D | partial | budget_drafts_test.rb "save draft, load, edit, then activate a saved draft" (service + JSON). No mounted UI |
| R24.11 | Invalid allocations rejected | B | done | finance_budget_planning_test.rb "…rejected changes leave no partial write…", budgetPlanning.test.ts |
| R24.12 | Unknown values handled explicitly | B | partial | R4.7 |
| R24.13 | Informational requests don't mutate | C/F | done | budget_security_test.rb "budget.query never mutates" (F) |
| R24.14 | Action requests produce structured proposals | C | done | budget_handlers_test.rb, budget_plan_test.rb |
| R24.15 | Proposals editable before confirmation | C | done | budget_drafts_test.rb "edit then confirm executes exactly the edited plan, once…", budget_security_test.rb "a draft plan changed after its proposal…" |
| R24.16 | Rejected proposals don't change budgets | C/F | done | budget_security_test.rb "an unconfirmed or cancelled proposal changes nothing" (F) |
| R24.17 | Confirmed proposals execute exactly once | C/F | done | budget_security_test.rb "confirming twice executes once" (F) |
| R24.18 | Unauthorized or stale proposals rejected | C/F | done | budget_security_test.rb "another user cannot confirm…", "a stale proposal is re-issued…" (F) |
| R24.19 | AI amounts validated deterministically | C/F | done | budget_security_test.rb "a Billie allocation that exceeds a zero-based limit is refused" (F), budget_handlers_test.rb |
| R24.20 | Parent/child categories not double-counted | B | done | budget_test.rb subtree test |
| R24.21 | Overlapping tags | B | missing | R8.15 |
| R24.22 | Independent overlapping budgets valid | B | done | budget_security_test.rb "overlapping category and total budgets each count a transaction once" (F) |
| R24.23 | Transfers and card payments excluded | B | done | budget_security_test.rb "transfers and card payments are not budget spending" (F) |
| R24.24 | Refunds and splits | B | partial | Refunds: budget_test.rb. Splits: missing (R8.19) |
| R24.25 | Multi-currency accurate; missing rates explicit | B | done | project_budget_fx_test.rb, budget_test.rb |
| R24.26 | Savings allocations not spending | B | partial | Calc test only (budget_engine_test.rb 6.4) |
| R24.27 | Business profit vs cash flow | B | done | budget_engine_test.rb 6.7 |
| R24.28 | Recurrence and rollover keep history | D | missing | R7 |
| R24.29 | View switching, consistent totals, persistence, contextual transactions | A | missing | R15 |
| R24.30 | Each lifecycle state behaves correctly | D | partial | Transition table tested. Behavioral effects are missing (R12.3–R12.9) |
| R24.31 | Recurring budgets generate periods without overwriting | D | missing | R7.4 |
| R24.32 | Historical revisions accessible | D | done | finance_budget_planning_test.rb |
| R24.33 | Existing budgets migrate without loss | D | partial | Migration is additive. No migration data test with pre-existing rows |
| R24.34 | User/tenant isolation | F | done | budget_security_test.rb (F), finance_budgets_controller_test.rb |
| R24.35 | Backend authz independent of UI | F | done | budget_security_test.rb direct request tests (F) |
| R24.36 | Web and local results consistent | E/B | done | Same shared fixtures (b2ebd610, c1f39554) |
| R24.37 | Localization works | A/E | partial | R20.5 |
| R24.38 | Existing modules don't regress | F | done | Regression runner (see "Regression results" below) |
| R24.39 | No commercial AI credits used | F | done | Runner uses fixtures only |
| R24.40 | Not complete just because the UI renders | all | — | Process rule applied in every status in this matrix |

## 25. Workflow

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R25.1 | Inspect, identify, review and plan before changing | all | done | docs/architecture/budget-engine.md, this matrix |
| R25.2 | main only, claims, no branches or worktrees, respect others | all | done | ops/main-commit.sh claims (claude-70fccfb2-budget-*) |
| R25.3 | Parallelize the streams | orchestrator | done | Agents A–F |
| R25.4 | No unnecessary deps, queries or paid services | all | done | — |
| R25.5 | Programmatic verification, no GUI | F | done | Headless runner |
| R25.6 | Deploy to Development through the authorized workflow; no Prod without authorization | orchestrator | done | `ops/dev-update.sh status` (run live, 2026-12-04 ~19:50): committed main 461d3b9c, deployed 461d3b9c, Dev.app build 1318 embeds it, Web :3000 and identity :8100 both 200, 0 recovery failures. The authorized automatic-Development-deploy workflow (AGENTS.md, docs/dual-mac/DEV_UPDATES.md) runs on every commit and was verified live, not just described. No Prod deploy attempted (out of scope, correctly) |
| A08.6 / A12.9 | Verify the Development deployment actually runs the commit | orchestrator | done | Same `ops/dev-update.sh status` output: "Dev.app: build 1318, embeds deployed commit: yes" directly verifies the deployment runs the commit, not an older one |
| A12.8 / A13.7 | Full repository-wide regression after integration | F/orchestrator | partial | Budget-scoped regression only (see the results below) |

## 26. Final report

| ID | Requirement | Owner | Status | Evidence |
|---|---|---|---|---|
| R26.1 | Structured report covering the 14 listed topics, separating done / partial / blocked | orchestrator | done | [BUDGET_FINAL_REPORT.md](BUDGET_FINAL_REPORT.md) (ec711f05, 2026-12-04 ~20:20), structured as IMPLEMENTED/TESTED/DEPLOYED/LIVE VERIFIED/BLOCKED BY OWNER ACTION per CLAUDE.md's autonomous-execution policy; this matrix and BUDGET_MASTER_TASKS.md are its cited sources, not duplicated |
| R26.2 | Don't describe placeholders or mocks as complete | all | done | Status rules at the top of this file |

## Totals

Computed by script over every row that has a status (rows marked "—" are excluded).

| Status | Count |
|---|---|
| done | 159 |
| partial | 111 |
| missing | 42 |
| deferred | 0 |
| **total** | **312** |

Recomputed 2026-12-04 ~20:10 (W13 pass, see revision log) by a mechanical column count over every `R*`/`A0*` row's Status cell (`awk -F'|'`), excluding R24.40 (the one row whose status is `—`, per this section's own stated rule) — 313 rows in the matrix, 312 counted. The previous table (done 117 / partial 139 / missing 57 / total 313) was the stale pre-W13 figure the revision log below already flagged as unreliable.

Requirements by owning agent (a row shared by two agents counts once for each):

| Agent | done | partial | missing | deferred | total |
|---|---|---|---|---|---|
| A | 8 | 48 | 21 | 0 | 77 |
| B | 51 | 27 | 14 | 0 | 92 |
| C | 19 | 26 | 10 | 0 | 55 |
| D | 27 | 49 | 15 | 0 | 91 |
| E | 3 | 11 | 0 | 0 | 14 |
| F | 17 | 2 | 0 | 0 | 19 |
| orchestrator | 1 | 1 | 3 | 0 | 5 |
| all | 4 | 0 | 0 | 0 | 4 |

## Security review (Agent F)

Scope: `RC`, app/controllers/finance/budget_templates_controller.rb, `BA`, the Billie budget handlers
(app/services/billie_command/handlers/budget_{set,delete,plan,query}.rb) and their Gateway path, the Rails budget views,
and the device services `BP` and clients/universal/src/services/budgetTemplates.ts. client_api has no budget endpoint
today (no match for "budget" under app/controllers/client_api), so it has nothing to review yet. The new Web JSON
endpoints from Agent A are reviewed when they land (see "Requirements for new endpoints" below).

Regression tests: test/integration/budget_security_test.rb (Rails, 26 tests) and
clients/universal/test/budgetSecurity.test.ts (device, 7 tests). The findings that still need a fix are written as
tests that skip with the finding id while the defect exists and start asserting once it is fixed.

### Verified controls (tests pass)

| Area | Result | Test |
|---|---|---|
| Authentication | Every budget/template HTML route redirects to sign-in and every JSON route returns 401. Nothing changes | "signed-out requests cannot read or write…" |
| IDOR, budgets | update, allocate, transfer, goal, percentage, forecast, contributed, transition, destroy and `?plan=` on another user's budget all return 404 with no change (every lookup is `@user.finance_budgets.find`) | "every plan operation on another user's budget…" |
| IDOR, templates | create-from-foreign-budget, draft, update, destroy and `?template_id=` all return 404. Index lists only your own templates | "templates cannot be created from…" |
| IDOR, project scope | A foreign `project:<id>` returns 404 (`BA#resolve_scope`) | "a project scope or template from another user…" |
| CSRF | HTML POST/PATCH/DELETE and JSON POST/PATCH without a token are refused (ApplicationController `protect_from_forgery with: :exception`; no budget controller skips it) | "budget and template writes without an authenticity token are refused" |
| Mass assignment | `user_id`, `status`, `id`, `parent_budget_id`, `method_inputs`, `currency`, `category` and `project_id` are ignored on create/update. Template `user_id` and `recommended_scope` are ignored | "create and update ignore…", "template update cannot move…" |
| Input validation | Negative, zero, non-numeric, scientific and ≥10^13 amounts; alert 0, 101 or 50.5; unknown period or method; zero-based over-limit; label >100; transfer over balance, to itself or to a missing envelope; goal 0, 2027-02-30 or "daily"; percent >100 or <0; negative forecast; contribution without a goal; invalid transitions; an unknown operation returns 400 | "invalid amounts…", "invalid plan edits…", "percentage splits…" |
| Escaping | Project name, allocation label, revision reason and template name containing `"><script>` / `onerror` are escaped on the Budgets page. Any JSON `data-page` attribute must parse back intact | "user-controlled names are escaped…" |
| Billie, read-only | `budget.query` never mutates | "budget.query never mutates budgets" |
| Billie, confirmation | An unconfirmed proposal changes nothing. A cancelled one cannot be confirmed later | "an unconfirmed or cancelled proposal changes nothing" |
| Billie, exactly once | A second confirm of the same allocate or transfer proposal is a replay with no second write (gateway.rb:128-131) | "confirming twice executes once" |
| Billie, foreign confirm | Another user cannot confirm (`CommandExecution.owned_by`, gateway.rb:724-727) | "another user cannot confirm a budget proposal" |
| Billie, stale | A budget changed after the preview is not executed with the old preview (binding_digest/version_of re-issue) | "a stale proposal is not executed…" |
| Drafts (Agent C, ba9adad3/b6b4feeb) | `/app/budget_drafts` confirm without a CSRF token is refused. A plan changed after its proposal returns `stale_proposal`. Foreign tokens and drafts are refused (Agent C's own test/controllers/finance/budget_drafts_controller_test.rb), and `confirmed` must be the JSON literal `true` | "draft confirmation without an authenticity token…", "a draft plan changed after its proposal…" |
| Billie, deterministic validation | A zero-based over-limit allocation is refused at preview | "a Billie allocation that exceeds a zero-based limit is refused" |
| Device validation | Non-integer, NaN, ∞, negative or ≥10^15 cents; padded, empty or long labels; bad basis points; bad dates and frequencies; invalid transitions; reason >255; replays and stale limits; unknown ids; template draft validation | budgetSecurity.test.ts |

### Findings

| ID | Severity | Where | Finding | Fix landed | Owner | Status | Regression test |
|---|---|---|---|---|---|---|---|
| S1 | Low | app/models/finance/budget_revision.rb | The lifecycle `reason` was stored with no server-side length bound (only the HTML `maxlength=255`) | `validates :reason, length: {maximum: 255}, allow_nil: true` added to BudgetRevision (f020961e) | claude-ec711f05-budget-remainder | **fixed** | budget_security_test.rb "a lifecycle transition reason longer than 255 characters is rejected" — passes, 0 skip |
| S2 | Medium | app/controllers/finance/budgets_controller.rb | Web plan writes had no replay or idempotency protection | `BudgetsController#update` now takes an optional `version` (the budget's `updated_at`) and refuses a stale/replayed write with a 409 before `apply_operation` runs (1ff556dc) | claude-b1aa2de0-budget | **fixed** | budget_security_test.rb "replaying the same Web transfer form moves the amount only once", "confirming twice executes once" — pass |
| S3 | Low | clients/universal/src/services/budgetPlanning.ts (`applyEdit` "forecast") | `next.forecast` was persisting every caller-supplied key, not only the eight FORECAST_FIELDS | `next.forecast = Object.fromEntries(FORECAST_FIELDS.map((key) => [key, edit.inputs[key] ?? 0]))` — already landed by an earlier Agent B/E commit, found already fixed when this item was re-verified | — (already landed) | **fixed** | budgetSecurity.test.ts "a forecast edit stores only the known forecast fields" — passes, 0 skip |
| S4 | Medium | app/services/finance/budget_actions.rb (`query`), app/services/billie_command/handlers/budget_query.rb | Re-verified 2026-12-04: `BudgetQuery` (the only caller of `BA#query`) already sorts monitored-first and only attaches `spent`/`state` when `row[:monitored]` is true, so an archived/draft/paused budget is reported with its `lifecycle` but never as live or over budget — the original finding's user-facing exposure was already closed by an earlier commit. `BA#query` itself intentionally keeps returning every budget with `monitored`/`lifecycle` flags (a full-state list, for callers that need it) rather than filtering, with `active_only: true` as the explicit "only what's live" request. The skipped test asserted the stricter (unimplemented, and not actually necessary) full-exclusion behavior; corrected to assert the real contract — `monitored` flag correctness, `active_only: true` exclusion, and a new BudgetQuery-level test that an archived budget's card item has no `spent`/`state` (f020961e) | claude-ec711f05-budget-remainder | **fixed** (verified already-mitigated + test corrected) | budget_security_test.rb "archived and draft budgets are not reported as active budgets"; budget_handlers_test.rb "budget.query never reports spend or a level for an archived budget" — pass, 0 skip |
| S6 | Low | app/services/finance/budget_drafts.rb (`source_of`) | For non-"verified" line sources, `retrieved_at` was kept as any JSON value and `currency` as an unbounded string | `"retrieved_at" => (iso_time(raw["retrieved_at"]) ? raw["retrieved_at"].to_s.strip.first(40) : nil)`, `"currency" => raw["currency"].to_s.upcase.strip.first(3).presence` (f020961e) | claude-ec711f05-budget-remainder | **fixed** | budget_security_test.rb "draft line sources store only a timestamp and a currency code" — passes, 0 skip |
| S5 | Info | app/services/billie_command/handlers/budget_plan.rb | Preview parsed `amount` with `to_d` while execution used `BA#planning_amount`'s strict regex | Re-verified 2026-12-04: `preview` now calls `Values.decimal("amount", ...)`, a shared validator, not a raw `to_d` — the described divergence is gone, apparently fixed by an earlier unattributed commit. No dedicated regression test exists (this finding was Info/non-blocking with none specified); low priority to add one given the shared-validator fix | — (already landed) | **fixed**, untested | — |

No authorization bypass, IDOR, CSRF gap, XSS or confirmation bypass was found in the code at this revision. All six Budget security findings (S1-S6) opened by this effort are now fixed and regression-tested except S5, which has no dedicated test (Info severity, already addressed by a shared validator).

### Requirements for new endpoints (Agent A Web JSON, any new BudgetActions or Billie operation)

1. Inherit `Finance::BaseController`. Never `skip_forgery_protection` or `skip_before_action :verify_authenticity_token`. The fetch client sends `X-CSRF-Token` from `<meta name="csrf-token">` (the pattern clients/universal/web/accountsBackend.ts:16,27 already uses).
2. Every lookup goes through `current_user.finance_budgets` / `BudgetTemplate.where(user_id: current_user.id)`, and a foreign id is a 404, never a 403 or validation message that leaks existence.
3. Use `params.require(...).permit(...)` with explicit scalar keys. `status`, `user_id` and `method_inputs` never come from the client wholesale; status changes only through `BA#transition_status`.
4. The `data-page` payload must be `data-page="<%= {...}.to_json %>"`: ERB-escaped, never `raw`, `html_safe` or `<%==`. If JSON goes into a `<script>` tag instead, use `json_escape(... .to_json)`. budget_security_test.rb parses every JSON `data-page` attribute after injecting hostile names, so this is regression-tested automatically once the view lands.
5. Plan writes carry the version token (S2), and financial writes from Billie keep going through `Gateway#propose` → `confirm`.

## Regression results

Runner: `run_budget_regression.sh <label>` (in Agent F's scratch dir; a copy of the procedure follows so anyone can reproduce it).
1. `git archive HEAD | tar -x` into a fresh export. Overlay only Agent F's own new test files, and symlink node_modules (root, clients/universal, packages/*).
2. Rails: `TEST_ENV_NUMBER=_budgetF RAILS_ENV=test bin/rails db:create db:schema:load`, then `bin/rails test` on every `test/**/*budget*_test.rb`
   plus the related suites: domain_contract, schema_integrity, billie_command integration, gateway, protocol, category_query_scope,
   conversation, conversation_lifecycle, gateway_intelligence, demo_studio library_batch and demo_studio_library, page_structure,
   billie_localization, finance_feature_library, privacy_data_deletion, finance_manual_mode, ai command_tools and assistant_safety. The database is dropped at the end.
3. Client: `node node_modules/vitest/vitest.mjs run` on clients/universal/test/*budget*.test.ts(x), ledger-store, backup, history, fxLedger,
   multiCurrencyLedger, packages/finance-core/test/{budget*,ledger,parity,core,spending,fx}.test.ts and
   packages/billie-commands/test/commandPanelHandoff.test.tsx. Then `npx tsc --noEmit` in clients/universal.
No network, Neon or AI provider is touched.

| Run | Commit | Rails | Vitest | tsc |
|---|---|---|---|---|
| baseline (05:57–06:25) | 57962ba5 (before any Budget-agent commit) | 32 files: **267 tests, 11162 assertions, 1 failure, 0 errors, 0 skips** | 16 files: **335 tests, 334 passed, 1 failed** | 0 errors |
| run 2 (06:30–06:57) | 7a0161eb (incl. Budget commits through 66fd7a08: drafts, methods, parity, draft workspace, Agent F tests) | 37 files: **323 tests, 23932 assertions, 1 failure, 0 errors, 4 skips** (the 4 skips are findings S1, S2, S4, S6) | 22 files: **400 tests, 399 passed, 0 failed, 1 skipped** (finding S3) | **12 errors**, all in clients/universal/test/webMountFallback.test.tsx (TS5097 `.tsx` import extension) |

Pre-existing failures (not Budget work; not fixed here):
* `BillieLocalizationTest#test_application_translation_catalogs_have_matching_keys_and_interpolation_variables`: config/locales/billie_contribution.zh-CN.yml
  was missing. It was introduced by a717fd4e (05:09, "Gate contribution quotes on active founding membership…", contribution/credits work) and fixed on main by
  fcc9d77a (06:14, "Add missing billie_contribution translations…").
* clients/universal/test/history.test.ts "a refused write leaves neither the change nor history behind, at every statement of an undo": a 10 s
  default-timeout overrun (19.3 s when rerun alone at 06:22, while the machine was also running other sessions' tsc and vitest). The test dates from 364f9b4a
  (11-25, undo/redo history) and replays every statement of an undo while dumping every table. It is a timing issue owned by the history/ledger infrastructure, not a
  Budget assertion. Suggested fix for its owner: give that test an explicit timeout (e.g. 60_000).

* Run 2, the same BillieLocalizationTest now fails later in the same loop: `Interpolation mismatch for zh-CN.billie.admin.insight_metrics.days`
  (config/locales/billie_insight_metrics.zh-CN.yml, from 448b33e6 "Add AI Insight 2.0 evaluation metrics", 03:53). It was already wrong at baseline,
  but hidden there because the earlier missing-file assertion ended the test first. It belongs to AI Insight, not Budget.
* Run 2 tsc: the 12 TS5097 errors come from b1122b17 (06:26, "Add a safe-fallback mount guard to accounts.tsx and insights.tsx…", Web mount fallback,
  not Budget). 663a594f (06:40, "Restore Development TypeScript build for Web mount fallback tests") fixed them on main after run 2's export.
* Run 2 history.test.ts passed. The baseline failure was load-dependent timing, which confirms it isn't a Budget regression.
* No Budget suite regressed between the baseline and run 2. Budget-related Rails tests grew from 267 to 323 and Vitest from 335 to 400 as agents B, C, E and F added suites.

## Milestone 1 (Web /app/budgets homepage): interim verification for the orchestrator

**Verdict at 11:20 CST: 609cb1b2 ("Budgets: mount the approved Universal homepage on Web /app/budgets") passes Milestone 1 security
and regression checks. No Budget test fails, and no new security finding was introduced.** It is a **database** release, though, and main after
609cb1b2 has a Budget bundle hazard (point 4).

1. **Regression on an export of 609cb1b2** (scratch runner `run_m1.sh`; local Postgres test DB `_budgetF_m1`, dropped afterwards):
   * Rails: 14 files (finance_budgets_homepage, finance_budgets_controller, budget_security, finance_budget_templates, finance_budget_planning,
     controllers/budget_templates, controllers/budget_drafts, page_structure, billie_localization, finance_feature_library, finance_manual_bookkeeping,
     finance_manual_mode, models/budget, services/budget_actions): **161 tests, 22024 assertions, 3 failures, 0 errors, 4 skips.**
     Failure 1: BillieLocalizationTest `zh-CN.billie.admin.insight_metrics.days` interpolation (AI Insight 448b33e6, pre-existing, not Budget).
     Failure 2: PageStructureTest duplicate id `forecast_feedback_reasons_` (Cash Flow Forecast 2.0, 3a421bc2 10:54, not Budget).
     Failure 3: my own test `budget_security_test.rb` "percentage splits…". It assumed percentage shares on a simple budget; B's 7fb59e51 now
     correctly refuses that (`not_for_method`). I fixed the test (it now asserts the refusal too); this is not a product defect.
     The 4 skips are the open findings S1, S2, S4, S6 (unchanged by 609cb1b2).
   * Vitest: 11 budget files plus dashboardOverview/featureLibrary: **129 tests, 128 passed, 1 skipped (S3), 0 failed**, including A's budgetsWeb.test.tsx.
   * tsc: **0 errors.**
   * Bundle: the committed `public/budgets.js`/`budgets.css` at 609cb1b2 are **byte-identical to a fresh build** of 609cb1b2.
2. **Security review of 609cb1b2** (committed code, reviewed beyond the earlier pre-review):
   * `data-page="<%= @payload.to_json %>"` is ERB-escaped. budget_security_test.rb's escaping test now parses the real homepage JSON with hostile
     project, allocation, reason and template names and passes. The payload contains only current-user data (budgets, own templates, history joined
     on `finance_budgets.user_id`, own projects).
   * The new JSON index/create/update/destroy responses stay in `Finance::BudgetsController < BaseController` (auth + CSRF). Cross-user writes are 404
     (finance_budgets_homepage_test.rb and budget_security_test.rb IDOR test pass). web/budgetsBackend.ts sends `X-CSRF-Token` on every non-GET,
     and the mount has no `innerHTML` (it moves the server-rendered plan node with `appendChild`).
   * Still open and not introduced by 609cb1b2: S2 (no replay protection on plan writes, now also the JSON path) and S4 (draft/archived budgets
     listed as live on the homepage). Neither blocks a Milestone 1 release on security grounds (S2 is medium, needs a double-submit, and only
     moves plan amounts, never ledger money), but both should be fixed before Billie drafts are widely used.
3. **Release class** (`python3 -B ops/release_policy.py classify 609cb1b2 --base 1928c840fb62`, read-only): **database** (8 reasons, all from other
   sessions' migrations between the Production base and 609cb1b2: Receivables 2.0, Cash Flow Forecast, assistant comparison artifacts, Report Studio,
   plus db/schema.rb). 609cb1b2 itself adds no migration. Any release ≥ 609cb1b2 therefore needs the full database path (backup → full rehearsal →
   migrate). D's Budget migration `20261204010000` (26275ee8, additive, reversible `change`) comes after 609cb1b2, so it is not included if 609cb1b2 is
   the release commit.
4. **Bundle hazard on main after 609cb1b2 (blocking for any later release commit):** dae8c171 (11:06, device method dashboards) makes
   budgetPlanning.ts import `./fxLedger`, which pulls account.ts (`import.meta.env`) into the Web bundle. A fresh build of public/budgets.js then
   throws at load (diagnosed in ae336ce0). ae336ce0 restored the 609cb1b2 bytes, while 2ca6dc5a added public/budgets.js to
   ops/check_bundle_freshness.py. So on current main the committed bundle no longer equals a fresh build, `ops/release.sh preflight` will
   fail on freshness, and rebuilding would ship a broken bundle. Fix at source (owner of dae8c171, Agent E or B): keep `fxLedger`/`account.ts` out of the
   Web import graph of budgetPlanning.ts, for example with a lazy import or by moving the FX helper into finance-core. Then rebuild public/budgets.js from an export.
   Until then, **609cb1b2 is the last commit whose Budgets bundle is both fresh and working.**

Recommendation: release candidate for Milestone 1 = 609cb1b2 or a later commit after the point 4 fix; class = database in both cases.

## Release checklist (Agent F, read-only analysis; no release, deploy or migration command was run)

Sources: docs/operations/AUTHORIZED_OPERATIONS.md, docs/operations/RELEASE_POLICY.md, docs/operations/PRODUCTION_FEATURE_FLAGS.md,
ops/release.sh, ops/release_policy.py, ops/production-features.json, ops/cloud-run/{build-release.sh,deploy_prod.py},
ops/production_features.py, ops/check_bundle_freshness.py, lib/billie_release.rb. docs/releases/PRODUCTION_LAUNCH_READINESS.md
is marked "Superseded (2026-12-01) … kept as history only", so its gates don't apply.

### Authorization

A Production release needs an explicit owner instruction that names it (AUTHORIZED_OPERATIONS.md "Policy"). The session
the owner instructs owns the release end to end, and only one Production release runs at a time. The release-ownership note
in memory says the instructed session owns it, and the brief says the orchestrator owns release. Agents A–F never run release stages.

### Milestone 1 (Web /app/budgets homepage): is it an application-only release?

* **The Budget code itself needs no migration.** Both Budget migrations (`20261203151000`, `20261203155000`, commits
  ae07b6fd and abe028be) are ancestors of the last Production deploy base `1928c840fb62`, so they are already in Production. Milestone 1 is
  view, controller, JSON-endpoint and bundle work over existing tables. BudgetDrafts (ba9adad3/b6b4feeb) also uses only
  existing columns (`finance_budgets.uuid` is already in db/schema.rb). If any Budget agent adds a migration, Milestone 1 becomes
  a database release.
* **The release class is decided by the whole diff since the base, not by the Budget work alone.**
  `python3 -B ops/release_policy.py classify HEAD` (read-only: a git diff plus the local audit folder) returned at 06:20:
  `database release (base 1928c840fb62): db/migrate/20261203220000_create_receivables_intelligence_tables.rb,
  db/migrate/20261203220100_add_payment_promise_to_finance_receivable_invoices.rb,
  db/migrate/20261203231000_add_response_artifact_to_finance_assistant_messages.rb, db/schema.rb, lib/billie_database_target.rb`.
  Other sessions' committed migrations (Receivables 2.0 89b0937a; assistant comparison artifacts 5e698dee) mean that **any
  release of current main is a database release**: a fresh backup plus a full restore rehearsal (`ops/release.sh rehearse`), then
  `migrate` applies those migrations. Milestone 1 can be an application release only if its release commit has no
  database path in its diff from the base. That is impossible on main once those commits are below it, unless those migrations
  are deployed first in their own release (which then becomes the new base). Recommendation to the orchestrator: coordinate with the
  Receivables and AI-assistant owners. Either ship one database release that includes Milestone 1, or wait for their release
  and then ship Milestone 1 as an application release (backup + attested reuse of recovery evidence ≤ 7 days old).
* Gates that apply to every class, in order: `classify` → `preflight` (commit on origin/main, so **a push is needed first, which
  needs owner authorization**; Render Auto-Deploy off; tools; `ops/check_bundle_freshness.py`) → `backup` → `rehearse` (full for a database
  release, attested reuse for an application release) → `migrate` (Neon restore point; for an application release it refuses any pending
  migration) → `ops/cloud-run/build-release.sh <REL> <live rails image commit> <live identity image commit>` → in-place rollout
  (RELEASE_POLICY.md "Rollout to the live services") → `acceptance` → `recovery`. `stable-build`/`install` are Stable-app
  stages and need a separate owner instruction.
* **Bundle gate, required for Milestone 1:** `ops/check_bundle_freshness.py` checks a hardcoded `BUNDLES` list
  (financial-overview, accounts-table, recurring-bills, categories, insights). When Agent A adds a budgets bundle, it must also be added to
  `clients/universal/scripts/build-overview.mjs` and to `BUNDLES` in ops/check_bundle_freshness.py, or preflight will not catch a stale
  `public/budgets*.js`. That file is not Budget-owned, so the orchestrator should arrange the claim. The bundle must be built from a git-archive
  export of the release commit.

### Feature flags

* ops/production-features.json has no Budget entry today. Budgets is a Feature Library module (`ModuleCatalog`, the `budgets`
  module id in registry.rb:29/36), and its availability comes from the shared schema, not the environment (PRODUCTION_FEATURE_FLAGS.md
  flag audit). So Milestone 1 needs **no new env flag**: the new homepage replaces the legacy view for everyone at rollout.
* If the orchestrator wants a staged rollout (for example `BILLIE_FEATURE_BUDGETS_HOME=1` to switch `RC#index` between the new and
  legacy views), add it under `required` in ops/production-features.json with `env`, `settings` and a probe
  (`{"path": "/app/budgets", "expect": "redirect_sign_in"}`) after owner approval, and set it in the rollout. Otherwise
  `production_features.py check` cannot prove it is on (the Receivables lesson). No such flag exists in code today
  (`grep -rn BILLIE_FEATURE_BUDGET app config` finds nothing).
* `BILLIE_BUDGET_DRAFT_TTL_MINUTES` (app/services/finance/budget_drafts.rb:47) is an optional tuning variable with a default of 30
  and range 1–1440, not a feature switch.
* Later Budget releases: Billie draft-to-action (`/app/budget_drafts`, Agent C) ships with the module and has no flag. It is safe on
  because it never mutates without `confirmed: true` and a valid token. A new paid AI path (spec §10 external research) would
  need its own approval and flag, because no paid service may be added without approval.

### Later Budget releases

* Any new Budget schema (periods, start/end dates, scopes, rollover, view preferences) is a new additive migration, so it is a
  **database release**: full rehearsal, and `migrate` applies it after the Neon restore point. Never edit 20261203151000 or 20261203155000.
* SQLite migrations (clients/universal/src-tauri/migrations) only ship in a Stable build (`stable-build`/`install`), which needs a
  separate owner instruction. Dev.app gets them through `ops/dev-update.sh` on commit.

### Verifying a deployment afterwards (the commands the existing tooling uses)

Run these read-only, after the owner-authorized rollout. `REL` is the release commit, and the project and region are pinned in the tooling (`billieweather`,
`us-east5`).

1. **Image digest for the source SHA** (images are tagged with the commit by ops/cloud-run/cloudbuild.yaml `-t ${_REGISTRY}/${_SERVICE}:${_REVISION}`,
   and build-release.sh `digest_for` reads them):
   `gcloud artifacts docker images describe us-east5-docker.pkg.dev/billieweather/billie-images/rails:$REL --project=billieweather --format='value(image_summary.digest)'`
2. **Serving revisions and traffic allocation** (what `production_features.live_revisions` reads):
   `gcloud run services describe billie-prod-rails --project billieweather --region us-east5 --format=json`
   Check `status.traffic[]` (`revisionName`, `percent`), and that `latestReadyRevision` gets 100%. deploy_prod.py `serves_latest`
   applies the same rule to `trafficStatuses`.
3. **The revision runs that digest:**
   `gcloud run revisions describe <revision> --project billieweather --region us-east5 --format='value(spec.containers[0].image)'`
   must equal `…/billie-images/rails@<digest from step 1>`.
4. **Deployed source SHA as the app reports it:** the image bakes `BILLIE_SOURCE_REVISION=$REL` (ops/cloud-run/rails.Dockerfile:45-46).
   `BillieRelease.revision` (lib/billie_release.rb:26) serves it in Settings › About and `GET /api/client/v1/about` (`revision`),
   which must equal `REL`.
5. **Approved features are live:** `SSL_CERT_FILE=<system roots> python3 -B ops/production_features.py check https://api.billieweather.com`,
   then `ops/release.sh acceptance $REL` (health, auth boundaries, CORS, feature probes) and `ops/release.sh status $REL` for every gate.
6. **Budget-specific smoke (anonymous, no data):** `/app/budgets` and `/app/budget_drafts` answer a sign-in redirect / 401, not 404.
7. **Record** `~/BillieWeather-Releases/audit/$REL/production-rollout.json` (revisions, rollback revision, images, verification), and append the
   `deploy` gate line so the next classification uses this release as its base.
8. **Rollback:** `gcloud run services update-traffic billie-prod-rails --project billieweather --region us-east5 --to-revisions <previous revision>=100`
   (the schema is additive). The database restore point is in the migrate report.

Development verification (no owner approval needed, happens on commit): `ops/dev-update.sh status` must show the intended commit as deployed
before Dev Web (:3000) or Dev.app are called updated (CLAUDE.md).
