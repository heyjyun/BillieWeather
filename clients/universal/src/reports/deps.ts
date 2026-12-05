// The Reports Studio shell's (workstream A) integration points with the other Reports 2.0 workstreams, in
// one place so a changed interface is fixed here only:
//   B  runReport, factsWindow (packages/reporting/src/studio, exported through `studio`)
//   C  ReportChart, ChartDataTable; renderChartSvg, svgToPng via loadChartRenderer (src/reports/charts)
//   E  exportReport, exportBlock (packages/reporting/src/export; loaded on first download so pdf-lib,
//      fontkit and the OOXML writers stay out of the initial bundle) and exportLabels (static, small)
//   F  resolve (packages/reporting/src/studio/resolve.ts, Level 0/1 natural language)
// Imported from the modules, not the charts index: the index re-exports the SSR renderer, which loads
// ECharts eagerly. On screen ReportChart imports ECharts on first draw; exports load the renderer on demand.
export { ReportChart, useDocumentTheme } from "./charts/ReportChart";
export { ChartDataTable } from "./charts/ChartDataTable";
export type { ChartLabels } from "./charts/model";
export type { ChartTheme } from "./charts/palette";

/** The ECharts SSR renderer (renderChartSvg / svgToPng), loaded on the first export that draws a chart. */
let chartRenderer: Promise<typeof import("./charts/render")> | null = null;
export function loadChartRenderer() {
  chartRenderer ??= import("./charts/render").catch((error) => { chartRenderer = null; throw error; });
  return chartRenderer;
}
export { exportLabels } from "../../../../packages/reporting/src/export/labels";
export type { ExportLabels } from "../../../../packages/reporting/src/export/labels";
export type { RenderChart, ExportFile, ExportInput } from "../../../../packages/reporting/src/export/shared";
import type { LoadFont as EngineLoadFont } from "../../../../packages/reporting/src/export/shared";
/**
 * The platform's font loader (bytes of the bundled CJK subset, fetched on demand). `license`, when present,
 * returns the font's OFL text so a ZIP package whose PDF embeds the font carries fonts/OFL.txt.
 */
export type LoadFont = EngineLoadFont & { license?: () => Promise<string> };
export { resolve as resolveRequest } from "../../../../packages/reporting/src/studio/resolve";

/** The export engine, loaded on demand (one shared promise). */
let engine: Promise<typeof import("../../../../packages/reporting/src/export")> | null = null;
export function loadExportEngine() {
  engine ??= import("../../../../packages/reporting/src/export").catch((error) => { engine = null; throw error; });
  return engine;
}

/**
 * File name of the bundled OFL Noto Sans CJK subset (workstream E, packages/reporting/assets/fonts) under the
 * platform's font base: web `/reports-studio/fonts/`, desktop the Vite-served copy. Loaded lazily, only for
 * PDF text that needs it. Re-exported from the export engine's constant so the names cannot drift.
 */
export { REPORT_FONT_FILE as CJK_FONT_FILE, REPORT_FONT_LICENSE_FILE as CJK_FONT_LICENSE_FILE } from "../../../../packages/reporting/src/export/fonts";
