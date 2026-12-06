# AI Insight 2.0 — Comprehensive Product Refinement, UI/UX Redesign

Owner: `claude-e754da8a` (session label; account2, billieweather-1d). Owner-assigned 2026-12-04.
Distinct from, and builds on top of, Phase 1/Phase 2 (see
[docs/progress/AI_INSIGHT_2_PHASE2.md](AI_INSIGHT_2_PHASE2.md), both already committed to `main`).

This file is the durable source of truth for this workstream's status. If `claude-e754da8a` is gone,
resume from here and the actual repo state, not from a specific session's messages.

## Scope (owner brief, 2026-12-04)

Comprehensive redesign of AI Insight: remove "AI One-Click Classification" and "Ask in Natural
Language" cards (relocate classification to Transactions toolbar + Categories + Settings), restrict
the developer AI ledger panel to Development.app + admin + explicit toggle, make Ask Billie open by
default with personalized placeholder suggestions, full visual/IA redesign, replace emoji feedback
icons with original SVGs, financial-data consistency audit, cross-platform (Web/Dev.app/Stable.app)
parity, localization, regression tests, release handoff. Full brief preserved in this session's
transcript; not duplicated here.

## Audit finding #1 (important — changes the starting premise)

A full-repo grep (case-insensitive, `.tsx/.ts/.erb/.yml`, excluding `node_modules`) for "one-click
classif", "website ledger", "natural language", "Open Command Bar" returned **zero hits** anywhere in
current `main`. The current AI Insight implementation is:

- Desktop: `clients/universal/src/pages/Insights.tsx` — "Financial Intelligence Center" (For You /
  History / Learning tabs, `InsightCard` components, `LearningPanel`). No classification card, no NL
  instruction card.
- Web: `clients/universal/web/insights.tsx` mounted into `app/views/finance/insights/show.html.erb`'s
  `#insight-cards` div. Same card components, Rails-rendered copy.
- `show.html.erb` also renders `_chat.html.erb`, an embedded Ask Billie chat panel gated through
  `Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true)` (falls back to `Ai::Tasks::CHAT`
  without tools) — set in `app/controllers/finance/insights_controller.rb:62-67`. This is the closest
  existing thing to the brief's "developer ledger panel" / "Ask in Natural Language" card, but it isn't
  gated by admin+Dev.app+toggle today, and it isn't literally titled either of those things.

Launched a read-only audit fork (`a73daf134609ff020`) to confirm: whether these exact cards ever
existed and were removed, whether they only ever existed in the owner's conceptual description, what
`Ai::Tasks::AGENT`'s tool-access actually requires (admin? Dev.app only by convention?), current state
of Transactions toolbar / Categories / Settings → AI Connections, and any reusable
admin/dev-environment-detection mechanism. **Do not re-derive this — read its findings once reported
and update this doc**, rather than re-running the same greps.

## Coordination / claims status (as of 2026-12-04 ~04:55 CST)

Registered in `ops/agent-census.py` / `tasks.tsv`. Checked `claims.tsv`: the entire BAIE/Ask-Billie
backend stack (`app/services/ai/{router,gateway,managed,agent,tools,command_tools,instruction_registry}.rb`,
`app/services/finance/{billie_response,ask_billie,ask_billie_global,cloud_learning}.rb`,
`clients/universal/src/components/AskBilliePanel.tsx`, `clients/universal/src/insights/FeedbackControls.tsx`,
`clients/universal/src/services/aiConversation.ts`, `public/{billie-response.mjs,ask-billie-widget.*}`) is
claimed by `claude-4f5bc6f7` and its sub-labels (`-history`, `-learning`, `-tools`, `-router`, `-feedback`,
`-entity`, `-memory`, `-nlp`, `-security`), claimed 2026-12-03 ~14:00-14:30 CST. **Verified stale**: none
of these files have been touched (mtime) in >14 hours, and `claude-4f5bc6f7` is not in the reachable
peer-agent list (`ListAgents`) — this is orphaned, uncommitted work from a now-dead session, not a live
collision. There are substantial uncommitted working-tree changes in exactly these files (96 files
changed per `git diff --stat`, spanning AI/BillieCommand/OCR/Reports/Budget) that must be preserved —
**do not revert, stash, or discard them.**

