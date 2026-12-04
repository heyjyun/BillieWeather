// buildChartOption: Report Definition visualization + engine Dataset → ECharts option (pure, no DOM).
//
// One function serves the screen (ReportChart.tsx), the exports (render.ts → SVG/PNG) and the Builder's
// visualization switcher (compatible.ts), so a chart looks the same everywhere and switching type only
// rebuilds the option from the same Dataset. It never computes a financial figure: it arranges the
// engine's numbers (sort, Top-N + Other folding of additive metrics, shares for part-of-whole views,
// waterfall running totals) and refuses misleading combinations with a typed ChartRefusal, using the
// registry rules in validate.ts plus data-level checks (no data, waterfall that does not reconcile,
// Sankey without flow columns, part-of-whole with nothing positive).
//
// Conventions: legends sit at the bottom with reserved space and never overlap the plot; grids contain
// their axis labels; tooltips are confined to the container and show full names and full values while
// axes use compact values; long names are truncated with an ellipsis; comparison series are dashed
// (lines) or muted + hatched (bars) and labelled; signed metrics use the positive/negative tokens and
// always carry a sign; Other and uncategorized use their own tokens; colors are stable per key.
import type { EChartsOption } from "echarts";
// Deep import: the @billie/reporting root also re-exports the export engine (pdf-lib), which charts must not bundle.
import * as studio from "../../../../../packages/reporting/src/studio";
import { font, space, type ColorTokens } from "@billie/design-tokens";
import {
  categoryColor, colorsWithCollisions, divergingRamp, metricColor, muted, sequentialRamp, tokens,
  type ChartTheme, type ColorsFor,
} from "./palette";
import {
  arrange, chartRows, escapeHtml, formatCompact, formatFull, isOtherKey, keyLabel, mergeLabels, noteText, resolveColumns, uniqueKeys,
  type ChartLabels, type ChartRow, type Columns, type FormatContext, type Unit,
} from "./model";

type Dataset = studio.Dataset;
type Query = studio.Query;
type VisualizationSpec = studio.VisualizationSpec;
type VisualizationId = studio.VisualizationId;

export interface ChartInput {
  spec: VisualizationSpec;
  query: Query;
  dataset: Dataset;
  currency: string;
  exponent: number;
  locale: string;
  theme: ChartTheme;
  title?: string;
  colorsFor?: ColorsFor;
  labels?: Partial<ChartLabels>;
  /** Off for exports and when the person prefers reduced motion. Default true. */
  animation?: boolean;
  /** Plot background; default transparent (the card surface shows through). Exports pass the surface color. */
  background?: string | null;
  /** Pixel size, used only where layout cannot be relative (KPI cards). */
  size?: { width: number; height: number };
}

export interface ChartNote { key: string; params?: Record<string, string | number>; text: string }

export interface ChartBuild {
  kind: "chart";
  type: VisualizationId;
  option: EChartsOption;
  notes: ChartNote[];
  /** One-sentence description for aria-label and alt text. */
  summary: string;
}

/** Typed refusal: the input would make a misleading or impossible chart. `codes` are validate.ts issue codes plus data-level ones. */
export interface ChartRefusal {
  kind: "refusal";
  refused: true;
  type: VisualizationId;
  codes: string[];
}

/** table and pivot are React components (ChartDataTable), not ECharts. */
export interface TableModel { kind: "table"; type: "table" | "pivot"; summary: string; notes: ChartNote[] }

export type ChartResult = ChartBuild | ChartRefusal | TableModel;

export const ECHARTS_TYPES: readonly VisualizationId[] = [
  "bar", "bar_horizontal", "bar_grouped", "bar_stacked", "bar_stacked_100", "line", "area", "area_stacked", "pie", "donut",
  "treemap", "waterfall", "calendar_heatmap", "matrix_heatmap", "sankey", "scatter", "radar", "kpi",
];

export function isRefusal(value: unknown): value is ChartRefusal {
  return typeof value === "object" && value !== null && (value as ChartRefusal).kind === "refusal";
}

export class WaterfallReconciliationError extends Error {
  constructor(readonly start: number, readonly sum: number, readonly end: number) {
    super(`Waterfall does not reconcile: start ${start} + steps ${sum} ≠ end ${end}`);
    this.name = "WaterfallReconciliationError";
  }
}

/** start + Σ steps must equal end exactly (integer minor units). Throws WaterfallReconciliationError otherwise. */
export function assertWaterfallReconciles(start: number, steps: readonly number[], end: number): void {
  const sum = steps.reduce((total, step) => total + step, 0);
  if (start + sum !== end) throw new WaterfallReconciliationError(start, sum, end);
}

/** The ECharts option, or a typed refusal (also for table/pivot, which are not ECharts). */
export function buildChartOption(input: ChartInput): EChartsOption | ChartRefusal {
  const result = buildChart(input);
  if (result.kind === "chart") return result.option;
  if (result.kind === "table") return { kind: "refusal", refused: true, type: result.type, codes: ["rendered_as_table"] };
  return result;
}

// ---------------------------------------------------------------------------------------------

interface Ctx {
  input: ChartInput;
  t: ColorTokens;
  labels: ChartLabels;
  fmt: FormatContext;
  columns: Columns;
  notes: ChartNote[];
  type: VisualizationId;
}

const refuse = (type: VisualizationId, ...codes: string[]): ChartRefusal => ({ kind: "refusal", refused: true, type, codes });

