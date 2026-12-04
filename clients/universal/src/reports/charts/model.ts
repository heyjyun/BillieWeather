// Dataset → chart rows. Pure helpers shared by the option builder, the data table and compatibility:
// column resolution, display labels (time granularity, Other, uncategorized), unit-aware formatting
// through the shared Reports formatters, sorting and Top-N with an "Other" fold. Nothing here
// recomputes a figure: folding only sums additive metrics the engine already produced; a
// non-additive metric (a ratio) in a folded row is unknown (null), never an average of averages.
// Deep import: the @billie/reporting root also re-exports the export engine (pdf-lib), which charts must not bundle.
import * as studio from "../../../../../packages/reporting/src/studio";
import { OTHER_KEYS, UNCATEGORIZED_KEYS } from "./palette";

type Dataset = studio.Dataset;
type Query = studio.Query;
type ResultColumn = studio.ResultColumn;
type DimensionRef = studio.DimensionRef;
type Granularity = studio.Granularity;
export type Unit = "money" | "percent" | "count" | "ratio";

export const OTHER_KEY = "__other__";

export interface ChartLabels {
  metric(id: string): string;
  dimension(id: string): string;
  /** Display text for a dimension key (category, account…); return undefined to show the key itself. */
  value(dimensionId: string, key: string): string | undefined;
  other: string;
  uncategorized: string;
  comparisonOf(name: string): string;
  change: string;
  total: string;
  income: string;
  spending: string;
  surplus: string;
  deficit: string;
  start: string;
  end: string;
  increase: string;
  decrease: string;
  conceptual: string;
  normalizedIndex: string;
  normalizedShare: string;
  share: string;
  showTable: string;
  hideTable: string;
  loading: string;
  notes: Record<string, string>;
  types: Record<string, string>;
}

const humanize = (id: string) => id.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export const DEFAULT_LABELS: ChartLabels = {
  metric: humanize,
  dimension: humanize,
  value: () => undefined,
  other: "Other",
  uncategorized: "Uncategorized",
  comparisonOf: (name) => `${name} (comparison)`,
  change: "Change",
  total: "Total",
  income: "Income",
  spending: "Spending",
  surplus: "Surplus",
  deficit: "Deficit",
  start: "Start",
  end: "End",
  increase: "Increase",
  decrease: "Decrease",
  conceptual: "Conceptual allocation, not recorded money flows",
  normalizedIndex: "Indexed to each measure's maximum (100 = highest)",
  normalizedShare: "Share of each measure's total",
  share: "Share",
  showTable: "Show data table",
  hideTable: "Hide data table",
  loading: "Loading chart",
  notes: {
    negative_groups_dropped: "{count} group(s) with a negative net amount are not shown; a part-of-whole chart cannot show them.",
    unknown_values_dropped: "{count} value(s) are unknown (for example a missing exchange rate) and are not shown.",
    folded_into_other: "{count} smaller group(s) are combined into Other.",
    rows_limited: "Only the first {count} groups are shown; the data table lists all of them.",
    overlapping: "Groups overlap (an entry can belong to several), so they do not add up to the total.",
    incomplete: "Some data is missing or approximate.",
    conceptual: "Conceptual allocation, not recorded money flows.",
    normalized_index: "Values are indexed to each measure's maximum.",
    normalized_share: "Values are shares of each measure's total.",
    color_shared: "Some groups share a color; patterns and labels tell them apart.",
    refused: "This chart type cannot show this data without misleading. Choose another visualization or view the table.",
  },
  types: {
    bar: "Bar chart", bar_horizontal: "Horizontal bar chart", bar_grouped: "Grouped bar chart", bar_stacked: "Stacked bar chart",
    bar_stacked_100: "100% stacked bar chart", line: "Line chart", area: "Area chart", area_stacked: "Stacked area chart",
    pie: "Pie chart", donut: "Donut chart", treemap: "Treemap", waterfall: "Waterfall chart", calendar_heatmap: "Calendar heatmap",
    matrix_heatmap: "Heatmap", sankey: "Money flow (Sankey) diagram", scatter: "Scatter plot", radar: "Radar chart",
    table: "Table", pivot: "Pivot table", kpi: "Key figures",
  },
};

export function mergeLabels(partial?: Partial<ChartLabels>): ChartLabels {
  if (!partial) return DEFAULT_LABELS;
  return { ...DEFAULT_LABELS, ...partial, notes: { ...DEFAULT_LABELS.notes, ...partial.notes }, types: { ...DEFAULT_LABELS.types, ...partial.types } };
}

export function noteText(labels: ChartLabels, key: string, params: Record<string, string | number> = {}): string {
  const template = labels.notes[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ""));
}

export interface FormatContext { currency: string; exponent: number; locale: string }

