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
- [ ] Facts: Rails FactProvider (B), local facts (B)
- [ ] Charts: 20 types + compatibility + PNG/SVG (C)
- [x] Export engine, all 10 formats incl. CJK PDF (b21a92e3, 0edf5732): 196 package tests, structural validation (unzip -t, xmllint, openpyxl, textutil, Quick Look). Not opened in Word/PowerPoint/Keynote. ZIP has no font-licence file yet. UI wiring: Agent A
- [ ] Studio shell + General Report + Library + web island + desktop page (A)
- [ ] Builder + My Reports + local persistence (D)
- [x] Resolver L0–L3 client (e38c9e62) and server, commentary, learning signals (migration 20261204050000), desktop sync API (3b49d10a)
- [ ] BillieCommand report.open command: deferred. Ask Billie already opens Reports via navigation.open(page: reports); report requests typed in Reports go through resolve.ts. A dedicated command needs edits in app/services/billie_command/**, which claude-4f5bc6f7 has many uncommitted changes in (2026-12-04)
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
| 10 | Library-first L0–L3 | F | in progress |
| 11 | Shared registries | coord | done |
| 12 | BAIE integration, no hardcoded models, mocks in tests | F | in progress |
| 13 | Versioned definition + validation/security | coord + F | TS done; Ruby + JSON Schema in progress |
| 14 | Learning loop, 4 scopes | F | in progress |
| 15 | My Reports, live vs snapshot | D | tables done; UI in progress |
| 16 | Export engine, 10 formats, CJK PDF | E | in progress |
| 17 | UI/UX standards | A + C + D | in progress |
| 18 | Automated layout + visual regression | G | pending UI |
| 19 | Financial data integrity | B | in progress |
| 20 | Cross-platform parity + sync | A + D + F + G | in progress |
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
