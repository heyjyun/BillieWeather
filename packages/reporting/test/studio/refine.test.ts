// Deterministic refinement of an existing definition (refine.ts): multilingual, validated, never a model.
import type { ReportDefinition } from "../../src/studio/definition";
import { definitionFromTemplate } from "../../src/studio/registry";
import { validateDefinition } from "../../src/studio/validate";
import { resolve, type ResolveContext } from "../../src/studio/resolve";
import { refine } from "../../src/studio/refine";

const ctx = (extra: Partial<ResolveContext & { blockId: string }> = {}) => ({ locale: "en", today: "2026-12-03", ...extra });
const composed = (text: string): ReportDefinition => {
  const outcome = resolve(text, ctx());
  if (!outcome.definition) throw new Error(`no definition for ${text}`);
  return outcome.definition;
};
const chart = (def: ReportDefinition | null) => {
  const block = def?.blocks.find((b) => b.type === "chart");
  if (!block || block.type !== "chart") throw new Error("no chart block");
  return block;
};
const table = (def: ReportDefinition | null) => {
  const block = def?.blocks.find((b) => b.type === "table");
  if (!block || block.type !== "table") throw new Error("no table block");
  return block;
};

describe("refine", () => {
  const base = composed("spending by category as a bar chart");

  it("changes the visualization in every supported language, validated and without touching the input", () => {
    const before = JSON.stringify(base);
    for (const text of ["make it a pie chart", "conviértelo en gráfico circular", "改成饼图", "換成圓餅圖", "円グラフにして", "파이 차트로 바꿔줘"]) {
      const out = refine(base, text, ctx());
      expect([text, out.level]).toEqual([text, 1]);
      expect(chart(out.definition).visualization.type).toBe("pie");
      expect(chart(out.definition).query.top).toEqual({ n: 10, other: true });
      expect(validateDefinition(out.definition).ok).toBe(true);
    }
    expect(JSON.stringify(base)).toBe(before);
  });

  it("changes only the period, keeping blocks", () => {
    for (const text of ["only last quarter", "solo el trimestre pasado", "只看上季度", "지난 분기만"]) {
      const out = refine(base, text, ctx());
      expect([text, out.level, out.definition?.period]).toEqual([text, 1, { preset: "custom", start: "2026-07-01", end: "2026-09-30" }]);
      expect(out.definition?.blocks).toEqual(base.blocks);
      expect(out.explanation).toEqual({ key: "reports.refine.applied", params: { changes: "period" } });
    }
    expect(refine(base, "last 6 months", ctx()).definition?.period).toEqual({ preset: "last_6_months" });
  });

  it("replaces or adds dimensions and metrics; the mirrored table follows the chart", () => {
    const merchant = refine(base, "by merchant instead", ctx());
    expect(merchant.level).toBe(1);
    expect(chart(merchant.definition).query.dimensions).toEqual([{ id: "merchant" }]);
    expect(table(merchant.definition).query).toEqual(chart(merchant.definition).query);
    const monthly = refine(base, "monthly", ctx());
    expect(chart(monthly.definition).query.dimensions.map((d) => d.id)).toEqual(["date", "category"]);
    const income = refine(base, "show income instead", ctx());
    expect(chart(income.definition).query.metrics).toEqual(["total_income"]);
    const both = refine(base, "add income", ctx());
    expect(chart(both.definition).query.metrics).toEqual(["total_spending", "total_income"]);
    expect(chart(both.definition).visualization.type).toBe("bar_grouped"); // a bar of two metrics is grouped
    expect(refine(base, "top 5", ctx()).definition && chart(refine(base, "top 5", ctx()).definition).query.top).toEqual({ n: 5, other: true });
  });

  it("adds a comparison to the definition and the target query", () => {
    for (const text of ["compared with last year", "compare with last year", "同比", "对比去年", "전년 대비"]) {
      const out = refine(base, text, ctx());
      expect([text, out.level, out.definition?.comparison, out.definition?.period]).toEqual([text, 1, "previous_year", base.period]);
    }
    expect(refine(base, "compare", ctx()).definition?.comparison).toBe("previous_period");
    const out = refine(base, "compare with last year", ctx());
    expect(out.level).toBe(1);
    expect(out.definition?.comparison).toBe("previous_year");
    expect(chart(out.definition).query.comparison).toBe(true);
  });

  it("downgrades an incompatible chart with an explanation instead of faking it", () => {
    const out = refine(base, "make it a line chart", ctx());
    expect(out.level).toBe(1);
    expect(out.explanation.key).toBe("reports.resolve.visualization_downgraded");
    expect(chart(out.definition).visualization.type).not.toBe("line");
  });

  it("General Report: period refinements apply; chart refinements need a target", () => {
    const general = definitionFromTemplate("general_financial_report");
    expect(refine(general, "only last quarter", ctx()).level).toBe(1);
    expect(refine(general, "make it a pie chart", ctx())).toMatchObject({ level: 2, definition: null, explanation: { key: "reports.refine.no_target" } });
  });

  it("targets the selected block", () => {
    const two: ReportDefinition = { ...base, blocks: [...base.blocks, { id: "chart_2", type: "chart", query: { metrics: ["total_income"], dimensions: [{ id: "merchant" }] }, visualization: { type: "bar" } }] };
    const out = refine(two, "make it a donut", ctx({ blockId: "chart_2" }));
    expect(out.definition?.blocks.find((b) => b.id === "chart_2")).toMatchObject({ visualization: { type: "donut" } });
    expect(chart(out.definition).visualization.type).toBe("bar");
  });

  it("levels 2 and 3: unknown words go to BAIE, unsupported capabilities and missing data are explained", () => {
    expect(refine(base, "make it sparkle like unicorns", ctx())).toMatchObject({ level: 2, definition: null, explanation: { key: "reports.refine.unrecognized_terms" } });
    expect(refine(base, "hmm", ctx()).level).toBe(2);
    expect(refine(base, "", ctx()).level).toBe(3);
    const forecast = refine(base, "forecast next year", ctx());
    expect(forecast.level).toBe(3);
    const budget = refine(base, "show budget variance instead", ctx({ features: [] }));
    expect(budget).toMatchObject({ level: 3, explanation: { key: "reports.resolve.unavailable_data" } });
  });

  it("an invalid input definition is never refined", () => {
    const bad = { ...base, blocks: [{ id: "x", type: "chart", query: { metrics: ["DROP TABLE"], dimensions: [] }, visualization: { type: "pie" } }] } as unknown as ReportDefinition;
    expect(refine(bad, "only last quarter", ctx())).toMatchObject({ level: 2, definition: null, explanation: { key: "reports.refine.invalid_definition" } });
  });
});
