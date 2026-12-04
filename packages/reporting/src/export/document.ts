// The format-neutral export document. Every exporter (PDF, XLSX, CSV, HTML, DOCX, PPTX, ZIP) renders
// from this one model, so a report reads the same in every format: same order, same labels, same
// formatted figures (studio/format.ts), same "—" for unknown values (never 0), same disclosures.
//
// Built from (definition, result, labels, locale, options). Blocks are rendered from the Result the
// engine produced; nothing is recalculated here. Section blocks render through their datasets
// generically (a dataset without dimension columns is a KPI row; otherwise chart + table), so any
// dataset key the engine documents in studio/sections.ts renders without exporter changes. Known keys
// can be given friendlier titles through `labels.datasets`.
import type { Block, DimensionId, ExportPreferences, MetricId, ReportDefinition, SectionId, VisualizationId } from "../studio/definition";
import type { CellValue, Dataset, ReportResult, ResultColumn, SectionResult } from "../studio/facts";
import { formatDate, formatValue, UNKNOWN } from "../studio/format";
import { metric as metricEntry } from "../studio/registry";
import { EXPORT_LIMITS, ExportError } from "./errors";
import { exportLabels, exportLocale, fill, type ExportLabelOverrides, type ExportLabels } from "./labels";

export type Unit = "money" | "percent" | "count" | "ratio";
export type Align = "left" | "right";

export interface DocCell {
  text: string;
  /** Numeric value for numeric cells: money in MINOR units, ratios as fractions, counts as is. Null = unknown or not numeric. */
  value: number | null;
  unit?: Unit;
  align: Align;
}

export interface DocColumn { key: string; label: string; kind: ResultColumn["kind"]; ref: string; unit?: Unit; align: Align }

export interface DocTable {
  /** Where the data came from (for CSV/XLSX naming and drill-down). */
  blockId: string;
  datasetKey: string | null;
  title: string;
  columns: DocColumn[];
  rows: DocCell[][];
  /** Totals row (first cell = "Total"), or null when the dataset has no totals for these columns. */
  totals: DocCell[] | null;
  overlapping: boolean;
  complete: boolean;
  /** True for entry-level data (transaction blocks / register); gated by include.transactions. */
  entries: boolean;
  /** The engine dataset, for exporters that need raw values (XLSX formulas, CSV). */
  source: Dataset;
}

export interface DocKpi { label: string; ref: string; unit?: Unit; value: DocCell; comparison: DocCell | null; change: DocCell | null }

export type ChartKind = "column" | "line" | "pie" | "bar";

export type DocBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string; blockId: string }
  | { kind: "paragraph"; text: string; tone: "body" | "muted" | "note"; blockId: string }
  | { kind: "kpis"; items: DocKpi[]; blockId: string }
  | { kind: "table"; table: DocTable; blockId: string }
  | {
      kind: "chart"; blockId: string; datasetKey: string | null; title: string;
      /** Size in CSS px the renderer is asked for (exporters scale to fit). */
      width: number; height: number;
      visualization: VisualizationId | null; chartKind: ChartKind;
      /** The chart's data; shown as a table where no image is available. */
      data: DocTable;
    }
  | { kind: "notes"; items: string[]; blockId: string }
  | { kind: "divider"; blockId: string };

export interface DocSection {
  blockId: string;
  /** The standard section id for section blocks; null for custom blocks. */
  section: SectionId | null;
  title: string;
  blocks: DocBlock[];
}

export interface ReportDocument {
  locale: string;
  labels: ExportLabels;
  title: string;
  description: string | null;
  brand: string | null;
  currency: string;
  exponent: number;
  period: { start: string | null; end: string; text: string };
  comparison: { kind: ReportDefinition["comparison"]; text: string; period: { start: string | null; end: string } | null };
  generatedAt: string;
  generatedOnText: string;
  calculationVersion: string;
  include: Required<NonNullable<ExportPreferences["include"]>>;
  page: { size: "a4" | "letter"; orientation: "portrait" | "landscape" };
  sections: DocSection[];
  dataQuality: { items: string[]; complete: boolean } | null;
  methodology: { paragraphs: string[] } | null;
  exchangeRates: DocTable | null;
}

export interface DocumentInput {
  definition: ReportDefinition;
  result: ReportResult;
  locale: string;
  labels?: ExportLabelOverrides & { datasets?: Record<string, string> };
  options?: ExportPreferences;
  brand?: { name: string };
  /** Defaults to now; pass a fixed value for reproducible output. */
  generatedAt?: string;
}

const DEFAULT_INCLUDE = { charts: true, tables: true, transactions: true, aiCommentary: true, methodology: true, dataQuality: true, exchangeRates: true, branding: true };

