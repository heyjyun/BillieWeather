# Reports 2.0 — Financial Reporting & Visualization Studio

Owner spec: the "Reports 2.0" instruction of 2026-12-03 (coordinating session `claude-681be306`).
Progress and the integration checklist: [docs/progress/REPORTS_2.md](../progress/REPORTS_2.md).

## Product boundary

Reports covers historical analysis, visualization, report creation, customization and export. It is not
another Financial Overview dashboard (current condition), AI Insight (interpretation), Cash Flow Forecast
(future), Budget (planning) or Transactions (records). Standard reports by default, personalized reports on
request, existing capabilities first, LLM generation only when necessary.

Four tabs under the existing sidebar entry, General Report as the default:
**General Report · Report Library · Report Builder · My Reports** (Visual Explorer lives inside the
Builder; Export History lives inside My Reports). No extra vertical navigation.

## One UI, two platforms

The Reports Studio is one React implementation in `clients/universal/src/reports/`.

- Desktop (macOS/Windows, Dev and Stable): `clients/universal/src/pages/Reports.tsx` renders it with the
  **local** backend (`src/reports/localBackend.ts`: local SQLite facts + local persistence).
- Web: Rails renders `/app/reports` (`Finance::LedgerReportsController#show`) with a server-rendered fallback
  and mounts the same React app from the committed bundle `public/reports-studio.js` / `.css`, built by
  `clients/universal/scripts/build-reports.mjs` from `clients/universal/web/reports.tsx`, with the **web**
  backend (`clients/universal/web/reportsBackend.ts`: CSRF-protected fetches to the Rails JSON endpoints in
  `config/routes/reports_studio.rb`). Same convention as Budgets, Recurring, Categories and Insights.

`ReportsBackend` (src/reports/backend.ts) is the only seam between the UI and a platform.

## Contracts (packages/reporting — language-neutral where it matters)

| Contract | Where | Notes |
| --- | --- | --- |
| Report Definition `billie-report/1` | `src/studio/definition.ts`, JSON Schema `schema/report-definition.v1.schema.json` | the only report format: General Report, templates, Manual Builder and AI all produce it |
| Registries | `registry/{metrics,dimensions,visualizations,templates,exports}.json` | single source of truth; Ruby `Finance::Reports::Registry` reads the same files |
| Facts `billie-report-facts/1` | `src/studio/facts.ts` | what a platform's authoritative services say each record means |
| Result `billie-report-result/1` | `src/studio/facts.ts` | what the deterministic engine computed; stored verbatim in snapshots |
| Validation | `src/studio/validate.ts` (TS), `Finance::Reports::DefinitionValidator` (Ruby) | schema, allowlists, compatibility, limits; run on every definition from every origin |

### Calculation

Each platform's authoritative services classify and value records; the shared engine only groups them.

- Web: `Finance::Reports::FactProvider` builds Facts from `Finance::LedgerReport`/`Fx::LedgerValues`
  (classification via `Domain.counts_as`, refunds net within categories, transfers never income/spending,
  conversion at the entry's date, missing rate = null), `Fx::Portfolio` + `FixedAssets::Portfolio` for
  balances (credit limits are never liabilities; unknown balances are counted as missing, not zero), the
  Budget engine for budget lines and recurring rules for recurring items. Scoped to `current_user`;
  bounded by period and row limits.
- Desktop: `src/reports/localFacts.ts` builds the same Facts from the local store (finance-core).
- Engine: `packages/reporting/src/studio/engine.ts` — `runReport(definition, facts) → ReportResult`. Pure,
  deterministic, no currency conversion, no reclassification. Multi-valued dimensions (tags) mark rows as
  overlapping and compute totals over unique entries. Changing only a visualization reuses the cached result.
- Parity: `packages/reporting/fixtures/parity/*.json` (facts + expected results) are run by Vitest and by
  `test/services/finance/reports/fact_provider_test.rb` (Ruby fact provider on equivalent synthetic records).

An LLM never computes or edits a figure. AI commentary is generated from a finished Result and stored with
the Result digest it was based on.

### Natural-language resolution (library first)

`packages/reporting/src/studio/resolve.ts` (deterministic, shared) and BillieCommand:

- **Level 0** — exact/deterministic match: report commands in the BillieCommand registry, system templates
  (keywords), personal templates, validated learned configurations.
- **Level 1** — composition from registered metrics/dimensions/visualizations by deterministic rules.
- **Level 2** — the configured BAIE layer (S1 for intent/template selection, S2 for a structured definition)
  through the existing server-side gateway; the output is validated like any other definition before use.
- **Level 3** — unsupported (unknown metric, unavailable data, a new renderer): explained, never faked, and
  recorded as an improvement candidate.

No generated SQL/JS/Ruby/Python/shell is ever executed. No model ids or credentials are hardcoded.
Automated tests use mocks/fixtures only.

### Persistence and sync

Cloud: `finance_report_definitions`, `finance_report_snapshots`, `finance_report_exports`
(migration 20261203232000). Local: SQLite 0035 (`report_definitions`, `report_snapshots`, `report_exports`).

- Live report = a definition re-run on current authorized data. Snapshot = immutable definition + result +
  period + calculation version + exchange rates + facts digest; never silently regenerated.
- Export history stores metadata only (format, size, sha256), never the file.
- Sync of definitions/personal templates uses `lock_version`/`revision`: a stale write is refused and kept as
  a conflict copy, never silently overwritten.

### Visualization

One charting library: Apache ECharts 6.1.0 (exact pin, modular `echarts/core` imports, SVG renderer by
default; no CDN). Before Reports 2.0 the app had no charting library (hand-drawn CSS/SVG), and no single
existing component covered treemap, Sankey, calendar heatmap, radar or waterfall. ECharts renders SVG/PNG
for exports from the same option objects. Compatibility rules (registry + `validate.ts`) refuse misleading
charts (e.g. lines over unordered dimensions, pies over negative or overlapping data, radar with mixed units
unless normalized, Sankey only from actual flows unless marked conceptual, waterfall must reconcile).

### Export

`packages/reporting/src/export/`: PDF (pdf-lib 1.17.1 + @pdf-lib/fontkit 1.1.1; a bundled OFL Noto Sans CJK
subset is loaded on demand for zh-CN/zh-TW/ja/ko), XLSX (genuine workbook: summary/income/spending/cash flow/
balances/transactions/methodology sheets, formulas, native charts), CSV (RFC 4180, UTF-8 BOM, formula
injection neutralized), PNG/SVG (ECharts), HTML (self-contained, no external resources or scripts), JSON
(definition + result), DOCX/PPTX (native tables; charts as images), ZIP package. Generated client-side on
both platforms, so offline desktop export works.

## Governance

Main-only, `ops/main-commit.sh` claims with labels `claude-681be306[-<workstream>]`. Shared files (routes,
sidebar, schema, BillieCommand registry, package.json) are coordinated through the Acting Engineering
Director (`billieweather-67`). No Production operation without an explicit owner instruction.
