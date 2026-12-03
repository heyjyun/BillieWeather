// Validation of a Report Definition before it is stored, executed or exported. Every definition —
// typed by a person, loaded from a template, or produced by an LLM — goes through validateDefinition.
// It enforces: the schema shape, registry allowlists (metrics, dimensions, visualizations, sections),
// visualization compatibility, bounded literals (no code, SQL, URLs or markup is ever executed), and
// query-complexity / size limits. Authorization and data availability are checked where the data is
// (the fact providers), and availability again by checkAvailability below.
import { REPORT_SCHEMA, type Block, type DimensionRef, type Query, type ReportDefinition, type SectionId, type VisualizationSpec } from "./definition";
import { dimension, metric, visualization, type VisualizationEntry } from "./registry";

export const LIMITS = {
  blocks: 40,
  metricsPerQuery: 8,
  dimensionsPerQuery: 2,
  filtersPerQuery: 12,
  filterValues: 200,
  titleLength: 160,
  textLength: 8000,
  topN: 100,
  transactionRows: 10000,
  definitionBytes: 262_144,
  customRangeDays: 366 * 20,
} as const;

export const SECTIONS: readonly SectionId[] = [
  "executive_summary", "income_expense", "income_sources", "spending_composition", "cash_flow_history",
  "net_worth_history", "assets_liabilities", "budget_vs_actual", "recurring_expenses", "major_changes",
  "merchant_analysis", "transaction_register", "data_quality",
];
const PRESETS = ["this_month", "last_month", "last_3_months", "last_6_months", "last_12_months", "year_to_date", "last_year", "all_time", "custom"];
const COMPARISONS = ["none", "previous_period", "previous_year"];
const GRANULARITIES = ["day", "week", "month", "quarter", "year"];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const BLOCK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const CURRENCY = /^[A-Z]{3}$/;

export interface Issue { path: string; code: string; params?: Record<string, string | number> }
export interface ValidationResult { ok: boolean; issues: Issue[] }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const plainText = (value: unknown, max: number) => typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value);