export function isSectionResult(value: Dataset | SectionResult | undefined): value is SectionResult {
  return !!value && typeof value === "object" && "section" in value && "datasets" in value;
}

const humanize = (key: string) => {
  const text = key.replace(/[_.-]+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : key;
};

export function noteText(labels: ExportLabels, note: { key: string; params?: Record<string, string | number> }): string {
  const template = labels.notes[note.key];
  if (template) return fill(template, note.params);
  const params = note.params && Object.keys(note.params).length ? ` (${Object.entries(note.params).map(([k, v]) => `${k}: ${v}`).join(", ")})` : "";
  return humanize(note.key) + params;
}

const DIMENSION_IDS = new Set<string>(["date", "category", "merchant", "account", "institution", "project", "tag", "currency", "transaction_type", "recurring", "workspace"]);

function unitOf(column: ResultColumn): Unit | undefined {
  if (column.unit) return column.unit;
  if (column.kind === "dimension") return undefined;
  const entry = metricEntry(column.ref);
  return entry ? entry.unit : undefined;
}

class Builder {
  rows = 0;
  constructor(readonly input: DocumentInput, readonly labels: ExportLabels & { datasets?: Record<string, string> }, readonly locale: string, readonly ctx: { currency: string; exponent: number; locale: string }) {}

  columnLabel(column: ResultColumn, metricCount: number): string {
    const L = this.labels;
    const base = (L.metrics as Record<string, string>)[column.ref] ?? (L.dimensions as Record<string, string>)[column.ref]
      ?? (L.transactionColumns as Record<string, string>)[column.ref] ?? humanize(column.ref || column.key);
    if (column.kind === "comparison") return fill(L.comparisonColumn, { label: base });
    if (column.kind === "change") return metricCount > 1 ? `${L.change}: ${base}` : L.change;
    return base;
  }

  dimensionText(ref: string, value: CellValue): string {
    const L = this.labels;
    if (value === null || value === undefined) return UNKNOWN;
    if (typeof value === "number") return String(value);
    if (value === "__other__" || value === "Other") return L.other;
    if (ref === "category" || ref === "category_path") {
      if (value === "" || value === "__uncategorized__" || value === "Uncategorized") return L.uncategorized;
      return value.split(" > ").map((part) => L.categoryNames?.[part] ?? part).join(" › ");
    }
    if (ref === "transaction_type" || ref === "flow") return (L.flows as Record<string, string>)[value] ?? value;
    if (ref === "recurring") return value === "true" ? L.yes : value === "false" ? L.no : value;
    if (ref === "date") {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value, this.locale, "day");
      if (/^\d{4}-\d{2}$/.test(value)) return formatDate(value, this.locale, "month");
      if (/^\d{4}-Q[1-4]$/.test(value)) return `${value.slice(5)} ${value.slice(0, 4)}`;
      if (/^\d{4}-W\d{2}$/.test(value)) return value;
      return value;
    }
    return value === "" ? UNKNOWN : value;
  }

  cell(column: ResultColumn, value: CellValue): DocCell {
    const unit = unitOf(column);
    if (column.kind === "dimension" && !unit) {
      return { text: this.dimensionText(column.ref, value), value: null, align: "left" };
    }
    if (typeof value === "string") return { text: value, value: null, unit, align: "right" };
    const numeric = value === null || value === undefined || !Number.isFinite(value) ? null : value;
    return { text: formatValue(numeric, unit, this.ctx, { signed: column.kind === "change" }), value: numeric, unit, align: "right" };
  }

  table(dataset: Dataset, blockId: string, datasetKey: string | null, title: string, entries: boolean): DocTable {
    const metricCount = dataset.columns.filter((c) => c.kind === "metric").length;
    const columns: DocColumn[] = dataset.columns.map((c) => {
      const unit = unitOf(c);
      return { key: c.key, label: this.columnLabel(c, metricCount), kind: c.kind, ref: c.ref, unit, align: c.kind === "dimension" && !unit ? "left" : "right" };
    });
    if (entries && dataset.rows.length > EXPORT_LIMITS.transactionRows) throw new ExportError("too_many_transactions", { rows: dataset.rows.length, limit: EXPORT_LIMITS.transactionRows });
    this.rows += dataset.rows.length;
    if (this.rows > EXPORT_LIMITS.totalRows) throw new ExportError("too_many_rows", { rows: this.rows, limit: EXPORT_LIMITS.totalRows });
    const rows = dataset.rows.map((row) => dataset.columns.map((c, i) => this.cell(c, row[i] ?? null)));
    let totals: DocCell[] | null = null;
    const totalKeys = Object.keys(dataset.totals ?? {});
    if (!entries && dataset.rows.length > 1 && dataset.columns.some((c) => c.kind !== "dimension" && totalKeys.includes(c.key))) {
      totals = dataset.columns.map((c, i) => {
        if (c.kind === "dimension") return { text: i === 0 ? this.labels.total : "", value: null, align: "left" as Align };
        if (!totalKeys.includes(c.key)) return { text: "", value: null, align: "right" as Align };
        return this.cell(c, dataset.totals[c.key]);
      });
    }
    return { blockId, datasetKey, title, columns, rows, totals, overlapping: dataset.overlapping, complete: dataset.complete, entries, source: dataset };
  }

  kpis(dataset: Dataset): DocKpi[] {
    const row = dataset.rows[0] ?? [];
    return dataset.columns.flatMap((column, index) => {
      if (column.kind !== "metric") return [];
      const pick = (kind: ResultColumn["kind"]) => {
        const at = dataset.columns.findIndex((c) => c.kind === kind && c.ref === column.ref);
        return at < 0 ? null : this.cell(dataset.columns[at], row[at] ?? null);
      };
      return [{ label: this.columnLabel(column, 1), ref: column.ref, unit: unitOf(column), value: this.cell(column, row[index] ?? null), comparison: pick("comparison"), change: pick("change") }];
    });
  }

  datasetNotes(dataset: Dataset): string[] {
    const items = dataset.notes.map((note) => noteText(this.labels, note));
    if (dataset.overlapping) items.push(this.labels.overlapping);
    if (!dataset.complete) items.push(this.labels.incomplete);
    return items;
  }
}

