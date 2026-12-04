// Cell, note and period formatting for the report view. Figures are formatted, never recomputed; unknown
// (null) values are an em dash, never zero.
import { studio } from "@billie/reporting";
import type { ReportsText } from "../i18n";

type Dataset = studio.Dataset;
type ResultColumn = studio.ResultColumn;
type CellValue = studio.CellValue;

export interface FormatContext { currency: string; exponent: number; locale: string; t: ReportsText }

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH = /^\d{4}-\d{2}$/;

export function unitOf(column: ResultColumn): ResultColumn["unit"] {
  return column.unit ?? (studio.metric(column.ref)?.unit as ResultColumn["unit"] | undefined);
}

export const isNumericColumn = (column: ResultColumn) => column.kind !== "dimension" || column.unit !== undefined;

export function formatNumber(value: number | null, unit: ResultColumn["unit"], ctx: FormatContext, signed = false): string {
  return studio.formatValue(value, unit, ctx, { signed });
}

export function formatDateText(value: string, locale: string): string {
  if (ISO_DAY.test(value)) return studio.formatDate(value, locale, "day");
  if (ISO_MONTH.test(value)) return studio.formatDate(value, locale, "month");
  return value;
}

/** Text for a dimension cell; `key` is the stable key column's value when the dataset has one. */
export function dimensionText(column: ResultColumn, value: CellValue, key: CellValue, ctx: FormatContext): string {
  const { t } = ctx;
  if (value === null || value === undefined || value === "") {
    if (column.ref === "category") return t.x.uncategorized;
    return studio.UNKNOWN;
  }
  const text = String(value);
  const stable = key === null || key === undefined ? text : String(key);
  const columns = t.c.columns as Record<string, string>;
  const quality = t.c.quality as Record<string, string>;
  if (stable === "__other__" || text === "__other__") return t.x.other;
  switch (column.ref) {
    case "date": return formatDateText(text, ctx.locale);
    case "category": return t.category(stable);
    case "transaction_type": case "side": case "flow": return columns[stable] ?? text;
    case "quality_item": return quality[stable] ?? text;
    case "detail": return quality[text] ?? formatDateText(text, ctx.locale);
    default:
      if (["period_start", "period_end", "next_due"].includes(column.key)) return formatDateText(text, ctx.locale);
      if (["side", "flow"].includes(column.key)) return columns[text] ?? text;
      return text;
  }
}

export function columnLabel(column: ResultColumn, t: ReportsText): string {
  const columns = t.c.columns as Record<string, string>;
  const metrics = t.x.metrics as Record<string, string>;
  const dimensions = t.x.dimensions as Record<string, string>;
  if (column.kind === "comparison") return t.f(t.x.comparisonColumn, { label: metrics[column.ref] ?? columns[column.ref] ?? column.ref });
  if (column.kind === "change") return column.key.endsWith("__change_pct") ? columns.change_pct : columns.change;
  if (column.kind === "metric") return metrics[column.ref] ?? columns[column.key] ?? columns[column.ref] ?? humanize(column.key);
  return columns[column.key] ?? dimensions[column.ref] ?? columns[column.ref] ?? humanize(column.key);
}

export function cellText(dataset: Dataset, row: CellValue[], index: number, ctx: FormatContext): string {
  const column = dataset.columns[index];
  const value = row[index];
  if (column.kind === "dimension" && column.unit === undefined) {
    const keyIndex = dataset.columns.findIndex((other) => other.key === `${column.key}__key`);
    return dimensionText(column, value, keyIndex >= 0 ? row[keyIndex] : null, ctx);
  }
  if (typeof value === "string") return value;
  return formatNumber(typeof value === "number" ? value : null, unitOf(column), ctx, column.kind === "change");
}

export const humanize = (id: string) => id.replace(/__/g, " ").replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase());

/** A result/section note (message key + params) as text in the interface language. */
export function noteText(note: { key: string; params?: Record<string, string | number> }, ctx: FormatContext): string {
  const { t } = ctx;
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(note.params ?? {})) {
    params[name] = typeof value === "string" && ISO_DAY.test(value) ? studio.formatDate(value, ctx.locale, "day") : value;
  }
  const template = (t.c.notes as Record<string, string>)[note.key] ?? (t.x.notes as Record<string, string>)[note.key];
  return template ? t.f(template, params) : humanize(note.key);
}

export function rangeText(period: { start: string | null; end: string }, ctx: FormatContext): string {
  const { t } = ctx;
  const end = studio.formatDate(period.end, ctx.locale, "day");
  if (!period.start) return `${t.c.report.allHistory} (${t.f(t.c.report.asOf, { date: end })})`;
  return t.f(t.c.report.range, { start: studio.formatDate(period.start, ctx.locale, "day"), end });
}

/** Dataset without its stable-key columns, for charts (labels stay; keys are only for drill-down/filters). */
const projected = new WeakMap<Dataset, Dataset>();
export function chartDataset(dataset: Dataset): Dataset {
  let hit = projected.get(dataset);
  if (hit) return hit;
  const keep = dataset.columns.map((column, index) => (column.key.endsWith("__key") ? -1 : index)).filter((index) => index >= 0);
  hit = keep.length === dataset.columns.length ? dataset : {
    ...dataset,
    columns: keep.map((index) => dataset.columns[index]),
    rows: dataset.rows.map((row) => keep.map((index) => row[index])),
  };
  projected.set(dataset, hit);
  return hit;
}
