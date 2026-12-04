// Reports 2.0 visualization library (workstream C). See docs/architecture/reports-2.md §Visualization.
export { buildChart, buildChartOption, isRefusal, assertWaterfallReconciles, kpiFigures, WaterfallReconciliationError, ECHARTS_TYPES } from "./options";
export type { ChartInput, ChartBuild, ChartRefusal, ChartResult, ChartNote, TableModel, KpiFigure } from "./options";
export { renderChartSvg, svgToPng, ChartRefusedError, RasterUnavailableError } from "./render";
export type { RenderInput } from "./render";
export { compatibleVisualizations, incompatibilityReasons } from "./compatible";
export { ReportChart, useDocumentTheme, useReducedMotion } from "./ReportChart";
export type { ReportChartProps } from "./ReportChart";
export { ChartDataTable } from "./ChartDataTable";
export type { ChartDataTableProps } from "./ChartDataTable";
export { categoryColor, colorsWithCollisions, paletteSlot, stableHash, categoricalPalette } from "./palette";
export type { ChartTheme, ColorsFor } from "./palette";
export { DEFAULT_LABELS, OTHER_KEY } from "./model";
export type { ChartLabels } from "./model";
