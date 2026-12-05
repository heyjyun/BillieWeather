# Reports 2.0 — progress and integration checklist

Coordinator: `claude-681be306` (session billieweather-50), 2026-12-03 10:52:06 CST – 2026-12-04 ~04:35 CST (moved to the terminal, all claims released). Continued by `claude-db65ad4f` (session billieweather-f5) from 2026-12-04 ~04:50 CST per owner instruction ("Session Takeover and Governance Update"/autonomous execution policy): recovered state from this file, commits and the working tree, confirmed no other session holds Reports claims, and resumed without restarting or duplicating finished work.
Governance: since 2026-12-03 ~14:00 the owner revoked the Acting Engineering Director role; Reports 2.0 coordinates independently. Director records in .git/billie-coordination are historical only.
Architecture and contracts: [docs/architecture/reports-2.md](../architecture/reports-2.md).

## Workstreams (claim label `claude-681be306-<ws>`)

| WS | Scope | Owns (paths) |
| --- | --- | --- |
| coord | contracts, registries, migrations, routes, integration | packages/reporting/src/studio/{definition,facts,registry,validate,index}.ts, registry/*.json, db + SQLite migrations, config/routes/reports_studio.rb |
| B | engine, periods, fact providers, parity | packages/reporting/src/studio/{period,engine,sections,digest}.ts, fixtures/parity, clients/universal/src/reports/localFacts.ts, app/services/finance/reports/{period,fact_provider}.rb |
| C | visualization registry renderers (ECharts) | clients/universal/src/reports/charts/** |
| E | export engine | packages/reporting/src/export/**, public/reports-studio/fonts/** |
| A | studio shell, General Report, Library, report view, web integration | clients/universal/src/reports/{ReportsStudio,GeneralReport,Library}.tsx, src/reports/view/**, src/reports/ui/**, src/reports/i18n/**, src/reports/localBackend.ts, src/pages/Reports.tsx, web/reports*.ts(x), scripts/build-reports.mjs, public/reports-studio.*, Finance::ReportsStudioController, Finance::LedgerReportsController + views |
| D | Report Builder, My Reports, local persistence | clients/universal/src/reports/builder/**, src/reports/my/**, src/reports/localStore.ts |
| F | NL resolver (L0/L1), BAIE L2/L3, commands, learning, desktop sync API | packages/reporting/src/studio/resolve.ts, schema/report-definition.v1.schema.json, app/services/finance/reports/{registry,definition_validator,resolver,learning}.rb, Finance::ReportsAiController, ClientApi::V1::ReportsController, BillieCommand report commands |
| G | layout/visual regression, accessibility, desktop parity | clients/universal/e2e/reports/**, clients/universal/test/reports/layout* |

## Integration checklist

- [x] Rails migration 20261203232000 (41596356) — tables for definitions, snapshots, exports
- [x] SQLite migration 0035 (c96a9571)
- [x] Contracts + registries + validation (5a8ecc32), shared formatter (b86ec283)
- [x] Route contract (b5a8a6b9) + Production flag BILLIE_FEATURE_REPORTS_STUDIO (3bc583af)
- [x] Desktop API controller with auth + session-revocation coverage (6566d7b6; actions 501 until F lands)
- [x] Dependencies (725ae96f): echarts 6.1.0, pdf-lib 1.17.1, @pdf-lib/fontkit 1.1.1 (exact pins)
- [x] Engine + sections + parity fixtures (29b4919a); desktop facts (48847077); local persistence (3e6c3f75)
- [x] Facts: Rails FactProvider + Ruby Period (85f26b6f; exchangeRates audit list 6434ecf2), local facts (48847077)
- [x] Integrity review §19 (6434ecf2): drill-down contributors now list only the entries a row's metrics use (a total_income KPI listed expenses before), `contributors_capped` note over 500, FX basis notes `fx_entries_at_entry_date` / `fx_balances_at_as_of_date` / `fx_rates_listed_as_of_end`; reconciliation test (totals = rows = contributors = CSV/JSON) in packages/reporting/test/studio/integrity.test.ts
- [x] NL modification requests: `refine(definition, text, ctx)` in packages/reporting/src/studio/refine.ts (6cde8b8a), deterministic and multilingual; L0→L3 end to end on fixtures/nl/levels.json (Vitest + web/desktop resolve endpoints with a mocked gateway). Builder wiring: workstream A
- [x] Sync (a69baa07): pull cursor taken before the query and paged (`more`); an edit to a tombstone is rejected unless `restore: true`; tests for revisions, conflicts, tombstones, paging, owner isolation, snapshot immutability.
- [x] Security tests (c0e706b1): route manifest + auth for every web/desktop reports endpoint, CSRF on every web write, body bounds, owner-scoped AI signals; CSV formula starters, export row bound
- [x] Charts: 20 types (bar/bar_horizontal/bar_grouped/bar_stacked/bar_stacked_100/line/area/area_stacked/
  pie/donut/treemap/waterfall/calendar_heatmap/matrix_heatmap/sankey/scatter/radar/table/pivot/kpi),
  compatibility refusals, SSR PNG/SVG export (77790d97; verified against clients/universal/src/reports/charts
  on resume — the doc below was stale, the renderers were already complete)
- [x] Export engine, all 10 formats incl. CJK PDF (b21a92e3, 0edf5732): 196 package tests, structural validation (unzip -t, xmllint, openpyxl, textutil, Quick Look). Not opened in Word/PowerPoint/Keynote. ZIP has no font-licence file yet. UI wiring: Agent A
- [x] Studio shell + General Report + Library + web island + desktop page (728718cd Studio shell,
  f48bdce4 desktop page, bb5b4a5a web mount; b3416eab resolved the one open controller defect, HEAD export green)
- [x] Builder + My Reports + local persistence (060dc855)
- [x] Resolver L0–L3 client (e38c9e62) and server, commentary, learning signals (migration 20261204050000), desktop sync API (3b49d10a)
- [x] BillieCommand report.open command / report deep link (2026-12-04, claude-db65ad4f, ca34ba1e): registry.rb's
  claim by claude-4f5bc6f7 had been released; the one remaining uncommitted line there (a PAGE_MODULES rename,
  `import`/`receipts` → `financial_data_hub`) was already live everywhere else in the codebase, so it rode along
  safely. Implemented all four pieces: (1) `tab` (library|builder|my, enum) and `request` (text ≤ 200) params on
  navigation.open in registry.rb, regenerated packages/billie-commands/schema/capabilities.json; (2) NavigationOpen
  builds `#builder?request=<CGI-escaped>` (tab defaults to builder when request is given) for page "reports";
  (3) desktopController.ts forwards `p.tab`/`p.request` as `reportsTab`/`reportsRequest` through app.navigate,
  CommandCenter.tsx/handlers.ts/App.tsx thread them to a `reportsRequest` remount-key state; (4) ReportsStudio.tsx
  parses `?request=` from the hash, strips it after consuming, and passes `initialRequest` to ReportBuilder, which
  switches to AI mode and runs `buildWithAi` once on mount. Found and fixed a real security-relevant bug along the
  way: the shared `@nlae/core` action registry's implicit `capture: "remainder"` default for text params would have
  let ordinary local-only navigation phrases (no BillieCommand/AI involved) leak trailing free text into
  `reportsRequest`; fixed by giving both new params `capture: "marker"` with sentinel markers no real input can
  contain, verified by a new regression test with real Chinese input proving local-only resolution never populates
  them. Covered by new/updated tests in navigation_open_test.rb (Rails), desktopCommands.test.ts, builder.test.tsx,
  studioShell.test.tsx — all passing; `tsc --noEmit` clean.
- [x] Desktop sync CLIENT (18a0b76f, claude-db65ad4f-sync): `clients/universal/src/reports/sync.ts`
  (`createReportsSync` — `push()`/`pull()`/`sync()`), push/pull against /api/client/v1/reports/sync using the
  local store's `remote_revision`/`synced_at` (0035) and the `settings` table for the pull cursor; a conflict
  (push or pull) overwrites the local row with the server's copy and keeps the losing local edit as a new,
  still-unsynced row — never a silent overwrite either way. Wired once per desktop backend (fire-and-forget,
  never blocks offline use) in localBackend.ts/Reports.tsx. 16 new tests (sync.test.ts), no regressions.
- [x] Sync lifecycle beyond one-time init (2026-12-04, claude-db65ad4f, ca34ba1e): sync already covered account
  isolation, conflict handling, retry-free fire-and-forget safety, and (via backend recreation keyed on
  `useAccount().getToken`) auth changes. Added the two cases that were missing: a resync after every local
  `saveReport`/`deleteReport` (never after snapshot/export operations, which are local history only and never
  sync — unchanged); and a resync when `useAccount().offline` flips back to `false` while the Reports page is
  already mounted (reconnection while sitting on the page, the one case backend-recreation-on-auth-change
  doesn't cover). `ReportsBackend` gained an optional `resync?()`. Tests in studioBackends.test.ts assert the
  exact call-count lifecycle (creation → save → delete → explicit resync = 4 calls) and that snapshot changes
  never trigger a sync.
- [x] Layout/visual regression + a11y (G) (a0794b8d, claude-db65ad4f-g): axe-core a11y suite
  (test/reports/layoutA11y.test.tsx) against the Studio shell and all four tabs, plus a jsdom-structural
  layout suite (test/reports/layoutResponsive.test.tsx, structural snapshot committed — not pixel screenshots;
  see the file header for why real visual-regression baselines were judged out of scope here: no pixel-diff
  tooling in the repo, and font rendering differs across this project's two Macs). Found and fixed a real bug:
  Library.tsx/MyReports.tsx/ReportBuilder.tsx/Inspector.tsx each had a heading-order gap (`<h3>` directly under
  the Studio shell's `<h1>` with no `<h2>` in between); the first two were fixed by the subagent, the latter
  two by the coordinator once released from claim (a4a81512), since they were claimed at the time.
- [x] Full regression: `vitest run` across `packages/reporting/test` + `clients/universal/test/reports`
  (the Rails and desktop-native suites are untouched by this session's changes, so not rerun); `tsc --noEmit`
  clean. See "Session resume" below for the exact runs and the pre-existing flaky-under-load tests found
  (none in a file this session touched). Development deploy verified green at 7074a132/18a0b76f/a0794b8d via
  `ops/dev-update.sh status` (confirmed independently by a peer session whose own commit was queued behind
  this session's build).

## Master task list (owner spec §1–§25)

| § | Requirement | Owner | Status |
| --- | --- | --- | --- |
| 0 | Scheduled start 10:52 CST | coord | done (10:52:06) |
| 1 | Product boundaries; three experiences on one infrastructure | all | contracts done |
| 2 | Audit + governance | coord | done (audit in docs/architecture/reports-2.md) |
| 3 | Parallel workstreams A–G | coord | running (A–F); G after UI |
| 4 | Four tabs, General Report default | A | done (728718cd Studio shell, f48bdce4 desktop, bb5b4a5a web) |
| 5 | General Report toolbar, sections, prefs, direct download, no LLM needed | A + B + E | done |
| 6 | Report Library (22 templates, adaptive, search incl. NL) | A + F | done (registry + UI) |
| 7 | Report Builder manual + AI, blocks, a11y, preview | D | done (060dc855); a11y automated: axe-core in jsdom (layoutA11y.test.tsx) and, since 2026-12-05, in the real browser on every tab incl. a Build-with-AI result (reports-web-smoke.mjs) |
| 8 | 20 visualizations, compatibility, per-chart export | C | done (77790d97: all 20 types, compatibility refusals, SSR PNG/SVG) |
| 9 | Metric/Dimension registries, granularity, no double counting | coord + B | done |
| 10 | Library-first L0–L3 | F | resolver + server L2/L3 done; refine() for modification requests done (6cde8b8a); cross-platform L0→L3 test done; Builder wiring of refine done (7fc4e004) |
| 11 | Shared registries | coord | done |
| 12 | BAIE integration, no hardcoded models, mocks in tests | F | done (re-verified 2026-12-04): resolver.rb/commentary.rb only ever call `Ai::Gateway`/`Ai::Router.available?` with a symbolic `Ai::Tasks::COMMAND`/`INSIGHTS` task, never a model id; both bound tokens/timeout; resolver_test.rb/learning_test.rb mock the gateway (`FakeGateway`), no provider ever contacted |
| 13 | Versioned definition + validation/security | coord + F | TS + Ruby validator parity on fixtures/validation done; security tests c0e706b1 |
| 14 | Learning loop, 4 scopes | F | done (re-verified 2026-12-04): app/services/finance/reports/learning.rb implements all four scopes — system templates (Registry), personal templates, learned personal templates (explicit approval + `LEARN_AFTER` recurrence by fingerprint, never raw text), and global candidates (intentionally off per the 2026-12-03 owner decision, `global_candidates_enabled?` the one switch); covered by learning_test.rb |
| 15 | My Reports, live vs snapshot | D | done (060dc855) |
| 16 | Export engine, 10 formats, CJK PDF | E | done (b21a92e3, 0edf5732, 6f17bb75) |
| 17 | UI/UX standards | A + C + D | in progress |
| 18 | Automated layout + visual regression | G | done 2026-12-04 (a0794b8d): axe-core a11y + jsdom-structural layout; extended 2026-12-04 (e28b6d04) with a real headless-Chromium responsive smoke test (`reports-web-smoke.mjs`) covering the actual `@media` breakpoint and live rendering; no pixel-diff screenshot baselines (no tooling in the repo for that, see checklist above) |
| 19 | Financial data integrity | B | engine/sections/localFacts/FactProvider reviewed; fixes + integrity tests 6434ecf2; UI i18n note-key/param mismatches (balances_as_of, rows_limited) and the missing fx_*/contributors_capped translations fixed 2026-12-04 (all 6 locales) |
| 20 | Cross-platform parity + sync | A + D + F + G | server sync tested (a69baa07); desktop sync client + full lifecycle (resync on local change, reconnection, auth change) done 2026-12-04 (18a0b76f, ca34ba1e); layout parity structural tests done 2026-12-04 (a0794b8d); BillieCommand report.open deep link done 2026-12-04 (ca34ba1e); real-vs-structural cross-platform runtime verification answered app-wide by docs/architecture/platform-parity-web-macos-windows-ios-android.md (cbbc7908): Web/macOS/Windows CI-verified running, Reports included; iOS/Android never built as a running app at all, owner-only blocker (signing, mobile Tauri project, device/sim infra), not attemptable here |
| 21 | Performance + cost | all | done (re-verified 2026-12-04, not just designed): clients/universal/src/reports/useReport.ts has a real per-backend, per-window LRU facts cache (`MAX_WINDOWS`) and a `dataKey` that excludes visualization/title so switching chart type never recomputes facts (asserted by a test); cost is bounded by library-first resolution (L0/L1 client-side keyword/registry match before any AI call, per docs/architecture/reports-2.md), and by resolver.rb/commentary.rb's fixed `max_output_tokens`/`timeout` and reliance on the shared Ai::Router's existing metering — no separate Reports-specific metering needed |
| 22 | Testing | all | ongoing |
| 23 | Integration + release | coord | pending; Production needs an explicit owner instruction |
| 24 | Definition of done | coord | pending |
| 25 | Final delivery report | coord | pending |