// The token font stack with single quotes: ECharts SSR writes font-family into a double-quoted SVG
// style attribute without escaping, so double-quoted family names would make the SVG malformed.
export const FONT_FAMILY = font.family.replace(/"/g, "'");

const SIGNED = new Set(["surplus", "net_cash_flow", "budget_variance", "project_profit", "savings_rate", "net_worth"]);
const LABEL_WIDTH = space[10] + space[7]; // 96: long names truncate here, full name in the tooltip.
const LEGEND_SPACE = space[9]; // reserved below the plot for the legend row.

export function buildChart(input: ChartInput): ChartResult {
  const type = input.spec.type;
  const issues = studio.compatibilityIssues(input.query, input.spec);
  if (issues.length) return refuse(type, ...issues);
  const labels = mergeLabels(input.labels);
  const columns = resolveColumns(input.query, input.dataset);
  const notes: ChartNote[] = [];
  const ctx: Ctx = { input, t: tokens(input.theme), labels, fmt: { currency: input.currency, exponent: input.exponent, locale: input.locale }, columns, notes, type };
  const note = (key: string, params?: Record<string, string | number>) => notes.push({ key, params, text: noteText(labels, key, params) });
  if (input.dataset.overlapping) note("overlapping");
  if (!input.dataset.complete) note("incomplete");
  if (type === "table" || type === "pivot") return { kind: "table", type, summary: tableSummary(ctx), notes };
  if (type !== "sankey" && columns.metrics.length < input.query.metrics.length) return refuse(type, "missing_metric_columns");
  if (type !== "sankey" && type !== "kpi" && columns.dims.length < input.query.dimensions.length) return refuse(type, "missing_dimension_columns");
  if (input.dataset.rows.length === 0) return refuse(type, "no_data");
  const units = new Set(columns.metrics.map((metric) => metric.unit));
  const normalized = input.spec.options?.normalize && input.spec.options.normalize !== "none";
  if (studio.visualization(type)?.sameUnit && units.size > 1 && !(type === "radar" && normalized)) return refuse(type, type === "radar" ? "mixed_units_need_normalization" : "mixed_units");

  let built: { option: EChartsOption; summary: string } | ChartRefusal;
  switch (type) {
    case "bar": case "bar_horizontal": case "bar_grouped": case "bar_stacked": case "bar_stacked_100":
    case "line": case "area": case "area_stacked":
      built = cartesian(ctx, note); break;
    case "pie": case "donut": built = pie(ctx, note); break;
    case "treemap": built = treemap(ctx, note); break;
    case "waterfall": built = waterfall(ctx, note); break;
    case "calendar_heatmap": built = calendar(ctx, note); break;
    case "matrix_heatmap": built = matrix(ctx, note); break;
    case "sankey": built = sankey(ctx, note); break;
    case "scatter": built = scatter(ctx, note); break;
    case "radar": built = radar(ctx, note); break;
    case "kpi": built = kpi(ctx); break;
    default: return refuse(type, "unknown_visualization");
  }
  if (isRefusal(built)) return built;
  const option = finish(ctx, built.option, built.summary);
  return { kind: "chart", type, option, notes, summary: built.summary };
}

// ---------------------------------------------------------------------------------------------
// Shared pieces

function textStyle(t: ColorTokens) {
  return { fontFamily: FONT_FAMILY, fontSize: font.size.xs, color: t.vizInk };
}

function hasLegend(ctx: Ctx, seriesCount: number, always = false): boolean {
  const wanted = ctx.input.spec.options?.legend;
  if (wanted === false) return false;
  return always || wanted === true || seriesCount > 1;
}

function legend(ctx: Ctx, show: boolean) {
  return {
    show,
    type: "scroll" as const,
    bottom: 0,
    left: "center",
    itemGap: space[4],
    itemWidth: space[4],
    itemHeight: space[3] - 2,
    pageIconColor: ctx.t.vizInk,
    pageTextStyle: textStyle(ctx.t),
    textStyle: { ...textStyle(ctx.t), width: LABEL_WIDTH * 1.5, overflow: "truncate" as const, ellipsis: "…" },
    tooltip: { show: true },
  };
}

function titleOption(ctx: Ctx, subtitle?: string) {
  if (!ctx.input.title && !subtitle) return undefined;
  return {
    text: ctx.input.title ?? "",
    subtext: subtitle ?? "",
    left: 0,
    top: 0,
    padding: 0,
    itemGap: space[1],
    textStyle: { fontFamily: FONT_FAMILY, fontSize: font.size.lg, fontWeight: font.weight.semibold, color: ctx.t.text, width: undefined, overflow: "truncate" as const },
    subtextStyle: { fontFamily: FONT_FAMILY, fontSize: font.size.xs, color: ctx.t.textMuted },
  };
}

function topSpace(ctx: Ctx, subtitle?: string): number {
  if (!ctx.input.title && !subtitle) return space[3];
  return (ctx.input.title ? space[7] : space[2]) + (subtitle ? space[5] : 0);
}

function tooltipBase(ctx: Ctx, trigger: "axis" | "item") {
  return {
    trigger,
    confine: true,
    appendToBody: false,
    backgroundColor: ctx.t.surfaceRaised,
    borderColor: ctx.t.border,
    borderWidth: 1,
    padding: [space[2], space[3]],
    textStyle: { fontFamily: FONT_FAMILY, fontSize: font.size.sm, color: ctx.t.text },
    extraCssText: "font-variant-numeric: tabular-nums; max-width: 320px; white-space: normal;",
    axisPointer: { type: "shadow" as const, shadowStyle: { color: ctx.t.surfaceMuted, opacity: 0.6 } },
  };
}

const dot = (color: string) => `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-right:6px"></span>`;
const line = (color: string | null, name: string, value: string) => `<div style="display:flex;gap:12px;justify-content:space-between"><span>${color ? dot(color) : ""}${escapeHtml(name)}</span><b style="font-variant-numeric:tabular-nums">${escapeHtml(value)}</b></div>`;
const head = (text: string) => `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(text)}</div>`;

function valueAxis(ctx: Ctx, unit: Unit | undefined, extra: Record<string, unknown> = {}) {
  return {
    type: "value" as const,
    axisLabel: { ...textStyle(ctx.t), formatter: (value: number) => formatCompact(value, unit, ctx.fmt) },
    splitLine: { lineStyle: { color: ctx.t.vizGrid } },
    axisLine: { show: false },
    axisTick: { show: false },
    ...extra,
  };
}

/**
 * Category axis. Unordered categories show every label, truncated to the band width (full name in the
 * tooltip); time axes thin their labels automatically instead.
 */
function categoryAxis(ctx: Ctx, names: string[], extra: Record<string, unknown> = {}, options: { time?: boolean; across?: boolean } = {}) {
  const width = options.across === false || options.time ? LABEL_WIDTH : bandLabelWidth(ctx, names.length);
  return {
    type: "category" as const,
    data: names,
    axisLabel: { ...textStyle(ctx.t), width, overflow: "truncate" as const, ellipsis: "…", ...(options.time ? { hideOverlap: true } : { interval: 0 }) },
    axisLine: { lineStyle: { color: ctx.t.vizAxis } },
    axisTick: { show: false },
    ...extra,
  };
}

/** Label width that fits one category band when the chart width is known (otherwise LABEL_WIDTH). */
function bandLabelWidth(ctx: Ctx, count: number): number {
  const width = ctx.input.size?.width;
  if (!width || count < 1) return LABEL_WIDTH;
  const band = (width - space[10]) / count;
  return Math.max(space[7], Math.min(LABEL_WIDTH, Math.floor(band - space[2])));
}

/** Readable label ink on a palette fill (token pairs checked by the design-token contrast tests). */
function labelOn(ctx: Ctx, fill: string): string {
  const t = ctx.t;
  if (fill === t.viz5 || fill === t.viz6) return t.vizLabelDeep;
  if (fill === t.vizOther) return t.vizLabelOther;
  return t.vizLabel;
}

function grid(ctx: Ctx, legendShown: boolean, subtitle?: string) {
  return {
    left: space[1],
    right: space[4],
    top: topSpace(ctx, subtitle) + space[2],
    bottom: legendShown ? LEGEND_SPACE : space[2],
    outerBoundsMode: "same" as const,
    outerBoundsContain: "axisLabel" as const,
  };
}

function finish(ctx: Ctx, option: EChartsOption, summary: string): EChartsOption {
  const animation = ctx.input.animation ?? true;
  return {
    backgroundColor: ctx.input.background ?? "transparent",
    textStyle: { fontFamily: FONT_FAMILY, color: ctx.t.text },
    animation,
    animationDuration: animation ? 300 : 0,
    aria: { enabled: true, label: { enabled: true, description: summary }, decal: { show: false } },
    ...option,
  };
}

function hatch(colorValue: string) {
  return { symbol: "rect", symbolSize: 1, color: muted(colorValue, 0.8), dashArrayX: [1, 0], dashArrayY: [2, 4], rotation: Math.PI / 4, backgroundColor: undefined } as const;
}

function dimLabel(ctx: Ctx, index: number, key: string): string {
  return keyLabel(ctx.columns.dims[index]?.ref, key, ctx.labels, ctx.fmt.locale);
}

function metricName(ctx: Ctx, index: number): string {
  return ctx.labels.metric(ctx.columns.metrics[index].id);
}

function signedColor(ctx: Ctx, value: number | null, fallback: string): string {
  if (value === null) return fallback;
  return value < 0 ? ctx.t.negative : ctx.t.positive;
}

function describe(ctx: Ctx, count: number, extra = ""): string {
  const what = ctx.labels.types[ctx.type] ?? ctx.type;
  const metrics = ctx.columns.metrics.map((metric) => ctx.labels.metric(metric.id)).join(", ");
  const dims = ctx.columns.dims.map((dim) => ctx.labels.dimension(dim.ref.id)).join(" and ");
  const title = ctx.input.title ? `${ctx.input.title}. ` : "";
  return `${title}${what}${metrics ? ` of ${metrics}` : ""}${dims ? ` by ${dims}` : ""}, ${count} ${count === 1 ? "item" : "items"}.${extra ? ` ${extra}` : ""}`;
}

function extremes(ctx: Ctx, rows: ChartRow[], metric = 0): string {
  const known = rows.filter((row) => row.values[metric] !== null && !isOtherKey(row.keys[0] ?? ""));
  if (!known.length) return "";
  const unit = ctx.columns.metrics[metric]?.unit;
  const high = known.reduce((a, b) => ((b.values[metric] as number) > (a.values[metric] as number) ? b : a));
  const low = known.reduce((a, b) => ((b.values[metric] as number) < (a.values[metric] as number) ? b : a));
  const name = (row: ChartRow) => row.keys.map((key, i) => dimLabel(ctx, i, key)).join(", ");
  return `Highest: ${name(high)}, ${formatFull(high.values[metric], unit, ctx.fmt)}. Lowest: ${name(low)}, ${formatFull(low.values[metric], unit, ctx.fmt)}.`;
}

function tableSummary(ctx: Ctx): string {
  return describe(ctx, ctx.input.dataset.rows.length);
}

type Note = (key: string, params?: Record<string, string | number>) => void;

// ---------------------------------------------------------------------------------------------
// Bar / line / area family

function cartesian(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { type, columns, t } = ctx;
  const horizontal = type === "bar_horizontal";
  const isLine = type === "line" || type === "area" || type === "area_stacked";
  const stacked = type === "bar_stacked" || type === "area_stacked" || type === "bar_stacked_100";
  const share = type === "bar_stacked_100";
  const twoDims = columns.dims.length === 2;
  const arranged = arrange(chartRows(ctx.input.dataset, columns), ctx.input.query, columns, ctx.labels, ctx.fmt.locale);
  if (arranged.folded) note("folded_into_other", { count: arranged.folded });
  const primary = arranged.primaryKeys;
  const names = primary.map((key) => dimLabel(ctx, 0, key));
  const primaryIsTime = columns.dims[0]?.ref.id === "date";
  const unit = share ? "percent" : columns.metrics[0]?.unit;
  const comparison = ctx.input.query.comparison === true && !share;
  const showLabels = ctx.input.spec.options?.dataLabels === true;

  // Series definitions: (metric × secondary key) or metric only.
  const secondary = twoDims ? uniqueKeys(arranged.rows, 1) : [];
  const seriesDefs: Array<{ metric: number; key: string | null; name: string; color: string; decal: boolean }> = [];
  if (twoDims) {
    const keyed = colorsWithCollisions(secondary, ctx.input.theme, ctx.input.colorsFor);
    if (keyed.some((entry) => entry.collides)) note("color_shared");
    columns.metrics.forEach((_, m) => keyed.forEach((entry) => seriesDefs.push({
      metric: m, key: entry.key, color: entry.color, decal: entry.collides,
      name: columns.metrics.length > 1 ? `${metricName(ctx, m)} · ${dimLabel(ctx, 1, entry.key)}` : dimLabel(ctx, 1, entry.key),
    })));
  } else {
    columns.metrics.forEach((metric, m) => seriesDefs.push({ metric: m, key: null, name: metricName(ctx, m), color: metricColor(metric.id, m, ctx.input.theme), decal: false }));
  }

  const cell = (key: string, def: (typeof seriesDefs)[number]) => arranged.rows.find((row) => row.keys[0] === key && (def.key === null || row.keys[1] === def.key));
  const shareTotals = share ? primary.map((key) => arranged.rows.filter((row) => row.keys[0] === key).reduce((sum, row) => sum + Math.max(0, row.values[0] ?? 0), 0)) : [];
  if (share) {
    const negatives = arranged.rows.filter((row) => (row.values[0] ?? 0) < 0).length;
    if (negatives) note("negative_groups_dropped", { count: negatives });
    if (shareTotals.every((total) => total <= 0)) return refuse(type, "composition_has_no_positive_parts");
  }
  // Single-series bars over an unordered dimension: stable per-category colors; signed metrics: sign colors.
  const perItemColor = !isLine && !twoDims && columns.metrics.length === 1 && !primaryIsTime;
  const signed = columns.metrics.some((metric) => SIGNED.has(metric.id));
  const itemKeys = perItemColor ? colorsWithCollisions(primary, ctx.input.theme, ctx.input.colorsFor) : [];
  if (itemKeys.some((entry) => entry.collides) && !signed) note("color_shared");

  const series: Record<string, unknown>[] = [];
  for (const def of seriesDefs) {
    const data = primary.map((key, i) => {
      const row = cell(key, def);
      let value = row ? row.values[def.metric] : null;
      if (share) value = value === null || value < 0 || !shareTotals[i] ? null : value / shareTotals[i];
      const item: Record<string, unknown> = { value, rows: row?.sources ?? [], raw: row ? row.values[def.metric] : null, change: row?.compare[def.metric] ?? null };
      if (!isLine && signed && !twoDims) item.itemStyle = { color: signedColor(ctx, value, def.color) };
      else if (perItemColor) item.itemStyle = { color: itemKeys[i].color, ...(itemKeys[i].collides ? { decal: hatch(t.vizStrong) } : {}) };
      return item;
    });
    const label = {
      show: showLabels,
      position: stacked ? "inside" : horizontal ? "right" : "top",
      ...textStyle(t),
      color: stacked && !isLine ? labelOn(ctx, def.color) : t.vizInk,
      formatter: (params: { value: number | null }) => formatCompact(params.value, unit, ctx.fmt, signed),
    };
    const base: Record<string, unknown> = {
      type: isLine ? "line" : "bar",
      name: def.name,
      data,
      color: def.color,
      label,
      emphasis: { focus: "series" },
      labelLayout: { hideOverlap: true },
      ...(stacked ? { stack: `m${def.metric}`, stackStrategy: "samesign" } : {}),
    };
    if (isLine) {
      Object.assign(base, {
        showSymbol: primary.length <= 36,
        symbolSize: space[2] - 2,
        connectNulls: false, // unknown is a gap, never zero
        lineStyle: { width: 2, color: def.color },
        ...(type !== "line" ? { areaStyle: { color: def.color, opacity: type === "area_stacked" ? 0.55 : 0.2 } } : {}),
      });
    } else {
      Object.assign(base, { barMaxWidth: space[9], itemStyle: { color: def.color, borderRadius: stacked ? 0 : [2, 2, 0, 0], ...(def.decal ? { decal: hatch(t.vizStrong) } : {}) } });
    }
    series.push(base);
    if (comparison && columns.metrics[def.metric].comparison !== null) {
      const compareData = primary.map((key) => ({ value: cell(key, def)?.compare[def.metric] ?? null, rows: [] }));
      const name = ctx.labels.comparisonOf(def.name);
      series.push(isLine
        ? { type: "line", name, data: compareData, color: muted(def.color, 0.9), symbol: "emptyCircle", showSymbol: primary.length <= 36, connectNulls: false, lineStyle: { type: "dashed", width: 2, color: muted(def.color, 0.9) }, z: 1 }
        : { type: "bar", name, data: compareData, color: muted(def.color), barMaxWidth: space[9], itemStyle: { color: muted(def.color), borderColor: def.color, borderWidth: 1, borderType: "dashed", decal: hatch(def.color) }, ...(stacked ? { stack: `c${def.metric}`, stackStrategy: "samesign" } : {}) });
    }
  }

  const legendShown = hasLegend(ctx, series.length);
  const catAxis = categoryAxis(ctx, names, { boundaryGap: !isLine, ...(horizontal ? { inverse: true } : {}) }, { time: primaryIsTime, across: !horizontal });
  const valAxis = valueAxis(ctx, unit, share ? { max: 1 } : {});
  const option: EChartsOption = {
    title: titleOption(ctx),
    legend: legend(ctx, legendShown),
    grid: { ...grid(ctx, legendShown), ...(horizontal && showLabels ? { right: space[10] } : {}) },
    xAxis: (horizontal ? valAxis : catAxis) as EChartsOption["xAxis"],
    yAxis: (horizontal ? catAxis : valAxis) as EChartsOption["yAxis"],
    tooltip: {
      ...tooltipBase(ctx, "axis"),
      axisPointer: isLine ? { type: "line", lineStyle: { color: t.vizAxis } } : tooltipBase(ctx, "axis").axisPointer,
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : [params]) as Array<{ dataIndex: number; seriesName: string; color: string; data: { value: number | null; raw?: number | null } }>;
        if (!list.length) return "";
        const key = primary[list[0].dataIndex];
        const rowsHtml = list.map((entry) => {
          const value = share ? `${formatFull(entry.data?.value, "percent", ctx.fmt)} · ${formatFull(entry.data?.raw ?? null, columns.metrics[0]?.unit, ctx.fmt)}` : formatFull(entry.data?.value, unit, ctx.fmt, signed);
          return line(typeof entry.color === "string" ? entry.color : null, entry.seriesName, value);
        }).join("");
        return head(dimLabel(ctx, 0, key)) + rowsHtml;
      },
    },
    series: series as EChartsOption["series"],
  };
  return { option, summary: describe(ctx, primary.length, twoDims ? "" : extremes(ctx, arranged.rows)) };
}

