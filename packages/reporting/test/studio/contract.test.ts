// The registries and every system template must satisfy the Report Definition contract.
import { TEMPLATES, VISUALIZATIONS, availableTemplates, compatibilityIssues, definitionFromTemplate, validateDefinition } from "../../src/studio";

describe("Reports 2.0 contract", () => {
  it("every system template validates", () => {
    for (const entry of TEMPLATES) expect({ id: entry.id, ...validateDefinition(entry.definition) }).toEqual({ id: entry.id, ok: true, issues: [] });
  });
  it("template ids are unique and definitionFromTemplate stamps the reference", () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    const def = definitionFromTemplate("general_financial_report");
    expect(def.template).toEqual({ id: "general_financial_report", version: 1 });
    expect(TEMPLATES[0].definition.template).toBeUndefined();
  });
  it("adapts the library to available data", () => {
    const ids = availableTemplates([]).map((t) => t.id);
    expect(ids).toContain("general_financial_report");
    expect(ids).not.toContain("budget_vs_actual");
    expect(availableTemplates(["budgets"]).map((t) => t.id)).toContain("budget_vs_actual");
  });
  it("registers all twenty visualization types", () => {
    expect(VISUALIZATIONS.map((v) => v.id).sort()).toHaveLength(20);
  });
  it("refuses misleading charts", () => {
    const month = { id: "date" as const, granularity: "month" as const };
    expect(compatibilityIssues({ metrics: ["total_spending"], dimensions: [{ id: "category" }] }, { type: "line" })).toContain("needs_ordered_dimension");
    expect(compatibilityIssues({ metrics: ["net_worth"], dimensions: [{ id: "account" }] }, { type: "pie" })).toContain("composition_needs_nonnegative_parts");
    expect(compatibilityIssues({ metrics: ["total_spending"], dimensions: [{ id: "tag" }] }, { type: "pie" })).toContain("composition_overlapping_dimension");
    expect(compatibilityIssues({ metrics: ["total_spending", "savings_rate", "transaction_count"], dimensions: [{ id: "category" }] }, { type: "radar" })).toContain("mixed_units_need_normalization");
    expect(compatibilityIssues({ metrics: ["total_spending", "savings_rate", "transaction_count"], dimensions: [{ id: "category" }] }, { type: "radar", options: { normalize: "index_to_max" } })).toEqual([]);
    expect(compatibilityIssues({ metrics: ["net_worth"], dimensions: [month] }, { type: "waterfall" })).toContain("waterfall_needs_flow_metric");
    expect(compatibilityIssues({ metrics: ["total_spending"], dimensions: [month] }, { type: "line" })).toEqual([]);
  });
  it("rejects injected code, unknown ids and oversize queries", () => {
    const base = definitionFromTemplate("spending_breakdown");
    const bad = { ...base, blocks: [{ id: "x", type: "chart", query: { metrics: ["DROP TABLE"], dimensions: [] }, visualization: { type: "bar" } }] };
    expect(validateDefinition(bad).issues.map((i) => i.code)).toContain("unknown_metric");
    expect(validateDefinition({ ...base, blocks: [{ id: "x", type: "script", src: "javascript:alert(1)" }] }).ok).toBe(false);
    expect(validateDefinition({ ...base, period: { preset: "custom", start: "2026-02-30", end: "2026-03-01" } }).ok).toBe(false);
    expect(validateDefinition({ ...base, blocks: Array.from({ length: 41 }, (_, i) => ({ id: `d${i}`, type: "divider" })) }).issues.map((i) => i.code)).toContain("too_many_blocks");
  });
});
