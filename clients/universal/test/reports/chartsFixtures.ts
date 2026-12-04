// Synthetic Datasets shaped like the engine's output (packages/reporting/src/studio/facts.ts), for the chart tests.
import type { studio } from "@billie/reporting";

type Dataset = studio.Dataset;
type Query = studio.Query;

export function dataset(columns: studio.ResultColumn[], rows: studio.CellValue[][], totals: Record<string, number | null> = {}, extra: Partial<Dataset> = {}): Dataset {
  return { columns, rows, totals, overlapping: false, notes: [], complete: true, ...extra };
}

const dim = (ref: string): studio.ResultColumn => ({ key: ref, kind: "dimension", ref });
const met = (ref: string, unit: studio.ResultColumn["unit"] = "money"): studio.ResultColumn => ({ key: ref, kind: "metric", ref, unit });
const cmp = (ref: string): studio.ResultColumn => ({ key: `${ref}__cmp`, kind: "comparison", ref, unit: "money" });

export const LONG_NAME = "Restaurants, cafés and other eating-out places in the neighbourhood";

export const spendingByCategory = {
  query: { metrics: ["total_spending"], dimensions: [{ id: "category" }] } as Query,
  dataset: dataset([dim("category"), met("total_spending")], [
    ["Groceries", 42000], ["Housing", 150000], [LONG_NAME, 18050], ["Transport", 9900], ["Refunds", -1200], ["", 3000],
  ], { total_spending: 221750 }),
};

export const surplusByMonth = {
  query: { metrics: ["surplus"], dimensions: [{ id: "date", granularity: "month" }], comparison: true } as Query,
  dataset: dataset([dim("date"), met("surplus"), cmp("surplus")], [
    ["2026-01", 50000, 40000], ["2026-02", -20000, 10000], ["2026-03", 35000, 30000], ["2026-04", 12000, null],
  ], { surplus: 77000 }),
};

export const incomeSpendingByMonth = {
  query: { metrics: ["total_income", "total_spending"], dimensions: [{ id: "date", granularity: "month" }] } as Query,
  dataset: dataset([dim("date"), met("total_income"), met("total_spending")], [
    ["2026-01", 500000, 320000], ["2026-02", 500000, 410000], ["2026-03", 520000, 380000],
  ], { total_income: 1520000, total_spending: 1110000 }),
};

export const spendingByMonthAndCategory = {
  query: { metrics: ["total_spending"], dimensions: [{ id: "date", granularity: "month" }, { id: "category" }] } as Query,
  dataset: dataset([dim("date"), dim("category"), met("total_spending")], [
    ["2026-01", "Groceries", 40000], ["2026-01", "Housing", 150000], ["2026-02", "Groceries", 45000], ["2026-02", "Housing", 150000], ["2026-02", "Transport", 8000],
  ], { total_spending: 393000 }),
};

export const spendingByCategoryAndAccount = {
  query: { metrics: ["total_spending"], dimensions: [{ id: "category" }, { id: "account" }] } as Query,
  dataset: dataset([dim("category"), dim("account"), met("total_spending")], [
    ["Groceries", "Checking", 30000], ["Groceries", "Credit card", 12000], ["Housing", "Checking", 150000], ["Transport", "Credit card", 9900],
  ], { total_spending: 201900 }),
};

export const spendingByDay = {
  query: { metrics: ["total_spending"], dimensions: [{ id: "date", granularity: "day" }] } as Query,
  dataset: dataset([dim("date"), met("total_spending")], [
    ["2026-03-01", 1200], ["2026-03-02", 0], ["2026-03-05", 8700], ["2026-03-20", 4300], ["2026-04-02", 15000],
  ], { total_spending: 29200 }),
};

export const flowsByCategory = {
  query: { metrics: [], dimensions: [{ id: "category" }] } as Query,
  dataset: dataset([dim("category"), met("total_income"), met("total_spending")], [
    ["Salary", 500000, 0], ["Freelance", 80000, 0], ["Housing", 0, 150000], ["Groceries", 0, 42000], ["Transport", 0, 9900],
  ], { total_income: 580000, total_spending: 201900 }),
};

export const scatterByMerchant = {
  query: { metrics: ["transaction_count", "total_spending"], dimensions: [{ id: "merchant" }] } as Query,
  dataset: dataset([dim("merchant"), met("transaction_count", "count"), met("total_spending")], [
    ["Market", 12, 42000], ["Cafe", 30, 18000], ["Fuel", 4, 9900],
  ]),
};

export const radarByAccount = {
  query: { metrics: ["total_income", "total_spending", "surplus"], dimensions: [{ id: "account" }] } as Query,
  dataset: dataset([dim("account"), met("total_income"), met("total_spending"), met("surplus")], [
    ["Checking", 500000, 300000, 200000], ["Savings", 20000, 1000, 19000], ["Card", 0, 90000, -90000],
  ]),
};

export const kpis = {
  query: { metrics: ["total_income", "total_spending", "savings_rate"], dimensions: [], comparison: true } as Query,
  dataset: dataset([met("total_income"), cmp("total_income"), met("total_spending"), met("savings_rate", "percent")], [
    [520000, 500000, 380000, 0.269],
  ]),
};