export function unitOf(column: ResultColumn | undefined): Unit | undefined {
  if (!column) return undefined;
  if (column.unit) return column.unit;
  return (studio.metric(column.ref)?.unit as Unit | undefined) ?? undefined;
}

export function formatFull(value: number | null | undefined, unit: Unit | undefined, ctx: FormatContext, signed = false): string {
  return studio.formatValue(value ?? null, unit, ctx, { signed });
}

export function formatCompact(value: number | null | undefined, unit: Unit | undefined, ctx: FormatContext, signed = false): string {
  if (unit === "percent" || unit === "ratio") return studio.formatPercent(value ?? null, ctx.locale, { digits: 0, signed });
  if (unit === "money") return studio.formatMoney(value ?? null, ctx.currency, ctx.exponent, ctx.locale, { compact: true, signed });
  if (value === null || value === undefined || !Number.isFinite(value)) return studio.UNKNOWN;
  try { return new Intl.NumberFormat(ctx.locale, { notation: "compact", maximumFractionDigits: 1, ...(signed ? { signDisplay: "exceptZero" as const } : {}) }).format(value); }
  catch { return studio.formatCount(value, ctx.locale); }
}

/** Localized label for a time bucket key (day 2026-12-03 · week 2026-11-30 · month 2026-12 · quarter 2026-Q4 · year 2026). */
export function timeLabel(key: string, granularity: Granularity | undefined, locale: string): string {
  const quarter = /^(\d{4})-Q([1-4])$/.exec(key);
  if (quarter) return `Q${quarter[2]} ${quarter[1]}`;
  if (/^\d{4}$/.test(key)) return key;
  if (/^\d{4}-\d{2}$/.test(key)) return studio.formatDate(key, locale, "month");
  if (granularity === "month") return studio.formatDate(key, locale, "month");
  if (granularity === "year") return studio.formatDate(key, locale, "year");
  if (granularity === "quarter") return studio.formatDate(key, locale, "quarter");
  return studio.formatDate(key, locale, "day");
}

export function isOtherKey(key: string): boolean {
  return OTHER_KEYS.has(key);
}

export function keyLabel(ref: DimensionRef | undefined, key: string, labels: ChartLabels, locale: string): string {
  if (isOtherKey(key)) return labels.other;
  if (!ref) return key;
  if (ref.id === "date") return timeLabel(key, ref.granularity, locale);
  const custom = labels.value(ref.id, key);
  if (custom !== undefined) return custom;
  if (ref.id === "category" && UNCATEGORIZED_KEYS.has(key)) return labels.uncategorized;
  return key === "" ? studio.UNKNOWN : key;
}

/** Resolved columns of a dataset for a query: dimension columns, then per metric its value, comparison and change column. */
export interface Columns {
  dims: Array<{ index: number; column: ResultColumn; ref: DimensionRef }>;
  metrics: Array<{ id: string; index: number; column: ResultColumn; unit: Unit | undefined; comparison: number | null; change: number | null }>;
}

export function resolveColumns(query: Query, dataset: Dataset): Columns {
  const dims: Columns["dims"] = [];
  dataset.columns.forEach((column, index) => {
    if (column.kind !== "dimension") return;
    const ref = query.dimensions[dims.length] ?? { id: column.ref as DimensionRef["id"] };
    dims.push({ index, column, ref: ref.id === column.ref ? ref : { id: column.ref as DimensionRef["id"] } });
  });
  const find = (kind: ResultColumn["kind"], ref: string) => dataset.columns.findIndex((column) => column.kind === kind && column.ref === ref);
  const wanted = query.metrics.length ? query.metrics : dataset.columns.filter((column) => column.kind === "metric").map((column) => column.ref);
  const metrics: Columns["metrics"] = [];
  for (const id of wanted) {
    const index = find("metric", id);
    if (index < 0) continue;
    const comparison = find("comparison", id);
    const change = find("change", id);
    metrics.push({ id, index, column: dataset.columns[index], unit: unitOf(dataset.columns[index]), comparison: comparison < 0 ? null : comparison, change: change < 0 ? null : change });
  }
  return { dims, metrics };
}

/** One chart row: its dimension keys, metric values (query order), comparison values and source rows. */
export interface ChartRow {
  keys: string[];
  values: Array<number | null>;
  compare: Array<number | null>;
  /** Dataset row indices this row stands for (empty for nothing, several for Other). */
  sources: number[];
}

const num = (cell: unknown): number | null => (typeof cell === "number" && Number.isFinite(cell) ? cell : null);

export function chartRows(dataset: Dataset, columns: Columns): ChartRow[] {
  return dataset.rows.map((row, rowIndex) => ({
    keys: columns.dims.map((dim) => (row[dim.index] === null || row[dim.index] === undefined ? "" : String(row[dim.index]))),
    values: columns.metrics.map((metric) => num(row[metric.index])),
    compare: columns.metrics.map((metric) => (metric.comparison === null ? null : num(row[metric.comparison]))),
    sources: [rowIndex],
  }));
}