## Owner decisions recorded

- 2026-12-03 (second takeover instruction): Development implementation, integration, testing and Development deployment are authorized without further approval. Production activation and Stable desktop distribution stay disabled until explicitly authorized. Cross-user learning and cross-user template promotion stay disabled; built-in templates, personal templates, My Reports and per-user learning proceed.

## Usage-limit recovery

When a workstream agent stops on a usage limit, its on-disk work is kept (uncommitted files stay claimed under `claude-681be306`). The coordinator schedules an in-session one-shot resume (CronCreate) for just after the reported reset time; it resumes each stopped agent with SendMessage. Limitation: the in-session timer only fires while this Claude Code session is open and idle.

## Pending owner decisions

1. Production enablement of Reports 2.0 (set BILLIE_FEATURE_REPORTS_STUDIO=1 and deploy) and any Stable desktop release: need an explicit owner instruction (AUTHORIZED_OPERATIONS.md). Until then Reports 2.0 stays Development-only.
2. Global template promotion across users stays off while BILLIE_COMMAND_CROSS_USER_LEARNING is intentionally off.
3. ~~Ask Billie report routing~~ resolved 2026-12-05 (975e6fba) under the owner's admin-release instruction.
4. ~~Stale Reports bundle / unowned lazy-loading edits~~ resolved 2026-12-05 (6d3be8b0, 79119363).

