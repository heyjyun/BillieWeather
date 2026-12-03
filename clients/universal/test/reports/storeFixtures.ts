// Synthetic Report Definition / Result fixtures shared by the local store, Builder and My Reports tests.
import { studio } from "@billie/reporting";

export const definition = (title = "Monthly"): studio.ReportDefinition => ({
  schema: "billie-report/1", title, period: { preset: "last_12_months" }, comparison: "none", currency: "base", filters: [],
  blocks: [{ id: "h1", type: "heading", text: title, level: 1 }, { id: "m1", type: "metric", metrics: ["total_income", "total_spending"] }],
});

export const result = (): studio.ReportResult => ({
  schema: "billie-report-result/1", calculationVersion: studio.CALCULATION_VERSION, policyVersion: "local/1", provider: "local",
  generatedAt: "2026-12-01T10:00:00.000Z", currency: "USD", exponent: 2, period: { start: "2025-12-01", end: "2026-11-30" }, comparisonPeriod: null,
  blocks: { m1: { columns: [{ key: "total_income", kind: "metric", ref: "total_income", unit: "money" }], rows: [[123456]], totals: { total_income: 123456 }, overlapping: false, notes: [], complete: true } },
  quality: { missingRates: 0, uncategorized: 0, truncated: false, earliestData: "2024-01-01", notes: [] } as unknown as studio.ReportResult["quality"],
  exchangeRates: [{ from: "EUR", to: "USD", rate: "1.08", on: "2026-11-30", source: "ecb" }],
  factsDigest: "a".repeat(64),
});