// ---------------------------------------------------------------------------------------------
// Part of whole: pie, donut, treemap

function positiveParts(note: Note, rows: ChartRow[]): ChartRow[] {
  const negatives = rows.filter((row) => row.values[0] !== null && (row.values[0] as number) < 0).length;
  const unknown = rows.filter((row) => row.values[0] === null).length;
  if (negatives) note("negative_groups_dropped", { count: negatives });
  if (unknown) note("unknown_values_dropped", { count: unknown });
  return rows.filter((row) => (row.values[0] ?? 0) > 0);
}

function pie(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { columns, t, type } = ctx;
  const all = chartRows(ctx.input.dataset, columns);
  const positive = positiveParts(note, all);
  if (!positive.length) return refuse(type, "composition_has_no_positive_parts");
  const max = studio.visualization(type)?.maxSlices ?? 12;
  const arranged = arrange(positive, { ...ctx.input.query, sort: ctx.input.query.sort ?? { by: "value", direction: "desc" } }, columns, ctx.labels, ctx.fmt.locale, max);
  if (arranged.folded) note("folded_into_other", { count: arranged.folded });
  const keyed = colorsWithCollisions(arranged.rows.map((row) => row.keys[0]), ctx.input.theme, ctx.input.colorsFor);
  if (keyed.some((entry) => entry.collides)) note("color_shared");
  const unit = columns.metrics[0].unit;
  const total = arranged.rows.reduce((sum, row) => sum + (row.values[0] ?? 0), 0);
  const legendShown = hasLegend(ctx, arranged.rows.length, true);
  const top = topSpace(ctx);
  const data = arranged.rows.map((row, i) => ({
    name: dimLabel(ctx, 0, row.keys[0]),
    value: row.values[0],
    rows: row.sources,
    itemStyle: { color: keyed[i].color, borderColor: t.surface, borderWidth: 2, ...(keyed[i].collides ? { decal: hatch(t.vizStrong) } : {}) },
  }));
  const option: EChartsOption = {
    title: titleOption(ctx),
    legend: legend(ctx, legendShown),
    tooltip: {
      ...tooltipBase(ctx, "item"),
      formatter: (params: unknown) => {
        const p = params as { name: string; value: number; percent: number; color: string };
        return head(p.name) + line(p.color, ctx.labels.metric(columns.metrics[0].id), formatFull(p.value, unit, ctx.fmt)) + line(null, ctx.labels.share, studio.formatPercent(p.value / total, ctx.fmt.locale));
      },
    },
    series: [{
      type: "pie",
      radius: type === "donut" ? ["42%", "68%"] : [0, "68%"],
      center: ["50%", "50%"],
      top,
      bottom: legendShown ? LEGEND_SPACE : 0,
      avoidLabelOverlap: true,
      minShowLabelAngle: 4,
      data,
      label: {
        show: ctx.input.spec.options?.dataLabels !== false,
        ...textStyle(t),
        width: LABEL_WIDTH,
        overflow: "truncate",
        ellipsis: "…",
        formatter: (p: { name: string; percent: number }) => `${p.name}\n${studio.formatPercent(p.percent / 100, ctx.fmt.locale, { digits: 0 })}`,
      },
      labelLine: { lineStyle: { color: t.vizAxis } },
    }] as EChartsOption["series"],
    ...(type === "donut" ? { graphic: [{ type: "text", left: "center", top: "middle", style: { text: `${ctx.labels.total}\n${formatCompact(total, unit, ctx.fmt)}`, align: "center", fill: t.text, font: `${font.weight.semibold} ${font.size.md}px ${FONT_FAMILY}`, lineHeight: font.size.lg + space[1] } }] } : {}),
  };
  return { option, summary: describe(ctx, arranged.rows.length, `${ctx.labels.total}: ${formatFull(total, unit, ctx.fmt)}. ${extremes(ctx, arranged.rows)}`) };
}

