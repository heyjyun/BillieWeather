// Reports 2.0 — the Report Definition contract (schema "billie-report/1").
//
// One versioned, backend-independent JSON document describes every report: the General Report, every
// Report Library template, a Manual Builder report and an AI-built report are all the same shape, so a
// report created by AI is always editable in the Manual Builder. The JSON Schema twin lives in
// packages/reporting/schema/report-definition.v1.schema.json and is what Ruby (and any future backend)
// validates against; this file is the TypeScript view of it. Keep the two in step
// (test/studio/contract.test.ts checks it).
//
// A definition never contains code, SQL, formulas or URLs: only registry ids (metrics, dimensions,
// visualizations, templates, export formats) and bounded literal values. See validate.ts.

export const REPORT_SCHEMA = "billie-report/1" as const;
export const FACTS_SCHEMA = "billie-report-facts/1" as const;
export const RESULT_SCHEMA = "billie-report-result/1" as const;
/** Bump when the deterministic calculation in engine.ts changes in a way that can change a figure. */
export const CALCULATION_VERSION = "reports-calc/1.0.0" as const;

export type PeriodPresetId =
  | "this_month" | "last_month" | "last_3_months" | "last_6_months" | "last_12_months"
  | "year_to_date" | "last_year" | "all_time" | "custom";

export type ReportPeriod = { preset: Exclude<PeriodPresetId, "custom"> } | { preset: "custom"; start: string; end: string };
export type ComparisonKind = "none" | "previous_period" | "previous_year";
export type Granularity = "day" | "week" | "month" | "quarter" | "year";

export type MetricId =
  | "total_income" | "total_spending" | "surplus" | "cash_inflows" | "cash_outflows" | "net_cash_flow"
  | "savings_rate" | "transaction_count" | "average_transaction" | "recurring_spending"
  | "budget_amount" | "budget_actual" | "budget_variance"
  | "assets" | "liabilities" | "net_worth"
  | "project_revenue" | "project_expenses" | "project_profit";

export type DimensionId =
  | "date" | "category" | "merchant" | "account" | "institution" | "project" | "tag" | "currency"
  | "transaction_type" | "recurring" | "workspace";

export type VisualizationId =
  | "bar" | "bar_horizontal" | "bar_grouped" | "bar_stacked" | "bar_stacked_100"
  | "line" | "area" | "area_stacked" | "pie" | "donut" | "treemap" | "waterfall"
  | "calendar_heatmap" | "matrix_heatmap" | "sankey" | "scatter" | "radar"
  | "table" | "pivot" | "kpi";

export type ExportFormatId = "pdf" | "xlsx" | "csv" | "png" | "svg" | "html" | "json" | "docx" | "pptx" | "zip";

/** Standard report sections (General Report and templates); each is rendered from built-in queries. */
export type SectionId =
  | "executive_summary" | "income_expense" | "income_sources" | "spending_composition" | "cash_flow_history"
  | "net_worth_history" | "assets_liabilities" | "budget_vs_actual" | "recurring_expenses" | "major_changes"
  | "merchant_analysis" | "transaction_register" | "data_quality";

export interface DimensionRef {
  id: DimensionId;
  /** Only for "date". */
  granularity?: Granularity;
  /** Only for "category": 1 = top level (default), 2 = second level, "leaf" = as booked. */
  level?: 1 | 2 | "leaf";
}

export interface Filter {
  dimension: DimensionId;
  op: "in" | "not_in";
  /** Dimension keys as produced by the facts (ids for accounts/projects/tags, names for categories). */
  values: string[];
}

export interface Query {
  metrics: MetricId[];
  /** 0–2 dimensions. The first is the primary axis; the second splits series or pivot columns. */
  dimensions: DimensionRef[];
  filters?: Filter[];
  sort?: { by: "label" | "value"; metric?: MetricId; direction: "asc" | "desc" };
  /** Keep the top N rows of the primary dimension; the rest fold into one "Other" row when `other`. */
  top?: { n: number; other: boolean };
  /** Report a comparison column/series for the definition's comparison period. */
  comparison?: boolean;
}

export interface VisualizationSpec {
  type: VisualizationId;
  options?: {
    legend?: boolean;
    dataLabels?: boolean;
    /** Explicit normalization; radar charts require it whenever units differ. */
    normalize?: "none" | "percent_of_total" | "index_to_max";
    /** Sankey: the person asked for a conceptual allocation view; labelled as such. */
    conceptual?: boolean;
  };
}

interface BlockBase { id: string; title?: string; description?: string }
export type BlockWidth = "full" | "half" | "third";

export type Block =
  | (BlockBase & { type: "heading"; text: string; level: 1 | 2 | 3 })
  | (BlockBase & { type: "text"; text: string })
  | (BlockBase & { type: "divider" })
  | (BlockBase & { type: "metric"; metrics: MetricId[]; comparison?: boolean; width?: BlockWidth })
  | (BlockBase & { type: "chart"; query: Query; visualization: VisualizationSpec; width?: BlockWidth })
  | (BlockBase & { type: "table"; query: Query; width?: BlockWidth })
  | (BlockBase & { type: "pivot"; query: Query; width?: BlockWidth })
  | (BlockBase & { type: "transactions"; filters?: Filter[]; limit: number })
  | (BlockBase & { type: "section"; section: SectionId })
  | (BlockBase & {
      type: "ai_commentary";
      /** Generated text is stored, never recomputed silently. Null until the person asks for it. */
      content: null | { text: string; generatedAt: string; layer: "S2" | "S3"; basedOnResult: string };
    });

export type BlockType = Block["type"];

export interface ExportPreferences {
  pageSize?: "a4" | "letter";
  orientation?: "portrait" | "landscape";
  language?: string;
  include?: {
    charts?: boolean; tables?: boolean; transactions?: boolean; aiCommentary?: boolean;
    methodology?: boolean; dataQuality?: boolean; exchangeRates?: boolean; branding?: boolean;
  };
}

export interface ReportDefinition {
  schema: typeof REPORT_SCHEMA;
  /** Stable id once saved (uuid); absent for an unsaved draft. */
  id?: string;
  title: string;
  description?: string;
  template?: { id: string; version: number };
  period: ReportPeriod;
  comparison: ComparisonKind;
  /** "base" = the workspace's reporting currency; otherwise an ISO 4217 code. */
  currency: "base" | string;
  filters: Filter[];
  blocks: Block[];
  export?: ExportPreferences;
  dataQuality?: { requireCompleteFx?: boolean };
  /** Where the definition came from; informational, never trusted for authorization. */
  origin?: { kind: "system" | "manual" | "ai" | "learned"; level?: 0 | 1 | 2; command?: string };
}

/** The resolved, concrete dates a definition runs over (computed by period.ts, never by a model). */
export interface ResolvedPeriod { start: string | null; end: string; label: PeriodPresetId }