function sumKnown(values: Array<number | null>): number | null {
  if (values.some((value) => value === null)) return null;
  return values.reduce<number>((total, value) => total + (value as number), 0);
}

/** Folds rows into one Other row per remaining key tuple; additive metrics sum, others become unknown. */
export function foldRows(rows: ChartRow[], keyIndex: number, metricIds: string[]): ChartRow[] {
  const groups = new Map<string, ChartRow[]>();
  for (const row of rows) {
    const keys = row.keys.map((key, i) => (i === keyIndex ? OTHER_KEY : key));
    const id = JSON.stringify(keys);
    groups.set(id, [...(groups.get(id) ?? []), { ...row, keys }]);
  }
  return [...groups.values()].map((group) => ({
    keys: group[0].keys,
    values: metricIds.map((id, m) => (studio.metric(id)?.additive === false ? null : sumKnown(group.map((row) => row.values[m])))),
    compare: metricIds.map((id, m) => (studio.metric(id)?.additive === false ? null : sumKnown(group.map((row) => row.compare[m])))),
    sources: group.flatMap((row) => row.sources),
  }));
}

/** Primary keys in display order after sort, Top-N (+ Other) and an optional hard slice limit. */
export interface Arranged { rows: ChartRow[]; primaryKeys: string[]; folded: number; dropped: number }

export function arrange(rows: ChartRow[], query: Query, columns: Columns, labels: ChartLabels, locale: string, maxPrimary?: number): Arranged {
  const metricIds = columns.metrics.map((metric) => metric.id);
  const sortMetric = Math.max(0, query.sort?.metric ? metricIds.indexOf(query.sort.metric) : 0);
  const primaryRef = columns.dims[0]?.ref;
  const order: string[] = [];
  const weight = new Map<string, number>();
  for (const row of rows) {
    const key = row.keys[0] ?? "";
    if (!weight.has(key)) { order.push(key); weight.set(key, 0); }
    weight.set(key, (weight.get(key) ?? 0) + (row.values[sortMetric] ?? 0));
  }
  let keys = order.filter((key) => !isOtherKey(key));
  const existingOther = order.find(isOtherKey);
  if (query.sort) {
    const direction = query.sort.direction === "asc" ? 1 : -1;
    if (query.sort.by === "label") {
      const label = (key: string) => (primaryRef?.id === "date" ? key : keyLabel(primaryRef, key, labels, locale));
      keys = [...keys].sort((a, b) => direction * label(a).localeCompare(label(b), locale));
    } else {
      keys = [...keys].sort((a, b) => direction * ((weight.get(a) ?? 0) - (weight.get(b) ?? 0)));
    }
  }
  let keep = keys;
  let rest: string[] = [];
  const limit = Math.min(query.top?.n ?? Infinity, maxPrimary ?? Infinity);
  if (keys.length > limit) {
    // Top-N ranks by value (largest first) whatever the display order; display order is preserved.
    const ranked = [...keys].sort((a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0));
    const fold = query.top ? query.top.other : true;
    const room = fold && maxPrimary !== undefined && limit === maxPrimary ? limit - 1 : limit;
    const top = new Set(ranked.slice(0, room));
    keep = keys.filter((key) => top.has(key));
    rest = keys.filter((key) => !top.has(key));
    if (!fold) {
      const dropped = new Set(rest);
      return { rows: rows.filter((row) => !dropped.has(row.keys[0] ?? "")), primaryKeys: keep, folded: 0, dropped: rest.length };
    }
  }
  const restSet = new Set(rest);
  if (existingOther) restSet.add(existingOther);
  const kept = rows.filter((row) => !restSet.has(row.keys[0] ?? ""));
  const folding = rows.filter((row) => restSet.has(row.keys[0] ?? ""));
  const otherRows = folding.length ? foldRows(folding, 0, metricIds) : [];
  const byKey = new Map<string, ChartRow[]>();
  for (const row of kept) byKey.set(row.keys[0] ?? "", [...(byKey.get(row.keys[0] ?? "") ?? []), row]);
  const ordered = keep.flatMap((key) => byKey.get(key) ?? []);
  return { rows: [...ordered, ...otherRows], primaryKeys: otherRows.length ? [...keep, OTHER_KEY] : keep, folded: rest.length, dropped: 0 };
}

export function uniqueKeys(rows: ChartRow[], index: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const key = row.keys[index] ?? "";
    if (!seen.has(key)) { seen.add(key); out.push(key); }
  }
  // Other goes last on every axis.
  return [...out.filter((key) => !isOtherKey(key)), ...out.filter(isOtherKey)];
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}