function treemap(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { columns, t, type } = ctx;
  const positive = positiveParts(note, chartRows(ctx.input.dataset, columns));
  if (!positive.length) return refuse(type, "composition_has_no_positive_parts");
  const arranged = arrange(positive, ctx.input.query, columns, ctx.labels, ctx.fmt.locale);
  if (arranged.folded) note("folded_into_other", { count: arranged.folded });
  const unit = columns.metrics[0].unit;
  const keyed = colorsWithCollisions(arranged.primaryKeys, ctx.input.theme, ctx.input.colorsFor);
  const total = arranged.rows.reduce((sum, row) => sum + (row.values[0] ?? 0), 0);
  const data = arranged.primaryKeys.map((key, i) => {
    const rows = arranged.rows.filter((row) => row.keys[0] === key);
    const value = rows.reduce((sum, row) => sum + (row.values[0] ?? 0), 0);
    const node: Record<string, unknown> = {
      name: dimLabel(ctx, 0, key), value, rows: rows.length === 1 ? rows[0].sources : [],
      // A treemap paints a parent's header band with its borderColor: keep it the category color.
      itemStyle: { color: keyed[i].color, borderColor: keyed[i].color, ...(keyed[i].collides ? { decal: hatch(t.vizStrong) } : {}) },
      label: { color: labelOn(ctx, keyed[i].color) },
      upperLabel: { color: labelOn(ctx, keyed[i].color) },
    };
    if (columns.dims.length === 2) node.children = rows.map((row) => ({ name: dimLabel(ctx, 1, row.keys[1]), value: row.values[0], rows: row.sources, itemStyle: { color: keyed[i].color }, label: { color: labelOn(ctx, keyed[i].color) } }));
    return node;
  });
  const top = topSpace(ctx);
  const option: EChartsOption = {
    title: titleOption(ctx),
    tooltip: {
      ...tooltipBase(ctx, "item"),
      formatter: (params: unknown) => {
        const p = params as { treePathInfo: Array<{ name: string }>; value: number; color: string };
        const path = p.treePathInfo.slice(1).map((entry) => entry.name).join(" › ");
        return head(path) + line(p.color, ctx.labels.metric(columns.metrics[0].id), formatFull(p.value, unit, ctx.fmt)) + line(null, ctx.labels.share, studio.formatPercent(p.value / total, ctx.fmt.locale));
      },
    },
    series: [{
      type: "treemap", top, left: 0, right: 0, bottom: 0, roam: false, nodeClick: false, breadcrumb: { show: false },
      data, leafDepth: columns.dims.length === 2 ? 2 : 1,
      itemStyle: { borderColor: t.surface, borderWidth: 2, gapWidth: 2 },
      levels: [{ itemStyle: { borderWidth: 0, gapWidth: 2 } }, { itemStyle: { borderWidth: 2, gapWidth: 1 } }, { itemStyle: { borderColor: t.surface, borderWidth: 1, gapWidth: 0 } }],
      label: {
        show: ctx.input.spec.options?.dataLabels !== false, fontFamily: FONT_FAMILY, fontSize: font.size.xs, overflow: "truncate", ellipsis: "…",
        formatter: (p: { name: string; value: number }) => `${p.name}\n${formatCompact(p.value, unit, ctx.fmt)}`,
      },
      upperLabel: { show: columns.dims.length === 2, height: space[5], fontFamily: FONT_FAMILY, fontSize: font.size.xs, overflow: "truncate", ellipsis: "…" },
    }] as EChartsOption["series"],
  };
  return { option, summary: describe(ctx, data.length, `${ctx.labels.total}: ${formatFull(total, unit, ctx.fmt)}.`) };
}

