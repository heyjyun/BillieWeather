# Reports 2.0 — progress and integration checklist

Coordinator: `claude-681be306` (session billieweather-50). Start: 2026-12-03 10:52:06 CST.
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
- [x] Contracts + registries + validation (5a8ecc32)
- [ ] Dependencies echarts 6.1.0, pdf-lib 1.17.1, @pdf-lib/fontkit 1.1.1 (exact pins)
- [ ] Engine + sections + parity fixtures (B)
- [ ] Facts: Rails FactProvider (B), local facts (B)
- [ ] Charts: 20 types + compatibility + PNG/SVG (C)
- [ ] Exports: PDF (incl. CJK), XLSX, CSV, PNG, SVG, HTML, JSON, DOCX, PPTX, ZIP (E)
- [ ] Studio shell + General Report + Library + web island + desktop page (A)
- [ ] Builder + My Reports + local persistence (D)
- [ ] Resolver L0–L3, commands, learning signals, sync API (F)
- [ ] Layout/visual regression + a11y (G)
- [ ] Full regression (vitest, Rails, cargo), Dev deploy verified, release readiness