const isKpiDataset = (dataset: Dataset) => !dataset.columns.some((c) => c.kind === "dimension") && dataset.rows.length <= 1;

function chartKindFor(dataset: Dataset, visualization: VisualizationId | null): ChartKind | null {
  const dims = dataset.columns.filter((c) => c.kind === "dimension");
  const metrics = dataset.columns.filter((c) => c.kind === "metric");
  if (!dims.length || !metrics.length || !dataset.rows.length) return null;
  if (visualization === "pie" || visualization === "donut" || visualization === "treemap") return "pie";
  if (visualization === "line" || visualization === "area" || visualization === "area_stacked") return "line";
  if (visualization === "bar_horizontal") return "bar";
  if (visualization) return "column";
  if (dims[0].ref === "date") return metrics.some((m) => m.ref === "net_worth" || m.ref === "assets") ? "line" : "column";
  if (dims[0].ref === "category" && metrics.length === 1 && !dataset.overlapping) return "pie";
  return "bar";
}

const ENTRY_SECTIONS = new Set<string>(["transaction_register"]);

export function buildDocument(input: DocumentInput): ReportDocument {
  const { definition, result } = input;
  const options = { ...definition.export, ...input.options };
  const include = { ...DEFAULT_INCLUDE, ...definition.export?.include, ...input.options?.include };
  const locale = input.locale || options.language || "en";
  const labels = exportLabels(exportLocale(locale), input.labels) as ExportLabels & { datasets?: Record<string, string> };
  if (input.labels?.datasets) labels.datasets = input.labels.datasets;
  const ctx = { currency: result.currency, exponent: result.exponent, locale };
  const b = new Builder(input, labels, locale, ctx);
  const generatedAt = input.generatedAt ?? new Date().toISOString();

  const range = (p: { start: string | null; end: string }) => p.start
    ? fill(labels.range, { start: formatDate(p.start, locale), end: formatDate(p.end, locale) })
    : `${labels.allTime} (${fill(labels.range, { start: "", end: formatDate(p.end, locale) }).trim()})`;
  const datasetTitle = (key: string) => labels.datasets?.[key] ?? (labels.metrics as Record<string, string>)[key] ?? (DIMENSION_IDS.has(key) ? (labels.dimensions as Record<string, string>)[key] : humanize(key));

  const sections: DocSection[] = [];
  for (const block of definition.blocks) {
    const section = renderBlock(block);
    if (section && section.blocks.length) sections.push(section);
  }

  function chartOrTable(out: DocBlock[], dataset: Dataset, blockId: string, key: string | null, title: string, visualization: VisualizationId | null, entries: boolean, wantChart: boolean) {
    if (entries && !include.transactions) return;
    const table = b.table(dataset, blockId, key, title, entries);
    const kind = wantChart && include.charts && !entries ? chartKindFor(dataset, visualization) : null;
    if (kind) out.push({ kind: "chart", blockId, datasetKey: key, title, width: 720, height: kind === "pie" ? 360 : 320, visualization, chartKind: kind, data: table });
    // Without a chart the table is the block's only content, so it stays even when tables are off.
    if (include.tables || entries || !kind) out.push({ kind: "table", table, blockId });
    const notes = b.datasetNotes(dataset);
    if (notes.length) out.push({ kind: "notes", items: notes, blockId });
  }

  function renderBlock(block: Block): DocSection | null {
    const data = result.blocks[block.id];
    const out: DocBlock[] = [];
    const titleFromMetrics = (metrics: MetricId[]) => metrics.map((m) => labels.metrics[m] ?? m).join(", ");
    let title = block.title ?? "";
    let sectionId: SectionId | null = null;
    switch (block.type) {
      case "heading":
        out.push({ kind: "heading", level: block.level, text: block.text, blockId: block.id });
        return { blockId: block.id, section: null, title: block.text, blocks: out };
      case "text":
        if (block.title) out.push({ kind: "heading", level: 2, text: block.title, blockId: block.id });
        out.push({ kind: "paragraph", text: block.text, tone: "body", blockId: block.id });
        return { blockId: block.id, section: null, title, blocks: out };
      case "divider":
        return { blockId: block.id, section: null, title: "", blocks: [{ kind: "divider", blockId: block.id }] };
      case "ai_commentary":
        if (!include.aiCommentary || !block.content) return null;
        title = block.title ?? labels.aiCommentary;
        out.push({ kind: "heading", level: 2, text: title, blockId: block.id });
        out.push({ kind: "paragraph", text: block.content.text, tone: "body", blockId: block.id });
        out.push({ kind: "paragraph", text: fill(labels.aiDisclosure, { layer: block.content.layer, date: formatDate(block.content.generatedAt.slice(0, 10), locale) }), tone: "note", blockId: block.id });
        return { blockId: block.id, section: null, title, blocks: out };
      case "metric":
        title = block.title ?? titleFromMetrics(block.metrics);
        break;
      case "chart": case "table": case "pivot":
        title = block.title ?? titleFromMetrics(block.query.metrics);
        break;
      case "transactions":
        title = block.title ?? labels.sections.transaction_register;
        break;
      case "section":
        sectionId = block.section;
        title = block.title ?? labels.sections[block.section] ?? humanize(block.section);
        break;
    }
    out.push({ kind: "heading", level: 1, text: title, blockId: block.id });
    if (block.description) out.push({ kind: "paragraph", text: block.description, tone: "muted", blockId: block.id });
    const before = out.length;
    if (!data) {
      out.push({ kind: "paragraph", text: labels.sectionUnavailable, tone: "muted", blockId: block.id });
    } else if (isSectionResult(data)) {
      if (!data.datasets) {
        out.push({ kind: "paragraph", text: labels.sectionUnavailable, tone: "muted", blockId: block.id });
      } else {
        const keys = Object.keys(data.datasets);
        for (const key of keys) {
          const dataset = data.datasets[key];
          const subtitle = keys.length > 1 ? datasetTitle(key) : title;
          if (isKpiDataset(dataset)) {
            out.push({ kind: "kpis", items: b.kpis(dataset), blockId: block.id });
            const notes = b.datasetNotes(dataset);
            if (notes.length) out.push({ kind: "notes", items: notes, blockId: block.id });
            continue;
          }
          if (keys.length > 1) out.push({ kind: "heading", level: 2, text: subtitle, blockId: block.id });
          chartOrTable(out, dataset, block.id, key, subtitle, null, ENTRY_SECTIONS.has(data.section) || key === "transactions", true);
        }
      }
      if (data.notes.length) out.push({ kind: "notes", items: data.notes.map((n) => noteText(labels, n)), blockId: block.id });
    } else if (block.type === "metric" || isKpiDataset(data)) {
      out.push({ kind: "kpis", items: b.kpis(data), blockId: block.id });
      const notes = b.datasetNotes(data);
      if (notes.length) out.push({ kind: "notes", items: notes, blockId: block.id });
    } else {
      const viz = block.type === "chart" ? block.visualization.type : null;
      chartOrTable(out, data, block.id, null, title, viz === "table" || viz === "pivot" || viz === "kpi" ? null : viz, block.type === "transactions", block.type === "chart" && viz !== "table" && viz !== "pivot");
    }
    // A section whose content was entirely excluded (e.g. transactions off) is dropped, heading included.
    if (out.length === before) return null;
    return { blockId: block.id, section: sectionId, title, blocks: out };
  }

  // Appendix: data quality, methodology, exchange rates.
  const hasQualitySection = definition.blocks.some((block) => block.type === "section" && block.section === "data_quality");
  let dataQuality: ReportDocument["dataQuality"] = null;
  if (include.dataQuality && !hasQualitySection) {
    const q = result.quality;
    const items: string[] = [];
    if (q.missingRates > 0) items.push(fill(labels.dataQuality.missingRates, { count: q.missingRates }));
    if (q.uncategorized > 0) items.push(fill(labels.dataQuality.uncategorized, { count: q.uncategorized }));
    if (q.truncated) items.push(labels.dataQuality.truncated);
    if (q.earliestData && (!result.period.start || q.earliestData > result.period.start)) items.push(fill(labels.dataQuality.earliestData, { date: formatDate(q.earliestData, locale) }));
    for (const note of q.notes) items.push(labels.notes[note] ?? note);
    dataQuality = { items: items.length ? items : [labels.dataQuality.complete], complete: items.length === 0 };
  }
  const methodology = include.methodology ? {
    paragraphs: [
      ...labels.methodology.paragraphs,
      fill(labels.methodology.calculationVersion, { version: result.calculationVersion }),
      fill(labels.methodology.provider, { provider: labels.methodology.providers[result.provider] ?? result.provider }),
      ...(result.factsDigest ? [fill(labels.methodology.factsDigest, { digest: result.factsDigest })] : []),
    ],
  } : null;
  let exchangeRates: DocTable | null = null;
  if (include.exchangeRates && result.exchangeRates.length) {
    const C = labels.exchangeRates.columns;
    const columns: ResultColumn[] = [
      { key: "from", kind: "dimension", ref: "from" }, { key: "to", kind: "dimension", ref: "to" }, { key: "rate", kind: "dimension", ref: "rate" },
      { key: "on", kind: "dimension", ref: "on" }, { key: "source", kind: "dimension", ref: "source" },
    ];
    const dataset: Dataset = { columns, rows: result.exchangeRates.map((r) => [r.from, r.to, r.rate, r.on, r.source]), totals: {}, overlapping: false, notes: [], complete: true };
    const heads = [C.from, C.to, C.rate, C.on, C.source];
    exchangeRates = {
      blockId: "exchange_rates", datasetKey: null, title: labels.exchangeRates.title,
      columns: columns.map((c, i) => ({ key: c.key, label: heads[i], kind: c.kind, ref: c.ref, align: c.key === "rate" ? "right" : "left" })),
      rows: result.exchangeRates.map((r) => [
        { text: r.from, value: null, align: "left" }, { text: r.to, value: null, align: "left" }, { text: r.rate, value: null, align: "right" },
        { text: formatDate(r.on, locale), value: null, align: "left" }, { text: r.source, value: null, align: "left" },
      ]),
      totals: null, overlapping: false, complete: true, entries: false, source: dataset,
    };
  }

  const comparisonKind = definition.comparison;
  return {
    locale, labels,
    title: definition.title?.trim() || labels.untitled,
    description: definition.description?.trim() || null,
    brand: include.branding ? (input.brand?.name ?? "BillieWeather") : null,
    currency: result.currency, exponent: result.exponent,
    period: { ...result.period, text: range(result.period) },
    comparison: {
      kind: comparisonKind,
      text: comparisonKind === "none" || !result.comparisonPeriod ? labels.comparisonKinds.none : `${labels.comparisonKinds[comparisonKind]} · ${range(result.comparisonPeriod)}`,
      period: result.comparisonPeriod,
    },
    generatedAt,
    generatedOnText: fill(labels.generatedOn, { date: formatDate(generatedAt.slice(0, 10), locale) }),
    calculationVersion: result.calculationVersion,
    include,
    page: { size: options.pageSize ?? "a4", orientation: options.orientation ?? "portrait" },
    sections, dataQuality, methodology, exchangeRates,
  };
}

/** All tables in document order (charts contribute their data tables when no separate table exists). */
export function documentTables(doc: ReportDocument): DocTable[] {
  const seen = new Set<DocTable>();
  const out: DocTable[] = [];
  for (const section of doc.sections) for (const block of section.blocks) {
    const table = block.kind === "table" ? block.table : block.kind === "chart" ? block.data : null;
    if (table && !seen.has(table)) { seen.add(table); out.push(table); }
  }
  return out;
}

/** Subtitle line used by every format: period · comparison · currency. */
export function subtitleLine(doc: ReportDocument): string {
  const L = doc.labels;
  return [`${L.period}: ${doc.period.text}`, ...(doc.comparison.kind !== "none" ? [`${L.comparison}: ${doc.comparison.text}`] : []), `${L.currency}: ${doc.currency}`].join(" · ");
}

export type { DimensionId };