// ---------------------------------------------------------------------------------------------
// Waterfall: start + Σ steps = end, asserted; refuses when the steps cannot reconcile to the total.

function waterfall(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { columns, t, type } = ctx;
  if (ctx.input.dataset.overlapping) return refuse(type, "waterfall_overlapping_rows");
  const query = ctx.input.query;
  if (query.top && !query.top.other) return refuse(type, "waterfall_does_not_reconcile");
  const arranged = arrange(chartRows(ctx.input.dataset, columns), query, columns, ctx.labels, ctx.fmt.locale);
  if (arranged.folded) note("folded_into_other", { count: arranged.folded });
  const steps = arranged.rows.map((row) => row.values[0]);
  if (steps.some((value) => value === null)) return refuse(type, "waterfall_unknown_values");
  const known = steps as number[];
  const start = 0;
  const end = known.reduce((sum, value) => sum + value, start);
  const column = columns.metrics[0].column;
  const total = ctx.input.dataset.totals[column.key] ?? ctx.input.dataset.totals[column.ref];
  if (typeof total === "number" && total !== end) return refuse(type, "waterfall_does_not_reconcile");
  assertWaterfallReconciles(start, known, end);

  const unit = columns.metrics[0].unit;
  const names = [...arranged.rows.map((row) => dimLabel(ctx, 0, row.keys[0])), ctx.labels.end];
  const basePos: number[] = [], baseNeg: number[] = [], visPos: Array<Record<string, unknown>> = [], visNeg: Array<Record<string, unknown>> = [];
  let running = start;
  const push = (a: number, b: number, colorValue: string, meta: Record<string, unknown>) => {
    // interval [lo, hi]; split across zero so samesign stacking draws it exactly
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const pos = hi > 0 ? hi - Math.max(lo, 0) : 0;
    const neg = lo < 0 ? lo - Math.min(hi, 0) : 0;
    basePos.push(lo > 0 ? lo : 0);
    baseNeg.push(hi < 0 ? hi : 0);
    const labelOnPos = Math.abs(pos) >= Math.abs(neg);
    visPos.push({ value: pos || null, itemStyle: { color: colorValue }, ...meta, labelHere: labelOnPos });
    visNeg.push({ value: neg || null, itemStyle: { color: colorValue }, ...meta, labelHere: !labelOnPos });
  };
  arranged.rows.forEach((row, i) => {
    const step = known[i];
    push(running, running + step, step < 0 ? t.negative : t.positive, { step, cumulative: running + step, rows: row.sources });
    running += step;
  });
  push(0, end, t.vizActual, { step: null, cumulative: end, rows: [] });
  const showLabels = ctx.input.spec.options?.dataLabels !== false;
  const visibleLabel = (position: "top" | "bottom") => ({
    show: showLabels, position, ...textStyle(t),
    formatter: (p: { data: { labelHere: boolean; step: number | null; cumulative: number } }) => (!p.data.labelHere ? "" : p.data.step === null ? formatCompact(p.data.cumulative, unit, ctx.fmt) : formatCompact(p.data.step, unit, ctx.fmt, true)),
  });
  const invisible = { itemStyle: { color: "transparent", borderColor: "transparent" }, emphasis: { disabled: true }, silent: true, tooltip: { show: false } };
  const option: EChartsOption = {
    title: titleOption(ctx),
    legend: legend(ctx, false),
    grid: grid(ctx, false),
    xAxis: categoryAxis(ctx, names, {}, { time: columns.dims[0]?.ref.id === "date" }) as EChartsOption["xAxis"],
    yAxis: valueAxis(ctx, unit) as EChartsOption["yAxis"],
    tooltip: {
      ...tooltipBase(ctx, "item"),
      formatter: (params: unknown) => {
        const p = params as { name: string; data: { step: number | null; cumulative: number } };
        if (p.data.step === null) return head(p.name) + line(null, ctx.labels.total, formatFull(p.data.cumulative, unit, ctx.fmt));
        return head(p.name) + line(null, p.data.step < 0 ? ctx.labels.decrease : ctx.labels.increase, formatFull(p.data.step, unit, ctx.fmt, true)) + line(null, ctx.labels.total, formatFull(p.data.cumulative, unit, ctx.fmt));
      },
    },
    series: [
      { type: "bar", name: "basePos", stack: "wf", stackStrategy: "samesign", data: basePos, ...invisible },
      { type: "bar", name: "baseNeg", stack: "wf", stackStrategy: "samesign", data: baseNeg, ...invisible },
      { type: "bar", name: ctx.labels.increase, stack: "wf", stackStrategy: "samesign", data: visPos, barMaxWidth: space[9], label: visibleLabel("top") },
      { type: "bar", name: ctx.labels.decrease, stack: "wf", stackStrategy: "samesign", data: visNeg, barMaxWidth: space[9], label: visibleLabel("bottom") },
    ] as EChartsOption["series"],
  };
  return { option, summary: describe(ctx, known.length, `${ctx.labels.start}: ${formatFull(start, unit, ctx.fmt)}. ${ctx.labels.end}: ${formatFull(end, unit, ctx.fmt)}.`) };
}

// ---------------------------------------------------------------------------------------------
// Heatmaps