## Execution architecture (2026-12-04)

Lean: this coordinator session plus at most two temporary agents. Agent A = UI and product integration (resumed from saved progress); Agent B = functional verification and remaining server integration. The completed export agent was not restarted.

## Coordination notes

- 2026-12-04 01:10: migration timestamp collision avoided. claude-fc42ea16 (Cash Flow) has an uncommitted
  20261204040000_create_finance_forecast_assumptions.rb; Reports' signals migration was renamed to 20261204050000
  before commit (3b49d10a). Their uncommitted db/schema.rb in the tree was restored with the Reports table merged
  in, so their next commit keeps it.
- Pre-existing on HEAD, not Reports: test/integration/session_revocation_test.rb "every client API route is covered"
  fails for 11 receivables client-API routes (receivable_invoices payment/write_off/promise/hold,
  receivable_prediction_feedbacks, receivable_match_candidates) — owner of Receivables Intelligence 2.0 to add them.

## Recovery checkpoint (2026-12-04 ~04:35 CST, owner moving the session to the terminal)

In flight when the session moved: Agent A (UI and product integration) and Agent B (verification and
remaining server work), both under claim label `claude-681be306`. Their partial work is on disk in the
working tree (uncommitted Reports files are listed by `git status`; all are claimed by claude-681be306).
On resume:
1. `git log --oneline --grep "Reports 2.0\|reporting:"` and `git status` show what landed.
2. Agent A scope: src/reports/**, test/reports/**, web/reports*, scripts/build-reports.mjs, public/reports-studio.*,
   ledger_reports controller/views, reports_studio_controller.rb, reports_studio_test.rb, studio/resolve.ts (uncommitted change).
3. Agent B scope: app/services/finance/reports/{period,fact_provider}.rb (+ tests; 2 failing), calculation-integrity and
   NL/sync/security verification, optional studio/refine.ts, Ask Billie deep link.
4. Then: headless layout/responsive tests, full regression, Development deployment check (`ops/dev-update.sh status`),
   Chinese final report.
- 2026-12-04 (Agent B verification): open defects in workstream A paths, not fixed here:
  (1) resolved: Finance::ReportsStudioController landed in bb5b4a5a; all 129 Reports Rails tests pass on a HEAD export (7f47e1c5);
  (2) i18n templates use params the engine does not send: `balances_as_of` uses {date} (engine sends `on`), `rows_limited` uses {count}
  (engine sends `shown`/`total`), so the UI shows the literal placeholder; the new note keys (fx_entries_at_entry_date,
  fx_balances_at_as_of_date, fx_rates_listed_as_of_end, contributors_capped) need translations (they fall back to humanized keys);
  (3) resolve.ts: Japanese 前四半期 ("last quarter") is consumed by the top-N regex (前 + 四 → top 4) and falls to Level 2;
  (4) ReportBuilder.buildWithAi escalates every client outcome below "sufficient", including an explicit Level 3 (unsupported
  capability), to the server BAIE call; (5) block-scope JSON export (exportBlock "json") keeps `contributors` ids while the report-scope
  JSON strips them.

## Session resume (2026-12-04 ~04:50 CST, `claude-db65ad4f`)

Recovered state from this file, `git log --oneline --grep "Reports 2.0\|reporting:"` and `git status`; confirmed
`claude-681be306` released all claims (so it had stopped writing) and no other active session claims any Reports
path (checked `.git/billie-coordination/claims.tsv`). Continuing without restarting or re-auditing what the commit
log already shows done.

Fixed the four open defects Agent B recorded above (all verified still present before fixing, all covered by an
existing or new automated test, all paths claimed under `claude-db65ad4f` before editing):
- (2) i18n placeholder/param mismatches: `balances_as_of` now uses `{on}` and `rows_limited` now uses `{shown}`/
  `{total}` in all 6 locales (clients/universal/src/reports/i18n/reports.json), matching what engine.ts actually
  sends; added translations for `fx_entries_at_entry_date`, `fx_balances_at_as_of_date`, `fx_rates_listed_as_of_end`,
  `contributors_capped` in all 6 locales (previously only in the English-language source comments/engine, falling
  back to humanized keys in the UI).
- (3) packages/reporting/src/studio/resolve.ts: the CJK top-N regex now has a `(?!半期)` negative lookahead so
  "前四半期" ("last quarter") is left for the quarter lexicon term instead of being read as "top 4".
- (4) clients/universal/src/reports/builder/ReportBuilder.tsx buildWithAi: an explicit Level 3 outcome from the
  client resolver (unsupported capability, unavailable data, not a report request) is now a final answer, not
  escalated to the server BAIE call — only Level 2 (or no client resolver) escalates.
- (5) packages/reporting/src/export/index.ts exportBlock("json") now strips `contributors` ids the same way
  reportJson/publicResult does, for a single dataset, a whole section, or a plain block dataset.

Added `packages/reporting/test/export/text-formats.test.ts` coverage for (5) (block/dataset/section-scope JSON all
stripped) and re-ran the export/resolve/refine/builder Vitest suites after the fixes — all green.

Ran the full `packages/reporting/test` + `clients/universal/test/reports` suite three times (with the machine under
heavy concurrent load from ~8 other active Claude sessions in this repo). Each run reported a different 4-7 test
subset failing in `builder.test.tsx`/`generalReport.test.tsx`/`library.test.tsx`/`studioShell.test.tsx`, always as a
`waitFor`/`findBy*` timeout or a `vi.fn()` not-yet-called assertion, never the same test twice, never in a file this
session edited. Re-ran several of the flagged tests alone (no sibling files) and every one passed in well under its
timeout (e.g. `studioShell.test.tsx`'s "opens the General Report in the Builder" in 95ms). Conclusion: parallel
test-runner contention under system load, not a regression from this session's changes — worth re-running once the
machine is quieter, but not worth chasing further here.

Then re-verified the checklist and master task list against the actual commit log (several items had landed
since the recovery checkpoint but the checkboxes above were not updated): charts (20 types, §8), Studio shell,
Report Builder/My Reports, and the export engine are done; updated the status table accordingly.

Remaining real gaps, each delegated to a temporary subagent under this coordinator (see "Execution architecture"
above for the lean-team convention): desktop Reports sync client (`claude-db65ad4f-sync`) and layout/visual
regression + a11y (`claude-db65ad4f-g`, §18). BillieCommand report.open deep link stays deferred — its files
(registry.rb, navigation_open.rb) carry live uncommitted work from an unrelated session (claude-4f5bc6f7).

## Resumed again (2026-12-04 ~14:00 CST, `claude-db65ad4f`, owner instruction re-scoping remaining gaps)

registry.rb/navigation_open.rb's claim by claude-4f5bc6f7 had been released since the note above was written;
completed the report.open deep link and the sync-lifecycle gaps (both detailed in the checklist entries above,
commit ca34ba1e). Full `tsc --noEmit` clean (aside from an unrelated, actively-claimed-by-another-session error
in BudgetsHome.tsx) and `npx vitest run test/reports test/commands` (241/241) plus the targeted Rails suites
(navigation_open_test.rb, fixed_asset_commands_test.rb) all green before commit. Development's auto-build for
this commit hit a pre-existing, unrelated TS build failure in AskBilliePanel.tsx/billie-response.mjs (owned by
`claude-4f5bc6f7-history`, already re-claimed by `claude-e754da8a` to fix) — not caused by, or in, any file this
session touched; Development deploy for ca34ba1e could not be confirmed green as a result and should be
re-checked via `ops/dev-update.sh status` once that unrelated build is fixed and a new commit retriggers it.

Item 3 of the owner's resume instruction (BAIE integration/learning-loop/performance/cost) turned out already
complete, not in progress: re-read app/services/finance/reports/{resolver,learning,commentary}.rb and their
tests end to end and found the master task list's "in progress" marks on §12/§14/§21 stale — no hardcoded
models (symbolic `Ai::Tasks::COMMAND`/`INSIGHTS` via the shared Gateway/Router only), gateway fully mocked in
resolver_test.rb/learning_test.rb, all 4 learning scopes implemented and tested, and the facts cache in
useReport.ts is a real per-window LRU (not just "designed" as the old status said), with `dataKey` already
proven to skip recompute on a pure visualization change. Updated the table in place rather than re-implementing
anything. §17 (UI/UX standards, owned by A+C+D, not part of item 3's BAIE/learning/perf/cost scope) was left
untouched.

Item 5 (real browser-based responsive verification) found a genuine, previously-undetected production gap:
`scripts/build-reports.mjs` had never been committed, and the `public/reports-studio.js`/`.css` bundle it
produces — required by `app/views/finance/ledger_reports/show.html.erb` since bb5b4a5a — had never been built
or committed either, so Web's `/app/reports` has been silently broken (missing script/stylesheet) since the
web mount landed; neither the jsdom suites nor the Rails integration tests can catch a missing static asset.
Found while writing and running `clients/universal/scripts/reports-web-smoke.mjs`, a real headless-Chromium
smoke test against a disposable local Rails test-env server (own scratch database, `TEST_ENV_NUMBER`-suffixed,
dropped after the run; no shared/Production resources touched) — this project's established playwright-core
pattern (see `overview-web-smoke.mjs`), the first thing to actually load Reports in a browser. Fixed by running
the build and committing its output plus the build script itself (e28b6d04). The smoke test, now committed and
rerunnable, also proved real things jsdom cannot: the `reports.css` `@media (max-width: 760px)` grid collapse
actually fires in a real layout engine across 1440→360px with no horizontal scroll, and General
Report/Library/Builder all render live data from a real Rails backend. Not wired into CI/a package.json script
(matching every other `*-smoke.mjs` in this repo, which are run manually per their own QA docs) — reproduce
with the commands in this entry's commit message or by re-reading this file section.

Item 4 (real cross-platform runtime verification vs. shared-code/structural) is already answered at the
whole-app level, not Reports-specific, by [docs/architecture/platform-parity-web-macos-windows-ios-android.md](../architecture/platform-parity-web-macos-windows-ios-android.md)
(committed cbbc7908, same day): Web/macOS/Windows are CI-verified running builds (Reports 2.0 included, listed
by name in its parity matrix as "full (CI-verified for web/macOS/Windows)"); iOS/Android have **never been
built as a running app at all** — `src-tauri/gen/` has no `android`/`apple` project on disk, mobile CI is a
manual opt-in that has never run as part of normal CI, and no Apple signing team is configured — so no amount
of source-level Reports work can produce "actual runtime verification" there. That document names this
correctly as an owner-only blocker (signing credentials, committing real mobile Tauri projects, device/simulator
infra this environment doesn't have — confirmed here too: no `xcrun simctl`, no `adb`/`emulator` on this
machine), not something to attempt. Nothing further to do for Reports specifically beyond what that survey
already states.

Development: the unrelated AskBilliePanel.tsx build failure was fixed by its owning session; `ops/dev-update.sh
status` now shows a clean deploy a few commits behind this session's e28b6d04 (the fix above was committed
right after), expected to catch up on its own via the commit-triggered build.

Still outstanding from the owner's resume instruction, not started this session: (6) a from-scratch flaky-test
re-investigation beyond what this session's own changed files needed.

## Resumed a third time (2026-12-05, `claude-db65ad4f`, owner instruction re-scoping remaining gaps again)

Item 1 (confirm Development actually runs the latest Reports commits, not just a queued build): verified via
`ops/dev-update.sh status` — `committed main` and `deployed` are both `8372dbbf...` and `Dev.app` reports
"embeds deployed commit: yes"; `ca34ba1e`..`8e1aa2b1` (this workstream's last session's five commits) are all
ancestors of that deployed commit (`git merge-base --is-ancestor`, checked individually). Not just queued:
actually running.

Item 2 (wire the Reports web bundle into the existing build/verification pipeline): added `public/reports-studio.*`
to `ops/check_bundle_freshness.py` (the gate already used for `public/budgets.js` etc., run by the existing
`.github/workflows/_bundle_freshness.yml` job, unconditional on every CI run). Since Reports' output is a whole
directory tree with content-hashed chunk names rather than one named file, added a `snapshot_reports_bundle()`
that diffs every file under `public/reports-studio.js`/`.css`/`public/reports-studio/` rather than a single path.

Running it turned up a real, pre-existing problem, not caused by this session: rebuilding `public/reports-studio.*`
from a **clean** `git archive HEAD` (not the live working tree) throws inside build-reports.mjs's own guard —
"lazy dependencies reached the initial load: echarts, zrender, @pdf-lib, pdf-lib" — meaning the committed bundle
does not match a clean build of committed source at all, and committed source itself cannot currently produce a
passing build. Root cause: `clients/universal/src/reports/deps.ts`/`download.ts` (committed) still re-export the
chart SSR renderer from the `./charts` index, which pulls ECharts into the initial bundle; there is an
uncommitted, in-progress fix for exactly this on disk (restructuring deps.ts to import `ReportChart`/
`ChartDataTable` directly and lazy-load the renderer via a new `loadChartRenderer()`) in deps.ts, download.ts,
and packages/reporting/src/index.ts. Owner unknown: asked `billieweather-a6` (the only other session that
looked plausible) and it confirmed none of its workstreams touch Reports and there is no claim on file for
these 3 paths either — whoever is doing this restructure did not claim first. Left the files untouched
either way (AGENTS.md "assume uncommitted changes you did not make belong to someone else") and will pick it
back up if it is still unclaimed and uncommitted next time this workstream resumes.

This also means the `public/reports-studio.*` bundle this session committed earlier today (e28b6d04) does not
actually match clean committed source either — confirmed by running the same check against that commit directly
(`python3 ops/check_bundle_freshness.py e28b6d04`, same failure). It was almost certainly built against a working
tree that already had the other session's uncommitted lazy-loading fix present at build time, rather than a clean
`git archive` snapshot as AGENTS.md's testing section calls for. Not a functional break — the real-browser smoke
test it was verified with still passed, because the Studio works correctly either way, it is only the amount of
code reaching the initial page load that's wrong (ECharts/pdf-lib bundled eagerly instead of lazily) — but the
"Development deploy verified green" / clean-bundle claims in that entry should be read with this caveat until the
bundle is rebuilt from clean source and this check goes green. No fix attempted here beyond the gate itself, since
the real fix belongs to `billieweather-a6`'s in-flight work, not a from-scratch reimplementation of it.

Item 4 (verify the actual Ask Billie NL → Report Builder flow, including local rules prematurely consuming a
report request): **confirmed a real, reproducible bug, BLOCKED on a stale cross-session claim, not fixed here.**

Traced the full pipeline (`BillieCommand::Gateway#route`): the unified Intent Router (`intelligence/intent_router.rb`)
and `AnswerPlanner` correctly let report-phrased text through (neither "build"/"generate"/"a report of" trips the
ACTION or QUESTION regexes, and `AnswerPlanner.step` only answers account/net-worth/debt questions) — so the
concern is not in those two files. The actual interception is in **System One's server-side rule engine**
(`config/billie_command/seed_rules.yml`'s `spending_query`/`income_query` rules): `any_keywords` matches on the
bare presence of "spending"/"expenses"/"income" etc. with no `none_keywords` guard for "report"/"报告"/"报表",
so it fires before the request can ever reach System 2 (BAIE), where the `navigation.open` tool (tab/request,
ca34ba1e) actually lives.

Verified empirically, not just by reading the regexes: a scratch Minitest file (same pattern as
`test/services/billie_command/system_one_test.rb`'s `NO_AI = ->(_u,_c) { raise }"` interpreter double, written,
run, and deleted — never committed) ran 7 phrases through a real `BillieCommand::Gateway#interpret` with a real
user and System 1 enabled, and NO_AI wired to raise the instant System 2 would be invoked. Every single explicit
report-generation phrase was answered locally by `spending.query`/`income.query` and never escalated:
```
"show me a report of my spending by category"   => {route: "system1_server", intent: "spending.query", ...}
"build me a report of my spending by category"  => {route: "system1_server", intent: "spending.query", ...}
"generate a report of my income this year"      => {route: "system1_server", intent: "income.query", ...}
"create a spending report for last month"       => {route: "system1_server", intent: "spending.query", ...}
"I want a report showing my spending trends"    => {route: "system1_server", intent: "spending.query", ...}
```
Impact: today, nobody can reach the Report Builder's AI flow by asking Ask Billie in plain language for "a
report" of anything spending- or income-related — they silently get a bare number/table answer instead, with no
error or sign anything went wrong (the correct-looking but wrong-feature answer is the worst kind of silent
failure here). The fix is narrow and does not touch Reports' own code: add `none_keywords: ["report", "报告",
"报表", "报告表"]` (or similar) to the `spending_query`/`income_query` rules (and check `budget_query`/
`recurring_query`/`fixed_asset_query`/`category_query`/`transaction_query` for the same gap) in
`config/billie_command/seed_rules.yml`.

**Not fixed here**: every file on the fix path — `config/billie_command/seed_rules.yml`, every
`app/services/billie_command/system_one/*.rb`, and `app/services/billie_command/gateway.rb` — is claimed by
`claude-4f5bc6f7-nlp`/`claude-4f5bc6f7-memory` (`.git/billie-coordination/claims.tsv`, claimed 2026-12-03, ~2
days stale; that coordinator is not in this machine's current `ListAgents` listing). `ops/main-commit.sh
admin-release` could mechanically recover a claim this old, but its own usage note is explicit: "Only use this
under an explicit owner instruction to recover a specific stale claim — it does not ask for confirmation
itself." No such instruction was given this session, so this is left as a documented, reproducible, BLOCKED BY
OWNER ACTION finding rather than worked around (e.g. by duplicating the fix client-side) or forced through.

Item 3 (harden the Reports sync lifecycle): `clients/universal/src/reports/sync.ts` already had conflict
handling, tombstones, pagination, and account isolation via backend-instance recreation on auth change (see the
2026-12-04 entries above); hardened the remaining gaps:
- **Serialized execution**: `push()`/`pull()`/`sync()` now share one execution queue — a call never starts
  reading/writing local rows until every call ahead of it (from any of the three methods) has finished, so an
  overlapping save-triggered resync and a reconnect-triggered resync (or two `sync()` calls firing moments apart)
  never race on the same rows. New test proves two concurrent `sync()` calls never overlap in-flight.
- **Bounded retry with backoff**: a failed push/pull round (the only way it can fail while signed in: a real
  network/API error) now retries with a backoff schedule (`retryDelaysMs`, default `[1000, 4000, 10000]`, test-
  injectable) before giving up and propagating the error — previously a transient failure just sat there until
  the next externally-triggered resync. `cancel()` stops a pending retry immediately (for a backend about to be
  discarded) rather than making the caller wait out the full backoff.
- **Account-switch isolation**: already correct structurally — `store` itself is per-account (useFinance.tsx only
  ever opens a database this account owns; see `decide()`/`resolveDatabase()`), and `Reports.tsx` recreates the
  whole backend (a new `sync` instance over the new store) on every `getToken` identity change — but a stale
  retry loop from the *old* backend instance had nowhere to be told to stop. Added `ReportsBackend.dispose?()`
  (→ `sync.cancel()`) and a cleanup effect in Reports.tsx so the old instance's retry loop always stops before
  the new one's first sync runs, never two retry loops live over what could be the same local database file.
- **Refresh of visible data after sync**: My Reports' list (`listReports`/`listSnapshots`/`listExports`) only
  ever refetched on mount — a background sync that pulled in a changed/new report while the tab sat open never
  updated it. Added `ReportsBackend.onDataChanged?()` (sync.ts: fires only when a round actually applied a pull
  change or resolved a push conflict, never on a no-op round) and subscribed My Reports' `refresh()` to it.
- Covered by 5 new tests in `sync.test.ts` (serialization, retry-then-succeed, retry-exhausted-then-throw,
  `cancel()`, `onDataChanged` incl. unsubscribe) plus the existing 16; `tsc --noEmit` clean; full
  `clients/universal/test/reports` suite (208 tests) green.

Item 5 (complete the remaining Report Builder NL refinement wiring): `packages/reporting/src/studio/refine.ts`
(6cde8b8a, 2026-12-04) was fully implemented, multilingual, and tested end to end against its own fixtures, but
**never called from anywhere in the product** — confirmed by grep (only its own test file referenced it) before
touching anything. The master task list's §10 "Builder wiring of refine() pending (A)" was accurate, not stale.

Wired it into `ReportBuilder.buildWithAi`: when a definition is already loaded (editing, not starting fresh),
the typed AI-panel text now tries `studio.refine(definition, text, {..., blockId: selected})` first — a
deterministic, local modification of THAT definition ("make this a pie chart", "only last quarter", "add
income") — before falling back to `resolve()`/server AI, which treat the text as naming an unrelated report.
`refine()` already delegates to `resolve()` internally when the text names a whole different template, so this
never blocks starting over; only its own "not a refinement I understood" (level 2) or no-current-definition
falls through to the existing resolve()/AI path unchanged. A successful refinement applies via the same `change()`
path as any manual edit (keeps the loaded report's `saved` binding and revision, so Save still updates the SAME
report instead of forking an unsaved draft); `AiState` gained a `refinement` flag so `discardAi()` undoes it
exactly (`setDefinition(ai.previous)`) instead of resetting `saved`/the dirty flag the way discarding a *fresh*
AI/template result correctly does.

`packages/reporting/src/studio/index.ts` now re-exports `refine`/`RefineContext` (it exported neither before);
`resolve` stays wired through `clients/universal/src/reports/deps.ts` only, by that file's existing convention —
not changed to match, purely because deps.ts has the unrelated, unclaimed, in-progress edit noted under item 2
above, and this avoids touching it. Noted as a loose end worth tidying once deps.ts is free again.

3 new tests in `builder.test.tsx` (refine succeeds and keeps the saved binding — verified by saving and
confirming the same uuid/incremented revision, not a second row; discarding a refinement restores the exact
original content; refine returns "not understood" and the existing Level 2 AI fallback still runs) plus the
existing 20; `tsc --noEmit` clean; full `clients/universal/test/reports` (211 tests) and `packages/reporting/test`
(224 tests) green.

Item 6 (native regression + automate the browser smoke test):
- Native: `cargo test` in clients/universal/src-tauri — 68 passed, 0 failed (no Reports-specific Rust code;
  migration 0035 is applied by the generic runner those tests cover).
- Rails Reports set (test/services/finance/reports, reports_studio_test.rb, navigation_open_test.rb,
  report_definition_test.rb, finance_report_export_test.rb): 130 tests, 0 failures, 1 error not caused by
  Reports — `report_definition_test.rb`'s `@user.destroy!` cascades into `Feedback::Report`, whose
  `app/models/feedback/` directory is entirely untracked (someone's uncommitted work) and whose
  `feedback_reports` table is not in db/schema.rb. Belongs to the feedback workstream; left alone.
- TS: clients/universal/test/reports 211/211, packages/reporting/test 224/224.
- Browser smoke, now one command: `clients/universal/scripts/reports-web-smoke.sh [<commit>]`. It follows the
  existing `docs/qa/ocr/scripts/run-acceptance.sh` pattern: a git-archive export of committed code (never the
  working tree, which is exactly how e28b6d04's bundle got contaminated), node_modules and the gitignored
  app/assets/builds reused from the checkout, its own `TEST_ENV_NUMBER=_rsmoke<pid>` database (created,
  seeded with one synthetic user and 6 months of synthetic ledger rows, dropped), a Rails test server on a
  random free loopback port, headless Chromium, and full teardown on exit. Passed against c8f12a73; verified
  afterwards that no server process, export directory or `rsmoke` database was left behind. This also adds
  the "Browser smoke" commands that reports-web-smoke.mjs's header promised but REPORTS_2.md never had.
  Not wired into GitHub CI: no other `*-smoke.mjs` is, CI has no Postgres+Rails-server+Chromium job to hang
  it on, and building one is new CI infrastructure nobody asked for.

Item 7 (mobile / platform parity): nothing duplicated. docs/architecture/platform-parity-web-macos-windows-ios-android.md
(cbbc7908) remains the authoritative cross-platform record: Web/macOS/Windows CI-verified, iOS/Android never
built as a running app (owner-only: signing, committed mobile Tauri projects, device/simulator infra). Reports
adds no mobile-specific code; the shared Studio and the desktop sync client run unchanged wherever the
universal client eventually ships.

Not done (separate, larger enhancement, not requested by "complete the wiring"): Level 2 from `refine()` currently
falls back to the *same* `generateDefinition` call `buildWithAi` already made for a fresh build — plain text, no
knowledge of the definition being edited. Richer context-aware server-side refinement (sending the current
definition alongside the text so BAIE can target THAT report) would need a `generateDefinition` contract change
across web/local backends; not attempted here to avoid scope creep into unrequested backend-contract work.

## Closed out (2026-12-05, `claude-db65ad4f`, owner instruction: recover stale claims, adopt unowned edits)

- Claims: `admin-release`d only the stale `claude-4f5bc6f7-nlp`/`-memory` paths this needed (seed_rules.yml,
  quickEntry.ts/test, system_one_paraphrase_families_test.rb, gateway.rb; session not live, files clean,
  untouched since 2026-12-03; logged in claim-recovery-audit.log). seed_rules.yml and quickEntry.ts ended up
  unchanged.
- Ask Billie → Report Builder (975e6fba): a deterministic matcher (report noun + creation cue, no negation;
  en/zh-Hans/zh-Hant/ja/ko/es) runs before the intent router/System One on the server (rule `report_request`,
  never System 2) and before the local engine on desktop (no server call), emitting navigation.open
  reports/builder/request. Desktop had the same bug in its own engine ("show me a spending report" →
  transactions.find, "给我做一份…支出报告" → finance.spending). One shared corpus
  (test/fixtures/files/billie_command/report_requests.json) holds both matchers; plain navigation and ordinary
  questions keep their rules. The Web deep link is verified in a real browser (smoke, Level 0/1, no AI).
- Lazy loading + bundle (6d3be8b0, 79119363): adopted the unclaimed deps.ts/download.ts/reporting index edits
  (ECharts SSR renderer loaded on first chart export; eager `exporters` re-export dropped); bundle rebuilt
  from a clean archive; check_bundle_freshness.py now fails when the Reports bundle is missing entirely (keyed
  on build-reports.mjs, not on the bundle's presence).
- Sync (3753358d): an edit or delete made while a push is in flight is never marked synced; a pull never
  overwrites an unpushed local edit when the server hasn't moved; conflict copies keep the latest content;
  every answer is discarded if the account changed, the user signed out, or the instance was cancelled while
  it was in flight (`account_changed`, not retried). 8 tests, all failing on the previous sync.ts.
- Desktop workflow test followed the Studio page (b80f2f6d).
- Browser smoke is now CI: `.github/workflows/_reports_smoke.yml` (both pipelines) runs
  reports-web-smoke.sh, now also axe-core in the real browser on every tab and the Ask Billie deep link.
  Locally verified; the CI job itself first runs on the next owner-authorized push.
- Known, not Reports: budget_entity_runner_test "budget previews distinguish missing categories…" fails at
  HEAD (that test file has another session's uncommitted edits); workflow.test.tsx exceeds the 10 s default
  only under heavy machine load (it passes in ~6 s otherwise).
