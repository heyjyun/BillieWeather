// How each standard section dataset (packages/reporting/src/studio/sections.ts, SECTION_DATASETS) is
// presented: key figures, a chart plus its table, or a table only. Charts are drawn only from the
// datasets' own columns (the query below just tells the chart which columns to plot); nothing is
// recomputed. Shared by the screen/print view and by the export chart renderer (download.ts).
import type { studio } from "@billie/reporting";

type Query = studio.Query;
type VisualizationId = studio.VisualizationId;

export interface DatasetView {
  /** kpis: one row of figures; chart: a chart over `query` with the full table behind a toggle; table: a table. */
  kind: "kpis" | "chart" | "table";
  query?: Query;
  visualization?: VisualizationId;
  /** Point-in-time balances (labelled "as of <date>") rather than period totals. */
  pointInTime?: boolean;
}

const MONTH = { id: "date" as const, granularity: "month" as const };
const CATEGORY = { id: "category" as const, level: 1 as const };

export const SECTION_VIEWS: Record<string, Record<string, DatasetView>> = {
  executive_summary: { kpis: { kind: "kpis" } },
  income_expense: {
    totals: { kind: "kpis" },
    monthly: { kind: "chart", visualization: "bar_grouped", query: { metrics: ["total_income", "total_spending"], dimensions: [MONTH] } },
  },
  income_sources: {
    by_category: { kind: "chart", visualization: "bar_horizontal", query: { metrics: ["total_income"], dimensions: [CATEGORY] } },
    by_merchant: { kind: "table" },
  },
  spending_composition: {
    by_category: { kind: "chart", visualization: "donut", query: { metrics: ["total_spending"], dimensions: [CATEGORY] } },
    monthly: { kind: "chart", visualization: "bar_stacked", query: { metrics: ["total_spending"], dimensions: [MONTH, CATEGORY] } },
  },
  cash_flow_history: {
    monthly: { kind: "chart", visualization: "bar_grouped", query: { metrics: ["cash_inflows", "cash_outflows"], dimensions: [MONTH] } },
  },
  net_worth_history: {
    series: { kind: "chart", visualization: "line", pointInTime: true, query: { metrics: ["assets", "liabilities", "net_worth"], dimensions: [MONTH] } },
  },
  assets_liabilities: { totals: { kind: "kpis", pointInTime: true }, accounts: { kind: "table", pointInTime: true } },
  budget_vs_actual: { lines: { kind: "table" } },
  recurring_expenses: {
    items: { kind: "table" },
    monthly: { kind: "chart", visualization: "bar", query: { metrics: ["recurring_spending"], dimensions: [MONTH] } },
  },
  major_changes: { changes: { kind: "table" } },
  merchant_analysis: {
    by_merchant: { kind: "chart", visualization: "bar_horizontal", query: { metrics: ["total_spending"], dimensions: [{ id: "merchant" }], top: { n: 15, other: true } } },
  },
  transaction_register: { transactions: { kind: "table" } },
  data_quality: { items: { kind: "table" } },
};

/** Display order of a section's datasets (key figures first). */
export const SECTION_DATASET_ORDER: Record<string, string[]> = {
  assets_liabilities: ["totals", "accounts"],
};

export function datasetView(section: string, dataset: string): DatasetView {
  return SECTION_VIEWS[section]?.[dataset] ?? { kind: "table" };
}

/** The chart a section dataset is drawn with, or null when it is shown as figures or a table only. */
export function sectionChart(section: string, dataset: string): { query: Query; visualization: VisualizationId } | null {
  const view = datasetView(section, dataset);
  return view.kind === "chart" && view.query && view.visualization ? { query: view.query, visualization: view.visualization } : null;
}