function visualMap(ctx: Ctx, values: number[], unit: Unit | undefined) {
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const diverging = min < 0 && max > 0;
  const bound = Math.max(Math.abs(min), Math.abs(max)) || 1;
  return {
    type: "continuous" as const,
    min: diverging ? -bound : min,
    max: diverging ? bound : max || 1,
    calculable: false,
    orient: "horizontal" as const,
    left: "center",
    bottom: 0,
    itemHeight: space[10] * 2,
    itemWidth: space[3],
    text: [formatCompact(diverging ? bound : max, unit, ctx.fmt), formatCompact(diverging ? -bound : min, unit, ctx.fmt)],
    textStyle: textStyle(ctx.t),
    inRange: { color: diverging ? divergingRamp(ctx.input.theme) : sequentialRamp(ctx.input.theme) },
  };
}

function calendar(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { columns, t, type } = ctx;
  const rows = chartRows(ctx.input.dataset, columns).filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.keys[0]));
  if (!rows.length) return refuse(type, "needs_daily_granularity");
  const unknown = rows.filter((row) => row.values[0] === null).length;
  if (unknown) note("unknown_values_dropped", { count: unknown });
  const known = rows.filter((row) => row.values[0] !== null);
  const days = rows.map((row) => row.keys[0]).sort();
  const years = [...new Set(days.map((day) => day.slice(0, 4)))];
  const spanDays = (Date.parse(days[days.length - 1]) - Date.parse(days[0])) / 86_400_000;
  if (years.length > 3) return refuse(type, "calendar_range_too_long");
  const ranges: Array<string | string[]> = spanDays <= 366 ? [[days[0], days[days.length - 1]]] : years;
  const unit = columns.metrics[0].unit;
  const top = topSpace(ctx);
  const available = (ctx.input.size?.height ?? 320) - top - space[5] - LEGEND_SPACE;
  const band = Math.max(space[10], Math.floor(available / ranges.length));
  const calendars = ranges.map((range, i) => ({
    range, top: top + space[5] + i * band, height: band - (ranges.length > 1 ? space[5] : 0), left: space[8], right: space[4], cellSize: ["auto", "auto"],
    orient: "horizontal" as const,
    itemStyle: { color: t.surface, borderColor: t.vizGrid, borderWidth: 1 },
    splitLine: { lineStyle: { color: t.vizAxis } },
    dayLabel: { ...textStyle(t), firstDay: 1, nameMap: ctx.fmt.locale.startsWith("zh") ? "ZH" : "EN" },
    monthLabel: { ...textStyle(t), nameMap: ctx.fmt.locale.startsWith("zh") ? "ZH" : "EN" },
    yearLabel: { show: ranges.length > 1, ...textStyle(t) },
  }));
  const series = ranges.map((range, i) => ({
    type: "heatmap", coordinateSystem: "calendar", calendarIndex: i,
    data: known.filter((row) => (Array.isArray(range) ? true : row.keys[0].startsWith(range))).map((row) => ({ value: [row.keys[0], row.values[0]], rows: row.sources })),
  }));
  const option: EChartsOption = {
    title: titleOption(ctx),
    tooltip: {
      ...tooltipBase(ctx, "item"),
      formatter: (params: unknown) => {
        const p = params as { value: [string, number]; color: string };
        return head(studio.formatDate(p.value[0], ctx.fmt.locale, "day")) + line(p.color, ctx.labels.metric(columns.metrics[0].id), formatFull(p.value[1], unit, ctx.fmt));
      },
    },
    visualMap: visualMap(ctx, known.map((row) => row.values[0] as number), unit),
    calendar: calendars as EChartsOption["calendar"],
    series: series as EChartsOption["series"],
  };
  return { option, summary: describe(ctx, known.length, extremes(ctx, known)) };
}

function matrix(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { columns, t } = ctx;
  const arranged = arrange(chartRows(ctx.input.dataset, columns), ctx.input.query, columns, ctx.labels, ctx.fmt.locale);
  if (arranged.folded) note("folded_into_other", { count: arranged.folded });
  const xs = arranged.primaryKeys;
  const ys = uniqueKeys(arranged.rows, 1);
  const unit = columns.metrics[0].unit;
  const known = arranged.rows.filter((row) => row.values[0] !== null);
  const unknown = arranged.rows.length - known.length;
  if (unknown) note("unknown_values_dropped", { count: unknown });
  const top = topSpace(ctx);
  const option: EChartsOption = {
    title: titleOption(ctx),
    grid: { ...grid(ctx, true), top: top + space[2], bottom: LEGEND_SPACE },
    xAxis: categoryAxis(ctx, xs.map((key) => dimLabel(ctx, 0, key)), { splitArea: { show: false } }) as EChartsOption["xAxis"],
    yAxis: categoryAxis(ctx, ys.map((key) => dimLabel(ctx, 1, key)), { splitArea: { show: false } }) as EChartsOption["yAxis"],
    visualMap: visualMap(ctx, known.map((row) => row.values[0] as number), unit),
    tooltip: {
      ...tooltipBase(ctx, "item"),
      formatter: (params: unknown) => {
        const p = params as { data: { value: [number, number, number] }; color: string };
        const [x, y, v] = p.data.value;
        return head(`${dimLabel(ctx, 0, xs[x])} · ${dimLabel(ctx, 1, ys[y])}`) + line(p.color, ctx.labels.metric(columns.metrics[0].id), formatFull(v, unit, ctx.fmt));
      },
    },
    series: [{
      type: "heatmap",
      data: known.map((row) => ({ value: [xs.indexOf(row.keys[0]), ys.indexOf(row.keys[1]), row.values[0]], rows: row.sources })),
      itemStyle: { borderColor: t.surface, borderWidth: 1 },
      label: { show: ctx.input.spec.options?.dataLabels === true, ...textStyle(t), color: t.vizStrong, formatter: (p: { data: { value: [number, number, number] } }) => formatCompact(p.data.value[2], unit, ctx.fmt) },
    }] as EChartsOption["series"],
  };
  return { option, summary: describe(ctx, known.length) };
}

// ---------------------------------------------------------------------------------------------
// Sankey: only from actual money flows (income sources → total → spending, plus surplus or deficit).