function validDate(text: unknown): text is string {
  if (typeof text !== "string" || !ISO_DATE.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** Visualization compatibility (registry rules). Returns issue codes; empty = compatible. */
export function compatibilityIssues(query: Query, spec: VisualizationSpec): string[] {
  const viz = visualization(spec.type);
  if (!viz) return ["unknown_visualization"];
  return rulesFor(viz, query, spec);
}

function rulesFor(viz: VisualizationEntry, query: Query, spec: VisualizationSpec): string[] {
  const issues: string[] = [];
  const dims = query.dimensions;
  const metrics = query.metrics.map((id) => metric(id)).filter((entry) => entry !== undefined);
  if (dims.length < viz.dims[0] || dims.length > viz.dims[1]) issues.push("dimension_count");
  if (query.metrics.length < viz.metrics[0] || query.metrics.length > viz.metrics[1]) issues.push("metric_count");
  const primary = dims[0] ? dimension(dims[0].id) : undefined;
  if (viz.orderedPrimary && !primary?.ordered) issues.push("needs_ordered_dimension");
  if (viz.granularity && dims[0]?.granularity !== viz.granularity) issues.push("needs_daily_granularity");
  const units = new Set(metrics.map((entry) => entry.unit));
  const normalized = spec.options?.normalize && spec.options.normalize !== "none";
  if (viz.sameUnit && units.size > 1 && !(viz.normalizable && normalized)) issues.push(viz.normalizable ? "mixed_units_need_normalization" : "mixed_units");
  if (viz.composition) {
    // Parts of a whole: every metric must be additive and nonnegative by construction, or be a spending/
    // income total where negative groups (net refunds) are dropped and disclosed by the renderer.
    const ok = metrics.every((entry) => entry.additive && entry.kind !== "balance" && (entry.nonnegative || ["total_spending", "total_income"].includes(entry.id)));
    if (!ok) issues.push("composition_needs_nonnegative_parts");
    if (dims[0] && dimension(dims[0].id)?.multiValued) issues.push("composition_overlapping_dimension");
    if (dims[0]?.id === "date") issues.push("composition_over_time");
  }
  if (viz.additive && metrics.some((entry) => !entry.additive)) issues.push("stack_needs_additive_metric");
  if (viz.additive && dims[1] && dimension(dims[1].id)?.multiValued) issues.push("stack_overlapping_dimension");
  if (viz.reconciles && metrics.some((entry) => !entry.additive || entry.kind === "balance")) issues.push("waterfall_needs_flow_metric");
  if (viz.numericAxes && metrics.some((entry) => entry.unit === undefined)) issues.push("scatter_needs_numeric_metrics");
  if (viz.flow && dims[0] && !["category", "account"].includes(dims[0].id)) issues.push("sankey_needs_category_or_account");
  if (viz.id === "radar" && metrics.some((entry) => entry.kind === "balance") && metrics.some((entry) => entry.kind !== "balance") && !normalized) issues.push("mixed_units_need_normalization");
  return issues;
}

function validateDimension(ref: unknown, path: string, issues: Issue[]): ref is DimensionRef {
  if (!isObject(ref) || typeof ref.id !== "string" || !dimension(ref.id)) { issues.push({ path, code: "unknown_dimension" }); return false; }
  if (ref.granularity !== undefined && (ref.id !== "date" || !GRANULARITIES.includes(ref.granularity as string))) issues.push({ path, code: "invalid_granularity" });
  if (ref.level !== undefined && (ref.id !== "category" || ![1, 2, "leaf"].includes(ref.level as never))) issues.push({ path, code: "invalid_level" });
  return true;
}

function validateFilters(filters: unknown, path: string, issues: Issue[]) {
  if (filters === undefined) return;
  if (!Array.isArray(filters) || filters.length > LIMITS.filtersPerQuery) { issues.push({ path, code: "too_many_filters" }); return; }
  filters.forEach((filter, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(filter) || typeof filter.dimension !== "string" || !dimension(filter.dimension)) return issues.push({ path: p, code: "unknown_dimension" });
    if (filter.op !== "in" && filter.op !== "not_in") issues.push({ path: p, code: "invalid_operator" });
    if (!Array.isArray(filter.values) || filter.values.length === 0 || filter.values.length > LIMITS.filterValues || !filter.values.every((v) => plainText(v, 200))) issues.push({ path: p, code: "invalid_filter_values" });
  });
}

function validateQuery(query: unknown, path: string, issues: Issue[]): query is Query {
  if (!isObject(query)) { issues.push({ path, code: "invalid_query" }); return false; }
  const metrics = query.metrics;
  if (!Array.isArray(metrics) || metrics.length > LIMITS.metricsPerQuery) issues.push({ path: `${path}.metrics`, code: "invalid_metrics" });
  else metrics.forEach((id, i) => { if (typeof id !== "string" || !metric(id)) issues.push({ path: `${path}.metrics[${i}]`, code: "unknown_metric", params: { id: String(id) } }); });
  const dims = query.dimensions;
  if (!Array.isArray(dims) || dims.length > LIMITS.dimensionsPerQuery) issues.push({ path: `${path}.dimensions`, code: "too_many_dimensions" });
  else dims.forEach((ref, i) => validateDimension(ref, `${path}.dimensions[${i}]`, issues));
  validateFilters(query.filters, `${path}.filters`, issues);
  if (query.top !== undefined) {
    const top = query.top as Record<string, unknown>;
    if (!isObject(top) || !Number.isInteger(top.n) || (top.n as number) < 1 || (top.n as number) > LIMITS.topN || typeof top.other !== "boolean") issues.push({ path: `${path}.top`, code: "invalid_top" });
  }
  if (query.sort !== undefined) {
    const sort = query.sort as Record<string, unknown>;
    if (!isObject(sort) || !["label", "value"].includes(sort.by as string) || !["asc", "desc"].includes(sort.direction as string) || (sort.metric !== undefined && !metric(sort.metric as string))) issues.push({ path: `${path}.sort`, code: "invalid_sort" });
  }
  if (query.comparison !== undefined && typeof query.comparison !== "boolean") issues.push({ path: `${path}.comparison`, code: "invalid_comparison" });
  return true;
}

function validateBlock(block: unknown, path: string, issues: Issue[], ids: Set<string>) {
  if (!isObject(block) || typeof block.type !== "string") return issues.push({ path, code: "invalid_block" });
  if (typeof block.id !== "string" || !BLOCK_ID.test(block.id)) issues.push({ path: `${path}.id`, code: "invalid_block_id" });
  else if (ids.has(block.id)) issues.push({ path: `${path}.id`, code: "duplicate_block_id" });
  else ids.add(block.id);
  for (const key of ["title", "description"] as const) if (block[key] !== undefined && !plainText(block[key], LIMITS.titleLength * 4)) issues.push({ path: `${path}.${key}`, code: "invalid_text" });
  if (block.width !== undefined && !["full", "half", "third"].includes(block.width as string)) issues.push({ path: `${path}.width`, code: "invalid_width" });
  const b = block as unknown as Block;
  switch (b.type) {
    case "heading":
      if (!plainText(b.text, LIMITS.titleLength) || ![1, 2, 3].includes(b.level)) issues.push({ path, code: "invalid_heading" });
      break;
    case "text":
      if (!plainText(b.text, LIMITS.textLength)) issues.push({ path, code: "invalid_text" });
      break;
    case "divider":
      break;
    case "metric":
      if (!Array.isArray(b.metrics) || b.metrics.length < 1 || b.metrics.length > 6 || !b.metrics.every((id) => metric(id))) issues.push({ path, code: "invalid_metrics" });
      break;
    case "chart":
      if (validateQuery(b.query, `${path}.query`, issues)) {
        if (!isObject(b.visualization) || !visualization(b.visualization.type)) issues.push({ path: `${path}.visualization`, code: "unknown_visualization" });
        else for (const code of compatibilityIssues(b.query, b.visualization)) issues.push({ path: `${path}.visualization`, code, params: { type: b.visualization.type } });
      }
      break;
    case "table":
      if (validateQuery(b.query, `${path}.query`, issues) && b.query.metrics.length < 1) issues.push({ path, code: "invalid_metrics" });
      break;
    case "pivot":
      if (validateQuery(b.query, `${path}.query`, issues) && (b.query.dimensions.length !== 2 || b.query.metrics.length !== 1)) issues.push({ path, code: "pivot_needs_two_dimensions_one_metric" });
      break;
    case "transactions":
      validateFilters(b.filters, `${path}.filters`, issues);
      if (!Number.isInteger(b.limit) || b.limit < 1 || b.limit > LIMITS.transactionRows) issues.push({ path: `${path}.limit`, code: "invalid_limit" });
      break;
    case "section":
      if (!SECTIONS.includes(b.section)) issues.push({ path: `${path}.section`, code: "unknown_section" });
      break;
    case "ai_commentary":
      if (b.content !== null && (!isObject(b.content) || !plainText(b.content.text, LIMITS.textLength) || !["S2", "S3"].includes(b.content.layer))) issues.push({ path, code: "invalid_commentary" });
      break;
    default:
      issues.push({ path, code: "unknown_block_type", params: { type: String((block as { type: unknown }).type) } });
  }
}

/** Full structural, allowlist, compatibility and limit validation. Never throws. */
export function validateDefinition(input: unknown): ValidationResult {
  const issues: Issue[] = [];
  if (!isObject(input)) return { ok: false, issues: [{ path: "$", code: "not_an_object" }] };
  let size = 0;
  try { size = JSON.stringify(input).length; } catch { return { ok: false, issues: [{ path: "$", code: "not_serializable" }] }; }
  if (size > LIMITS.definitionBytes) issues.push({ path: "$", code: "too_large" });
  if (input.schema !== REPORT_SCHEMA) issues.push({ path: "$.schema", code: "unsupported_schema" });
  if (!plainText(input.title, LIMITS.titleLength) || (input.title as string).trim() === "") issues.push({ path: "$.title", code: "invalid_title" });
  if (input.description !== undefined && !plainText(input.description, 1000)) issues.push({ path: "$.description", code: "invalid_text" });
  const period = input.period as Record<string, unknown> | undefined;
  if (!isObject(period) || !PRESETS.includes(period.preset as string)) issues.push({ path: "$.period", code: "invalid_period" });
  else if (period.preset === "custom") {
    if (!validDate(period.start) || !validDate(period.end) || period.start > period.end) issues.push({ path: "$.period", code: "invalid_custom_range" });
    else if ((Date.parse(period.end as string) - Date.parse(period.start as string)) / 86_400_000 > LIMITS.customRangeDays) issues.push({ path: "$.period", code: "range_too_long" });
  }
  if (!COMPARISONS.includes(input.comparison as string)) issues.push({ path: "$.comparison", code: "invalid_comparison" });
  if (input.currency !== "base" && !(typeof input.currency === "string" && CURRENCY.test(input.currency))) issues.push({ path: "$.currency", code: "invalid_currency" });
  validateFilters(input.filters, "$.filters", issues);
  if (!Array.isArray(input.filters)) issues.push({ path: "$.filters", code: "invalid_filters" });
  if (!Array.isArray(input.blocks)) issues.push({ path: "$.blocks", code: "invalid_blocks" });
  else {
    if (input.blocks.length > LIMITS.blocks) issues.push({ path: "$.blocks", code: "too_many_blocks" });
    const ids = new Set<string>();
    input.blocks.forEach((block, i) => validateBlock(block, `$.blocks[${i}]`, issues, ids));
  }
  if (input.template !== undefined && (!isObject(input.template) || typeof input.template.id !== "string" || !Number.isInteger(input.template.version))) issues.push({ path: "$.template", code: "invalid_template_ref" });
  return { ok: issues.length === 0, issues };
}

/** Which blocks need data the workspace does not have (they are shown as unavailable, never faked). */
export function checkAvailability(definition: ReportDefinition, features: readonly string[]): Array<{ blockId: string; missing: string[] }> {
  const have = new Set(features);
  const out: Array<{ blockId: string; missing: string[] }> = [];
  for (const block of definition.blocks) {
    const ids = block.type === "chart" || block.type === "table" || block.type === "pivot" ? [...block.query.metrics] : block.type === "metric" ? [...block.metrics] : [];
    const missing = new Set<string>();
    for (const id of ids) for (const need of metric(id)?.requires ?? []) if (!have.has(need)) missing.add(need);
    if (block.type === "chart" || block.type === "table" || block.type === "pivot") for (const ref of block.query.dimensions) for (const need of dimension(ref.id)?.requires ?? []) if (!have.has(need)) missing.add(need);
    if (missing.size) out.push({ blockId: block.id, missing: [...missing] });
  }
  return out;
}
