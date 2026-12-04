# Reports 2.0 — progress and integration checklist

Coordinator: `claude-681be306` (session billieweather-50). Start: 2026-12-03 10:52:06 CST.
Governance: since 2026-12-03 ~14:00 the owner revoked the Acting Engineering Director role; this session coordinates Reports 2.0 independently (owner instruction "Session Takeover and Governance Update"). Director records in .git/billie-coordination are historical only.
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
- [x] Sync (a69baa07): pull cursor taken before the query and paged (`more`); an edit to a tombstone is rejected unless `restore: true`; tests for revisions, conflicts, tombstones, paging, owner isolation, snapshot immutability. Desktop sync CLIENT is not implemented yet (nothing in clients/universal calls /api/client/v1/reports/sync)
- [x] Security tests (c0e706b1): route manifest + auth for every web/desktop reports endpoint, CSRF on every web write, body bounds, owner-scoped AI signals; CSV formula starters, export row bound
- [ ] Charts: 20 types + compatibility + PNG/SVG (C)
- [x] Export engine, all 10 formats incl. CJK PDF (b21a92e3, 0edf5732): 196 package tests, structural validation (unzip -t, xmllint, openpyxl, textutil, Quick Look). Not opened in Word/PowerPoint/Keynote. ZIP has no font-licence file yet. UI wiring: Agent A
- [ ] Studio shell + General Report + Library + web island + desktop page (A)
- [ ] Builder + My Reports + local persistence (D)
- [x] Resolver L0–L3 client (e38c9e62) and server, commentary, learning signals (migration 20261204050000), desktop sync API (3b49d10a)
- [ ] BillieCommand report.open command / report deep link: deferred. Ask Billie opens Reports via navigation.open(page: reports) only. A deep link is not possible without BillieCommand edits: NavigationOpen (app/services/billie_command/handlers/navigation_open.rb) returns `url(Registry::PAGES.fetch(page))` with no query or hash, and navigation.open's only param is `page` (registry.rb, uncommitted changes by claude-4f5bc6f7). Needed: (1) an optional `tab` (library|builder|my) and `request` (text ≤ 200) param on navigation.open in registry.rb; (2) NavigationOpen appending `#builder?request=<urlencoded>` for page "reports"; (3) the desktop app.navigate mapping (clients/universal/src/commands/desktopController.ts) passing the same hash; (4) ReportsStudio reading `request` from the hash and running Build with AI (workstream A; today the studio reads only the tab from the hash)
- [ ] Layout/visual regression + a11y (G)
- [ ] Full regression (vitest, Rails, cargo), Dev deploy verified, release readiness

## Master task list (owner spec §1–§25)

| § | Requirement | Owner | Status |
| --- | --- | --- | --- |
| 0 | Scheduled start 10:52 CST | coord | done (10:52:06) |
| 1 | Product boundaries; three experiences on one infrastructure | all | contracts done |
| 2 | Audit + governance | coord | done (audit in docs/architecture/reports-2.md) |
| 3 | Parallel workstreams A–G | coord | running (A–F); G after UI |
| 4 | Four tabs, General Report default | A | in progress |
| 5 | General Report toolbar, sections, prefs, direct download, no LLM needed | A + B + E | in progress |
| 6 | Report Library (22 templates, adaptive, search incl. NL) | A + F | registry done; UI in progress |
| 7 | Report Builder manual + AI, blocks, a11y, preview | D | in progress |
| 8 | 20 visualizations, compatibility, per-chart export | C | registry + rules done; renderers in progress |
| 9 | Metric/Dimension registries, granularity, no double counting | coord + B | registries done; engine in progress |
| 10 | Library-first L0–L3 | F | resolver + server L2/L3 done; refine() for modification requests done (6cde8b8a); cross-platform L0→L3 test done; Builder wiring of refine pending (A) |
| 11 | Shared registries | coord | done |
| 12 | BAIE integration, no hardcoded models, mocks in tests | F | in progress |
| 13 | Versioned definition + validation/security | coord + F | TS + Ruby validator parity on fixtures/validation done; security tests c0e706b1 |
| 14 | Learning loop, 4 scopes | F | in progress |
| 15 | My Reports, live vs snapshot | D | tables done; UI in progress |
| 16 | Export engine, 10 formats, CJK PDF | E | in progress |
| 17 | UI/UX standards | A + C + D | in progress |
| 18 | Automated layout + visual regression | G | pending UI |
| 19 | Financial data integrity | B | engine/sections/localFacts/FactProvider reviewed; fixes + integrity tests 6434ecf2; UI i18n for the new note keys pending (A) |
| 20 | Cross-platform parity + sync | A + D + F + G | server sync done + tested (a69baa07); desktop sync client not implemented; layout parity (G) pending |
| 21 | Performance + cost | all | designed (cached facts, viz switch without recompute) |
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
  (1) Finance::ReportsStudioController is uncommitted while its routes are on HEAD, so /app/reports/{facts,saved,snapshots,exports,preferences}
  raise MissingController on a HEAD export; test/integration/reports_security_test.rb (c0e706b1) passes only with that controller present;
  (2) i18n templates use params the engine does not send: `balances_as_of` uses {date} (engine sends `on`), `rows_limited` uses {count}
  (engine sends `shown`/`total`), so the UI shows the literal placeholder; the new note keys (fx_entries_at_entry_date,
  fx_balances_at_as_of_date, fx_rates_listed_as_of_end, contributors_capped) need translations (they fall back to humanized keys);
  (3) resolve.ts: Japanese 前四半期 ("last quarter") is consumed by the top-N regex (前 + 四 → top 4) and falls to Level 2;
  (4) ReportBuilder.buildWithAi escalates every client outcome below "sufficient", including an explicit Level 3 (unsupported
  capability), to the server BAIE call; (5) block-scope JSON export (exportBlock "json") keeps `contributors` ids while the report-scope
  JSON strips them.