function sankey(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { t, type, input } = ctx;
  if (input.dataset.overlapping) return refuse(type, "sankey_overlapping_rows");
  const dimIndex = input.dataset.columns.findIndex((column) => column.kind === "dimension");
  const incomeIndex = input.dataset.columns.findIndex((column) => column.kind === "metric" && column.ref === "total_income");
  const spendingIndex = input.dataset.columns.findIndex((column) => column.kind === "metric" && column.ref === "total_spending");
  if (dimIndex < 0 || (incomeIndex < 0 && spendingIndex < 0)) return refuse(type, "sankey_needs_flow_columns");
  const ref = input.query.dimensions[0] ?? { id: input.dataset.columns[dimIndex].ref as studio.DimensionId };
  const label = (key: string) => keyLabel(ref, key, ctx.labels, ctx.fmt.locale);
  const value = (row: studio.CellValue[], index: number) => (index >= 0 && typeof row[index] === "number" ? (row[index] as number) : null);
  const nodes = new Map<string, { name: string; label: string; color: string; rows: number[] }>();
  const links: Array<{ source: string; target: string; value: number; rows: number[] }> = [];
  const TOTAL = "total";
  let income = 0, spending = 0, negatives = 0, unknown = 0;
  input.dataset.rows.forEach((row, rowIndex) => {
    const key = row[dimIndex] === null ? "" : String(row[dimIndex]);
    for (const [index, side] of [[incomeIndex, "in"], [spendingIndex, "out"]] as const) {
      const amount = value(row, index);
      if (index < 0) continue;
      if (amount === null) { unknown++; continue; }
      if (amount < 0) { negatives++; continue; }
      if (amount === 0) continue;
      const id = `${side}:${key}`;
      nodes.set(id, { name: id, label: label(key), color: categoryColor(key, input.theme, input.colorsFor), rows: [rowIndex] });
      if (side === "in") { income += amount; links.push({ source: id, target: TOTAL, value: amount, rows: [rowIndex] }); }
      else { spending += amount; links.push({ source: TOTAL, target: id, value: amount, rows: [rowIndex] }); }
    }
  });
  if (negatives) note("negative_groups_dropped", { count: negatives });
  if (unknown) note("unknown_values_dropped", { count: unknown });
  if (!links.length) return refuse(type, "no_data");
  nodes.set(TOTAL, { name: TOTAL, label: ctx.labels.total, color: t.vizActual, rows: [] });
  const balance = income - spending;
  if (balance > 0) {
    nodes.set("surplus", { name: "surplus", label: ctx.labels.surplus, color: t.positive, rows: [] });
    links.push({ source: TOTAL, target: "surplus", value: balance, rows: [] });
  } else if (balance < 0) {
    nodes.set("deficit", { name: "deficit", label: ctx.labels.deficit, color: t.negative, rows: [] });
    links.push({ source: "deficit", target: TOTAL, value: -balance, rows: [] });
  }
  // The diagram balances by construction: Σ into Total = Σ out of Total.
  const inflow = links.filter((link) => link.target === TOTAL).reduce((sum, link) => sum + link.value, 0);
  const outflow = links.filter((link) => link.source === TOTAL).reduce((sum, link) => sum + link.value, 0);
  if (inflow !== outflow) return refuse(type, "sankey_does_not_balance");
  const conceptual = input.spec.options?.conceptual === true;
  if (conceptual) note("conceptual");
  const subtitle = conceptual ? ctx.labels.conceptual : undefined;
  const unit: Unit = "money";
  const nodeLabel = (name: string) => nodes.get(name)?.label ?? name;
  const option: EChartsOption = {
    title: titleOption(ctx, subtitle),
    tooltip: {
      ...tooltipBase(ctx, "item"),
      formatter: (params: unknown) => {
        const p = params as { dataType: "node" | "edge"; name: string; value: number; data: { source?: string; target?: string } };
        if (p.dataType === "edge") return head(`${nodeLabel(p.data.source as string)} → ${nodeLabel(p.data.target as string)}`) + line(null, "", formatFull(p.value, unit, ctx.fmt));
        return head(nodeLabel(p.name)) + line(null, "", formatFull(p.value, unit, ctx.fmt));
      },
    },
    series: [{
      type: "sankey",
      top: topSpace(ctx, subtitle) + space[2], bottom: space[2], left: space[1], right: LABEL_WIDTH + space[4],
      nodeAlign: "justify", nodeGap: space[4], nodeWidth: space[3], draggable: false, layoutIterations: 32,
      data: [...nodes.values()].map((node) => ({ name: node.name, rows: node.rows, itemStyle: { color: node.color, borderColor: node.color } })),
      links: links.map((link) => ({ ...link, lineStyle: { color: "gradient", opacity: conceptual ? 0.18 : 0.32, ...(conceptual ? { type: "dashed" } : {}) } })),
      label: { ...textStyle(t), color: t.text, width: LABEL_WIDTH, overflow: "truncate", ellipsis: "…", formatter: (p: { name: string; value: number }) => `${nodeLabel(p.name)}  ${formatCompact(p.value, unit, ctx.fmt)}` },
      labelLayout: { hideOverlap: true },
      emphasis: { focus: "adjacency" },
    }] as EChartsOption["series"],
  };
  const flows = `${ctx.labels.income}: ${formatFull(income, unit, ctx.fmt)}. ${ctx.labels.spending}: ${formatFull(spending, unit, ctx.fmt)}. ${balance >= 0 ? ctx.labels.surplus : ctx.labels.deficit}: ${formatFull(Math.abs(balance), unit, ctx.fmt)}.`;
  return { option, summary: describe(ctx, nodes.size - 1, `${flows}${conceptual ? ` ${ctx.labels.conceptual}.` : ""}`) };
}

// ---------------------------------------------------------------------------------------------
// Scatter and radar

function scatter(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { columns, t, type } = ctx;
  if (columns.metrics.length !== 2) return refuse(type, "metric_count");
  const rows = chartRows(ctx.input.dataset, columns);
  const known = rows.filter((row) => row.values[0] !== null && row.values[1] !== null);
  if (rows.length - known.length) note("unknown_values_dropped", { count: rows.length - known.length });
  if (!known.length) return refuse(type, "no_data");
  const [ux, uy] = [columns.metrics[0].unit, columns.metrics[1].unit];
  const keyed = colorsWithCollisions(known.map((row) => row.keys[0]), ctx.input.theme, ctx.input.colorsFor);
  const top = topSpace(ctx);
  const option: EChartsOption = {
    title: titleOption(ctx),
    grid: { ...grid(ctx, false), top: top + space[6], bottom: space[7], right: ctx.input.spec.options?.dataLabels ? LABEL_WIDTH : space[6] },
    xAxis: valueAxis(ctx, ux, { name: metricName(ctx, 0), nameLocation: "middle", nameGap: space[6], nameTextStyle: textStyle(t), splitLine: { lineStyle: { color: t.vizGrid } }, boundaryGap: ["0%", "8%"] }) as EChartsOption["xAxis"],
    yAxis: valueAxis(ctx, uy, { name: metricName(ctx, 1), nameTextStyle: { ...textStyle(t), align: "left" } }) as EChartsOption["yAxis"],
    tooltip: {
      ...tooltipBase(ctx, "item"),
      formatter: (params: unknown) => {
        const p = params as { name: string; value: [number, number]; color: string };
        return head(p.name) + line(p.color, metricName(ctx, 0), formatFull(p.value[0], ux, ctx.fmt)) + line(null, metricName(ctx, 1), formatFull(p.value[1], uy, ctx.fmt));
      },
    },
    series: [{
      type: "scatter",
      symbolSize: space[3],
      data: known.map((row, i) => ({ name: dimLabel(ctx, 0, row.keys[0]), value: [row.values[0], row.values[1]], rows: row.sources, itemStyle: { color: keyed[i].color, opacity: 0.85, borderColor: t.surface, borderWidth: 1 } })),
      label: { show: ctx.input.spec.options?.dataLabels === true, position: "right", ...textStyle(t), width: LABEL_WIDTH, overflow: "truncate", ellipsis: "…", formatter: "{b}" },
    }] as EChartsOption["series"],
  };
  return { option, summary: describe(ctx, known.length) };
}

const RADAR_MAX_SERIES = 6;