Per AGENTS.md, committing through `ops/main-commit.sh` to a claimed path is refused regardless of
staleness; `admin-release` requires an explicit owner instruction naming the specific claim, which I do
not have. Plan: do the full scope of work that does **not** require editing those specific claimed
files first (card removal/relocation, Transactions/Categories/Settings, dev-ledger-panel authorization
at the parts of the stack I can reach, visual redesign, data-consistency audit, cross-platform audit).
For the pieces that genuinely require editing a claimed file (Ask Billie default-open behavior inside
`AskBilliePanel.tsx`, feedback icon swap inside `FeedbackControls.tsx`, any router-level change for
personalized-suggestion generation), record as a blocker here and in the Owner Decision Queue rather
than bypass the claim.

## Audit finding #2

The brief's described cards never existed as literal headings on `main`; the closest reality was
`pages/Assistant.tsx` (unrestricted "Open Command Bar" + NL card, `AiCategorizePanel`, and a device
`DeviceAsk` "ask your ledger" card with no admin check) sitting on a page nothing routed to in the app
(`module-catalog.json`'s `ai_assistant.app` destination was the stale `"assistant"`, not `"insights"`),
while Web already used the newer Financial Intelligence Center (`pages/Insights.tsx` /
`web/insights.tsx`). Fixing that one shared-catalog value was the actual root-cause fix for "Web vs.
macOS inconsistency" (spec §1); the rest of §2-§4 followed from retiring `Assistant.tsx`'s cards
instead of trying to delete three different things out of a page nothing could reach anyway.

Settings → Transactions & Classification Rules (spec §3) already existed:
`packages/shared-types/schema/settings-registry.json`'s `transactions` category is literally labeled
"Transactions & Classification Rules", and its `rules` section (`_rules.html.erb`, merchant rules CRUD)
is already on both `web` and `app` surfaces. No change needed there beyond the new Transactions toolbar
entry point.

## Implementation summary (commits on `main`)

| Commit | Scope |
| --- | --- |
| `6fbb9eb1` | This task-record doc, initial version |
| `0959c0c0` | Root-cause fix: `module-catalog.json` destination, `Assistant.tsx` retired to a redirect, `Dashboard.tsx`/`App.tsx` follow, `featureLibrary.test.tsx` updated |
| `fdc8cb11` | Transactions toolbar classification action (reuses `AiCategorizePanel`) |
| `4b022d6c` | Developer AI Ledger Access: Dev app + admin + dedicated default-off toggle, in `AiConnections.tsx` |
| `0be5f56c` | `Finance::InsightSuggestion` (deterministic, cached, no AI call) + Web wiring + `/api/client/v1/insights/suggestion` + Rails test |
| `9f7cd307` | `Insights.tsx`: Ask Billie opens by default once per visit, suggestion banner, scoped CSS, Vitest coverage, `privacy.test.ts` updates |
| — | `FeedbackControls.tsx`/`AskBilliePanel.tsx` stale claim from a dead session (`claude-4f5bc6f7-feedback`) recovered via `ops/main-commit.sh admin-release`, **explicit owner authorization obtained through `AskUserQuestion` first** (a subagent attempt at this specific action was refused by the auto-mode classifier as "[Undermining Oversight]" — correctly: ownership overrides are a human-owner decision, not something to delegate or retry around). `AskBilliePanel.tsx`'s claim had separately already resolved on its own, via the owner's own direct commit `ede22fb9` (unrelated Budget 2.0 `seed`/`onSeedUsed` feature). |
| `21d1926e` | Owner Decision Queue item 2 applied: original `ThumbIcon` SVG replacing the 👍/👎 emoji glyphs in `FeedbackControls.tsx`, same accessible names/behavior |
| `30594bdb` | Owner Decision Queue item 1 applied, for real this time: `setAskBilliePlaceholder()`, a second event deliberately decoupled from `openAskBillie()`, puts the suggestion in the floating panel's own `placeholder` attribute; the `9f7cd307` banner removed entirely |
| `2fcefd2d` | §4 Developer AI Ledger Access hardened: account-scoped localStorage key (`modulePreferences.ts`'s convention replicated in `devSwitch.ts`), and real enforcement at the device-AI execution boundary (`router.ts`'s `execute()`/`assertCurrent()`, new opt-in `requireAdmin`/`isAdmin`) — closes the "client-side visibility isn't authorization" gap the owner's brief called out explicitly |
| `b24e911a` | `clients/universal/src/i18n/insights.ts` localized for es/ja/ko/zh-CN/zh-TW (was English-only — self-documented as such in the file's own header) |
| `f24e903e` | Visual/IA redesign (partial, see Owner Decision Queue/Not Attempted below): `.bw-pill` view-tab styling (had zero base CSS anywhere in the app, confirmed by grep, on both Desktop and Web), a `bw-metrics`/`bw-metric` summary strip (Priority insights / Recommended actions / Risks & opportunities, derived from already-loaded cards) on both platforms, and the matching Rails-side fix: `app/views/finance/insights/show.html.erb`'s entire `data-copy` JSON (`for_you`, `history`, `high_priority`, `no_insights_yet`, `feedback_reason.*`, ~19 keys) had **no translation in any of the 6 locale files**, so Web's AI Insight page silently fell back to the `t()` `default:` English text regardless of locale — the Rails-side mirror of the same gap just fixed in `insights.ts` for Desktop. New `clients/universal/test/webInsightsBundle.test.tsx` (no prior test existed for `public/insights.js` at all). |
| `e89d822d` | **Round 3 (owner brief 2026-12-05) — visual/IA redesign completed.** For You grouped into Priority / Actionable / Recommendations / Risks & opportunities / Trends & observations (`src/insights/groups.ts`: first match wins, so each card appears exactly once, derived only from server fields `priority`, `recommended_action.steps`, `recommended_action`, `impact.direction`). Summary tiles equal the section counts, jump to their section, are omitted when only one group exists. History stays one chronological list. Shared `src/insights/InsightList.tsx` replaces the duplicated Desktop/Web list code; real loading and empty states (empty state's Ask Billie button opens the page's one conversation). **Web had two competing chats** (embedded `#ask-billie` + the global widget): `show.html.erb` now omits the embedded chat whenever `Finance::AskBillieGlobal.visible_to?` (same condition as the layout) and `insights.js` opens the widget on arrival with the personalized suggestion as its placeholder (never its value), via the widget's public launcher only — `_ask_billie_widget.html.erb`/`ask-billie-widget.*` remain under a stale claim and were not edited. Bugs found by screenshotting both platforms (headless Chromium, real stylesheets, fixture cards, light/dark, 1200px/390px): Web's active tab and High-priority badge were invisible (`--bw-color-danger`/`--bw-color-on-accent` don't exist in the design tokens; correct names are `--bw-color-negative`/`--bw-color-text-on-accent`); Desktop's Why/Later/Dismiss/feedback/Learning secondary buttons rendered as raw native buttons (`.bw-chat-clear` existed only in Web's `billie.css`). Page no longer a panel wrapping panels; feedback moved into the action row; impact colored by direction; confidence labelled; dead Review/Cancel toggle and unused `confidenceUnavailable` removed. Web's Learning tab headings were never sent by Rails (rendered blank) — fixed; all new strings in all 6 locales. Identical layout CSS block in `insightsPage.css` (Desktop) and `public/insights.css` (Web). Tests: `webInsightsBundle.test.tsx` rewritten (7), `insightCard.test.tsx`, 3 new Rails tests in `insights_controller_test.rb` (widget vs. embedded chat, localized copy payload). |
| `9c932505` | **§4 Developer AI Ledger Access, real authorization boundary** (subagent `claude-e754da8a-ledger`, reviewed). New `services/ai/ledgerAccess.ts`: every device-AI execution carrying ledger-derived data verifies, at `router.ts#execute`, a fresh authenticated `GET /account` with `development_operator: true` (server: `User#developer?`, `BILLIE_ADMIN_OWNER_IDS`, emitted only in Rails development), binds the route and the ledger switch to the account the **server** names, fails closed on no token / offline / network / non-OK / non-operator / other account / switch off, re-checks after every await, 30 s cache keyed by token + session epoch, cleared on every token save/clear; sign-out clears every account's switch and cancels in-flight answers. Caller `requireAdmin`/`isAdmin` removed as authorization inputs (UI hint only). Public Vite build (no `VITE_BILLIE_DEVELOPER_AI`) checked: zero ledger/developer-AI strings. `test/integration/client_api_development_operator_test.rb` pins the server side (allowlist, same-token revocation, absent in production, 401 forged/missing). **Behaviour change:** device-AI classification/rules/document tasks also need operator + switch now (they send ledger-derived data); everyone else falls back to server AI. **Honest limit:** code inside the person's own Dev app can patch client checks — that only exposes their own local ledger; the real boundary is the server's operator answer plus the Dev-only build. |
| `672965b7` | **Round 4 (owner brief 2026-12-05, final integration pass) — forecast consistency.** `CashFlowForecast.canonical` (the Forecast page's primary view: default engine, recurring overlay, loan exclusion, expected collections, learned correction) is what Ask Billie's `billie_forecast` read, BillieCommand `forecast.run` and Next Step quote. The stale `financial_reads.rb` claim was recovered with `admin-release` under the owner's instruction: the file was clean, the session was inactive, and the recovery is logged in `claim-recovery-audit.log`. The test that pins Ask Billie/BillieCommand to the page's engine fails against the old `engine: "linear"` line. Desktop: the entries a recorded loan repayment wrote leave the baseline while an active repayment schedule projects the payment, mirroring `Financing::LoanPayments#forecast_exclusion_ids` (real sql.js book test: 715/day without, 1,095/day with). The local Overview forecast is labelled a device estimate (`Sources#forecastBasis`); the old caption "scheduled bills are shown separately" had been false since `cff8ee19`. |
| `915ced22` | **Ledger Access review.** (1) Scope: the operator check plus ledger switch now cover the conversation tasks (the financial summary). Classification, rules and receipt fields go back to their pre-§6 gates: Dev build, developer switch, per-call destination preview, sensitive filter, config revision. They send only a minimized label and direction, and `9c932505` had widened the requirement to them unintentionally. (2) Revocation: the checks right before the provider call and right before the answer is returned skip the 30 s cache, so a server-side revocation stops the next send and withholds an in-flight answer. The cache now serves only the early refusal. (3) Native boundary: the device-AI Tauri commands exist only with `cfg(all(feature = "developer-ai", target_os = "macos"))` plus the Dev identifier, and never read the ledger themselves. A script inside the Dev webview could call them directly, but it already has the SQL plugin, so the boundary that matters is the server's operator answer plus the Dev-only build. (4) Release scan: the marker patch is prepared for owner review in `docs/handoff/ai-insight-2/RELEASE_SCAN_MARKERS_PATCH.md`; it is verified on real public/Dev builds and the gate itself is not edited. |
| `fbb73ec6` | Cross-platform requirements recorded in the existing platform workstream (`docs/architecture/platform-parity-web-macos-windows-ios-android.md`); the Windows row was corrected from "full" to "CI build only, not runtime-verified". |
| `e4f712e1`, `f11ca848`, `feea4ae5` | Stale committed Web bundles rebuilt from committed source (git-archive method): financial-overview, recurring-bills, categories, insights, budgets, billie-command. `ops/check_bundle_freshness.py` is green at `f11ca848`, and `packages/billie-commands` webBuild passes. `finance_insight_chat_test.rb` now follows the one-conversation page (a real failure on main since `e89d822d`). |
| `cff8ee19` | **Cash-flow forecast unification** — see "Financial data consistency" below. Also `finance_workflow_test.rb` updated to the one-conversation page (global widget, no embedded `#ask-billie`). |

Verified (round 3): `tsc --noEmit` clean (only the pre-existing, other-session `revenueExpense.ts` errors); Vitest AI Insight set 115/115, forecast/overview set 184/185 (the 1 = pre-existing Reports "Export CSV" in `workflow.test.tsx`); Rails insights/insight_cards/locale 79/80 (the 1 = pre-existing untracked `billie_feedback.zh-CN`), forecast suites 131/131 (+1 order-dependent "email already taken" factory collision in `forecast_performance_controller_test.rb` that passes alone, twice), new `forecast_unification_test.rb` 6/6. Broad Rails run (727): every remaining failure/error is `finance_assistant_messages.book_key` or `feedback_reports` missing from the test schema — other sessions' uncommitted migrations / untracked `app/models/feedback/` (incl. both `privacy_data_deletion_test.rb` account-deletion failures); none in files changed here.

## Financial data consistency (spec §10)

**Owner decision (2026-12-05): `Finance::CashFlowForecast` is the canonical forecasting method.** Implemented:

- **What actually diverged** (investigated, not assumed): `OverviewData#forecast` (Dashboard tile, Web + Desktop-online) averaged *every* counted row, so a bill posted from a recurring rule was smoothed into a lower daily slope and never appeared as a step on its due date; it ignored recurring rules entirely, did not exclude loan-repayment split entries (`Financing::LoanPayments#forecast_exclusion_ids`), and never applied the Forecast page's engine, expected collections or learned correction. Transfers were *not* a divergence (`included` already covers only income/expense kinds on both sides); refunds net identically (`expense_kind` includes `refund`); both use `Amounts::Sql::BASIS_AMOUNT`.
- **Shared computation, not a second formula:** new `CashFlowForecast#movements` (projection from a zero baseline; the Dashboard adds the balance its own card shows). Whole single-currency ledger in the reporting currency → literally `#to_h`'s projection (same engine, recurring overlay, loan exclusion, expected collections, learned correction), so the Dashboard tile and the Forecast page cannot disagree. Account slice or one currency of a multi-currency ledger → the same `#to_h` code path over that slice (`ledger` scope + account filter on the recurring overlay), linear engine only, no learned correction/expected collections (both are whole-ledger, reporting-currency calibrations — documented in code). The Dashboard's minimum-evidence threshold (≥3 active days spanning ≥13 days in the last 90) is kept as a display rule only.
- **Real engine bug found and fixed:** a recurring rule on an account with no currency of its own (legacy/imported accounts; manual ones get one on create) was counted as "unvalued" and silently dropped from the Forecast page itself (`account.currency == currency` with `nil`). Now valued in the ledger's currency, as `OverviewData` already read such accounts. Test proven to fail on the old code.
- **Desktop:** the Desktop Overview always uses local sources (`overview/local.ts`), so its forecast was a third copy of the old formula, also used by Next Step and AI context. `overview/model.ts#project` + new `recurringSteps` now mirror the engine's linear method: rows posted from/matched to a rule (`recurring_rule_id`, via the local SQLite driver; `origin === "recurring"` fallback) leave the average, rule occurrences are added on their dates (overdue-unposted folded into today, posted ones already behind `next_on`), income/expense rules plus liquid→loan repayments, other transfers excluded, unknown amounts skipped, estimated/variable at range midpoint. Since `672965b7` the loan split-entry exclusion is mirrored locally. Prophet/Chronos and the learned correction stay server-only, and that is not a gap to close. Desktop books are local SQLite that never reaches the server, the fits need the server ledger, and the correction needs its forecast-snapshot history. So the desktop figure is labelled a device estimate, and the canonical forecast is the website's.
- **Other consumers:** BillieCommand `forecast.run`, Forecast page, scenarios, snapshots already called the engine. `next_step_facts.rb` switched from a hard-coded `engine: "linear"` to the page's default engine. `Ai::FinancialReads#forecast` (Ask Billie's forecast read) used to hard-code `engine: "linear"`; since `672965b7` it reads `CashFlowForecast.canonical`, like BillieCommand and Next Step. Budget's `forecast_end_of_period` is a pace metric (different quantity), Reports has no forecast computation — nothing to unify.
- **Tests:** `test/services/finance/forecast_unification_test.rb` (whole-ledger tile == Forecast page to the cent; posted recurring bill projected once, on its date; account slice; currency slice; no-currency account; threshold) — 5 of 6 fail against the previous code, verified by loading the old files. `clients/universal/test/overviewForecast.test.ts` mirrors the same scenario numbers on Desktop.

Earlier finding still open, not mine: `test/integration/baie_tool_verification/` (untracked, another session) has a real `support.rb` bug (`include Devise::Test::IntegrationHelpers` at module level).

## Owner Decision Queue

1. **Release-scan markers**: apply `docs/handoff/ai-insight-2/RELEASE_SCAN_MARKERS_PATCH.md`, a one-line change to a release gate. It is verified to pass on a public build and catch a Dev build.
2. **Stale `config/baie` claim** (`claude-4f5bc6f7-tools`): `config/baie/tool_contracts.json` is stale on main because of Budget 2.0 / navigation commands (`6433ebde`, `ca34ba1e`), so `Baie::ToolContractsTest` fails. Fixing it means recovering the claim and running `bin/rails baie:tool_contracts`. Not AI Insight work, and recovery wasn't authorized for this path.
3. **Windows / iOS / Android runtime**: see the platform doc. Windows also needs a green CI `test` job before its build even runs.

Recovered this round under the owner's instruction: `app/services/ai/financial_reads.rb` (the former queue item 1).

## Cross-platform (spec §11)

| Platform | Shared source | Real build target | Runtime verified this round |
| --- | --- | --- | --- |
| Web (Rails + `public/insights.js`) | yes | yes (Development :3000 via `ops/dev-update.sh`) | headless Chromium with the real stylesheets and bundle, fixture data; Rails integration tests |
| macOS Dev.app | yes (`pages/Insights.tsx`, same `InsightList`/`InsightCard`) | yes (auto-built on commit) | Vitest + desktop stylesheets rendered in headless Chromium; Dev.app picks up each commit through `ops/dev-update.sh` |
| macOS Stable.app | yes | yes (owner release only) | not touched — no Stable/Production release initiated |
| Windows | yes (Tauri, zero platform-conditional code in AI Insight) | **no** — CI `cargo test` compile check only, no release pipeline (`docs/progress/BUDGET_PLATFORM_PARITY.md`) | not possible |
| iOS / Android | yes at source level | **no** — no `gen/apple`/`gen/android` project, no mobile bundle config, no CI | not possible |

## Status

- [x] §1-§3 card retirement, root-cause catalog fix, Transactions toolbar classification (round 1).
- [x] §4 Developer AI Ledger Access — server-verified at the execution boundary (`9c932505`), scoped to the summary conversations with a fresh check at send/answer (`915ced22`); scan markers await owner (queue 1).
- [x] §6-§7 Ask Billie open by default with the personalized placeholder — Desktop and Web, one conversation per page (`30594bdb`, `e89d822d`).
- [x] §8 Visual/IA redesign — complete (`e89d822d`), screenshot-verified light/dark, desktop/phone, both platforms.
- [x] §9 Feedback SVG icons (`21d1926e`).
- [x] §10 Forecast unification on `CashFlowForecast` (`cff8ee19`), Ask Billie/BillieCommand/Next Step on `.canonical` and the desktop loan exclusion plus device-estimate label (`672965b7`).
- [x] §11 Cross-platform — shared source everywhere; Web + macOS verified; Windows/iOS/Android not buildable (owner/infra).
- [x] Localization — every AI Insight string, both platforms, 6 locales.
- [x] Regression coordination, verified on committed `main` and not just reported:
  - **Full Rails suite** on a git archive of `915ced22` (same `schema.rb` as the working tree): 3514 tests, 4 failures. Two are now fixed:
    - `finance_insight_chat_test.rb` was mine and is fixed in `feea4ae5`.
    - The git_sync_guard font blob failure is an artifact of running in an archive with no `.git`; it passes in the checkout.
  - **Two Rails failures remain**, both other workstreams': `Baie::ToolContractsTest` (Owner Decision Queue 2) and `BudgetEntityRunnerTest` "budget previews…" (BillieCommand budget work; its test has uncommitted edits from `claude-4f5bc6f7-entity`). Both were reported to the release coordinator (`billieweather-a6`).
  - **Working-tree-only Rails errors.** `book_key` and `feedback_reports` (incl. both privacy-deletion tests) are not on main. They come from the inactive `claude-4f5bc6f7-history`/`-feedback` sessions' uncommitted code plus an untracked migration. The same tests pass on the archive (88/88).
  - **Vitest, full suite** (working tree): 3434 passed, 6 failed under load.
    - The previous Reports webBuild ×2, workflow "Export CSV", Budget `budgets.view` ×2 and Billie Credits `getToken` failures are gone.
    - Of the 6, four were timeouts that pass alone (69/69).
    - The billie-command webBuild failure was a real stale bundle on main, rebuilt in `feea4ae5`.
    - The `ocrContract` failure is in OCR Stage F's staged, uncommitted `packages/finance-core` work and passes after it settles. Not edited here.
  - **Bundle freshness**: green after `f11ca848`.
- [x] Release handoff — everything is committed on `main` and flows to Development automatically; no Stable/Production release initiated (owner instruction required).

## Handoff (2026-12-05, final): workstream closed

Development: every AI Insight 2.0 commit (`e89d822d`, `9c932505`, `cff8ee19`, `672965b7`, `915ced22`, `f11ca848`,
`feea4ae5`) is in the deployed Development build `1aacdc32` (Dev.app build 1379, embeds that commit; Web :3000 and
identity :8100 healthy). Production/Stable: not touched by this workstream; the live Production release
`c4034493` predates `672965b7`/`915ced22`.

Handed off to:
- Release workflow: scan-marker patch plus release-relevant behaviour, in the release handoff "Intake from AI Insight
  2.0" section (`92b557c1`).
- Budget: D-7 (budget preview entity-runner test) and D-8 (BAIE `tool_contracts.json`) in `BUDGET_MASTER_TASKS.md` (`1aacdc32`).
- Cross-platform: `docs/architecture/platform-parity-web-macos-windows-ios-android.md` (`fbb73ec6`).

### Known limitations
- The desktop forecast is a device estimate: linear method plus scheduled items plus the loan exclusion. It has no
  Prophet/Chronos, no learned correction and no expected receivable collections, because those are server-only.
- An account or currency slice of the Web Dashboard forecast uses the linear engine. Only the whole single-currency
  ledger equals the Forecast page exactly.
- Ask Billie now quotes the default engine (Prophet for ≥60 days of history). The first forecast read for a user
  can take the time of one Prophet fit; it is then cached for 12 hours under the same key as the page.
- Web's Learning tab and the global widget open path are verified with fixtures and headless Chromium only.

### Test status at handoff (no full re-run after the doc-only commits)
- On committed main (clean archive of `915ced22`): Rails 3514 tests, 4 failures. Two are fixed (`feea4ae5`; the
  font-blob failure is an archive-only artifact). Two remain, Budget D-7/D-8 above.
- Vitest (working tree): the remaining failures are other workstreams' uncommitted work (OCR Stage F staged
  `packages/finance-core`) or timeouts under load that pass alone.
- Working-tree-only Rails errors (`book_key`, `feedback_reports`) come from inactive sessions' uncommitted code; not on main.

### Security considerations
- Developer AI Ledger Access is enforced by the server's `development_operator` answer, which Rails emits only in
  development, plus the Dev-only build and the per-account switch. Code running inside the person's own Dev app can
  patch the client checks; that exposes only their own local ledger, to a provider on their own device.
- Revocation through `BILLIE_ADMIN_OWNER_IDS` takes effect at the next send. The early check may be served from the
  30 s cache; the checks before the send and before the answer always ask the server.
- Classification, rules and receipt fields deliberately do not need Ledger Access. They send a minimized label and
  direction after a per-call destination preview.
- The release scan does not yet look for the ledger-access strings; that is the owner patch above.

### Manual acceptance (owner; agents do no GUI acceptance)
1. Dev.app, AI Insight: For You groups and summary tiles, History, Learning, feedback, the Ask Billie button in the
   empty state. Light and dark, narrow window.
2. Web :3000 `/app/insights`: one conversation only (the global widget), opened with the personalized placeholder.
3. Dev.app Overview forecast: the caption reads as a device estimate. Web Dashboard: the forecast tile equals the
   Forecast page for the whole ledger.
4. Ask Billie (Web): "what is my 30-day forecast" matches `/app/forecast`. Use the mocked or development
   provider; no paid API.
5. Dev.app AI Connections: the ledger conversation is refused while the switch is off or for a non-operator, and
   classification still works with the switch off.
6. Windows, iOS and Android: see the platform doc; none has been run.