function radar(ctx: Ctx, note: Note): { option: EChartsOption; summary: string } | ChartRefusal {
  const { columns, t, type, input } = ctx;
  const normalize = input.spec.options?.normalize ?? "none";
  const units = new Set(columns.metrics.map((metric) => metric.unit));
  if (units.size > 1 && normalize === "none") return refuse(type, "mixed_units_need_normalization");
  const arranged = arrange(chartRows(input.dataset, columns), input.query, columns, ctx.labels, ctx.fmt.locale);
  let rows = arranged.rows;
  if (rows.length > RADAR_MAX_SERIES) { note("rows_limited", { count: RADAR_MAX_SERIES }); rows = rows.slice(0, RADAR_MAX_SERIES); }
  const metricCount = columns.metrics.length;
  const scale = columns.metrics.map((metric, m) => {
    if (normalize === "index_to_max") return Math.max(...rows.map((row) => Math.abs(row.values[m] ?? 0))) || 1;
    if (normalize === "percent_of_total") {
      const total = input.dataset.totals[metric.column.key] ?? input.dataset.totals[metric.id];
      return Math.abs(typeof total === "number" && total !== 0 ? total : rows.reduce((sum, row) => sum + (row.values[m] ?? 0), 0)) || 1;
    }
    return 1;
  });
  if (normalize === "index_to_max") note("normalized_index");
  if (normalize === "percent_of_total") note("normalized_share");
  const scaled = rows.map((row) => row.values.map((value, m) => (value === null ? null : value / scale[m])));
  const all = scaled.flat().filter((value): value is number => value !== null);
  if (!all.length) return refuse(type, "no_data");
  const max = Math.max(...all, 0) || 1;
  const min = Math.min(...all, 0);
  const keyed = colorsWithCollisions(rows.map((row) => row.keys[0]), input.theme, input.colorsFor);
  if (keyed.some((entry) => entry.collides)) note("color_shared");
  const subtitle = normalize === "index_to_max" ? ctx.labels.normalizedIndex : normalize === "percent_of_total" ? ctx.labels.normalizedShare : undefined;
  const legendShown = hasLegend(ctx, rows.length, rows.length > 1);
  const top = topSpace(ctx, subtitle);
  const option: EChartsOption = {
    title: titleOption(ctx, subtitle),
    legend: legend(ctx, legendShown),
    radar: {
      center: ["50%", `${50 + (top - (legendShown ? LEGEND_SPACE : 0)) / 8}%`], radius: "58%",
      indicator: columns.metrics.map((metric) => ({ name: ctx.labels.metric(metric.id), max: normalize === "none" ? max * 1.05 : Math.max(1, max), min })),
      axisName: { ...textStyle(t), width: LABEL_WIDTH, overflow: "truncate", ellipsis: "…" },
      splitLine: { lineStyle: { color: t.vizGrid } },
      splitArea: { show: false },
      axisLine: { lineStyle: { color: t.vizAxis } },
    },
    tooltip: {
      ...tooltipBase(ctx, "item"),
      formatter: (params: unknown) => {
        const p = params as { name: string; dataIndex: number; color: string; data: { raw: Array<number | null> } };
        return head(p.name) + columns.metrics.map((metric, m) => line(m === 0 ? p.color : null, ctx.labels.metric(metric.id), formatFull(p.data.raw[m], metric.unit, ctx.fmt))).join("");
      },
    },
    series: [{
      type: "radar",
      symbolSize: space[1] + 1,
      data: rows.map((row, i) => ({
        name: dimLabel(ctx, 0, row.keys[0]), value: scaled[i].map((value) => value ?? 0), raw: row.values, rows: row.sources,
        lineStyle: { color: keyed[i].color, width: 2, ...(keyed[i].collides ? { type: "dashed" } : {}) },
        itemStyle: { color: keyed[i].color },
        areaStyle: { color: keyed[i].color, opacity: 0.12 },
      })),
    }] as EChartsOption["series"],
  };
  return { option, summary: describe(ctx, rows.length, `${metricCount} measures.`) };
}

// ---------------------------------------------------------------------------------------------
// KPI cards (graphic elements, for exports; the screen renders the same figures as HTML cards).

export interface KpiFigure { id: string; label: string; value: string; raw: number | null; comparison: string | null; change: string | null; direction: "up" | "down" | "flat" | null }

export function kpiFigures(input: Pick<ChartInput, "query" | "dataset" | "currency" | "exponent" | "locale" | "labels">): KpiFigure[] {
  const labels = mergeLabels(input.labels);
  const fmt = { currency: input.currency, exponent: input.exponent, locale: input.locale };
  const columns = resolveColumns(input.query, input.dataset);
  const row = input.dataset.rows[0] ?? [];
  return columns.metrics.map((metric) => {
    const value = typeof row[metric.index] === "number" ? (row[metric.index] as number) : null;
    const previous = metric.comparison === null ? null : typeof row[metric.comparison] === "number" ? (row[metric.comparison] as number) : null;
    const changeColumn = metric.change === null ? undefined : input.dataset.columns[metric.change];
    const changeValue = metric.change === null ? null : typeof row[metric.change] === "number" ? (row[metric.change] as number) : null;
    const delta = changeValue ?? (value !== null && previous !== null ? value - previous : null);
    return {
      id: metric.id,
      label: labels.metric(metric.id),
      value: formatFull(value, metric.unit, fmt),
      raw: value,
      comparison: previous === null ? null : formatFull(previous, metric.unit, fmt),
      change: delta === null ? null : formatFull(delta, changeColumn?.unit ?? metric.unit, fmt, true),
      direction: delta === null ? null : delta > 0 ? "up" : delta < 0 ? "down" : "flat",
    };
  });
}

function kpi(ctx: Ctx): { option: EChartsOption; summary: string } | ChartRefusal {
  const { t } = ctx;
  const figures = kpiFigures(ctx.input);
  if (!figures.length) return refuse(ctx.type, "no_data");
  const width = ctx.input.size?.width ?? 640;
  const top = topSpace(ctx);
  const perRow = Math.min(figures.length, width < 480 ? 1 : width < 760 ? 2 : 3);
  const gap = space[3];
  const cardWidth = (width - gap * (perRow - 1)) / perRow;
  const cardHeight = space[10] + space[8] + (figures.some((figure) => figure.change) ? space[5] : 0);
  const elements = figures.map((figure, i) => {
    const x = (i % perRow) * (cardWidth + gap);
    const y = top + Math.floor(i / perRow) * (cardHeight + gap);
    const arrow = figure.direction === "up" ? "▲" : figure.direction === "down" ? "▼" : "■";
    const children: Record<string, unknown>[] = [
      { type: "rect", shape: { x: 0, y: 0, width: cardWidth, height: cardHeight, r: 12 }, style: { fill: t.surfaceMuted, stroke: t.border, lineWidth: 1 } },
      { type: "text", x: space[4], y: space[4], style: { text: figure.label, fill: t.textMuted, font: `${font.weight.medium} ${font.size.sm}px ${FONT_FAMILY}`, width: cardWidth - space[7], overflow: "truncate", ellipsis: "…" } },
      { type: "text", x: space[4], y: space[4] + space[6], style: { text: figure.value, fill: t.text, font: `${font.weight.semibold} ${font.size["2xl"]}px ${FONT_FAMILY}`, width: cardWidth - space[7], overflow: "truncate" } },
    ];
    if (figure.change) children.push({ type: "text", x: space[4], y: cardHeight - space[4] - font.size.xs, style: { text: `${arrow} ${figure.change}${figure.comparison ? ` · ${ctx.labels.comparisonOf(figure.comparison)}` : ""}`, fill: t.textMuted, font: `${font.size.xs}px ${FONT_FAMILY}`, width: cardWidth - space[7], overflow: "truncate" } });
    return { type: "group", x, y, children };
  });
  const option: EChartsOption = { title: titleOption(ctx), graphic: { elements } as EChartsOption["graphic"] };
  const summary = `${ctx.input.title ? `${ctx.input.title}. ` : ""}${figures.map((figure) => `${figure.label}: ${figure.value}${figure.change ? ` (${figure.change})` : ""}`).join("; ")}.`;
  return { option, summary };
}

