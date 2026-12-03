// Period presets, comparison windows and buckets (fixtures/parity/periods.json is also run by Ruby).
import periods from "../../fixtures/parity/periods.json";
import { bucketBounds, bucketKey, bucketKeys, comparisonPeriod, factsWindow, resolvePeriod, type ReportPeriod } from "../../src/studio";

describe("Reports 2.0 periods", () => {
  for (const c of periods.cases) {
    it(`${c.period.preset} on ${c.today}`, () => {
      const resolved = resolvePeriod(c.period as ReportPeriod, c.today);
      expect({ start: resolved.start, end: resolved.end }).toEqual(c.expected);
      const prev = comparisonPeriod(resolved, "previous_period");
      const year = comparisonPeriod(resolved, "previous_year");
      expect(prev ? [prev.start, prev.end] : null).toEqual(c.previous_period);
      expect(year ? [year.start, year.end] : null).toEqual(c.previous_year);
      expect(comparisonPeriod(resolved, "none")).toBeNull();
    });
  }

  it("facts window is the union of period and comparison", () => {
    expect(factsWindow({ period: { preset: "last_month" }, comparison: "previous_year" }, "2026-12-03")).toEqual({ start: "2025-11-01", end: "2026-11-30" });
    expect(factsWindow({ period: { preset: "this_month" }, comparison: "none" }, "2026-12-03")).toEqual({ start: "2026-12-01", end: "2026-12-03" });
    expect(factsWindow({ period: { preset: "all_time" }, comparison: "previous_period" }, "2026-12-03")).toEqual({ start: null, end: "2026-12-03" });
  });

  it("buckets by day, ISO week (Monday), month, quarter and year", () => {
    expect(bucketKey("2026-12-03", "day")).toBe("2026-12-03");
    expect(bucketKey("2026-12-03", "week")).toBe("2026-11-30");
    expect(bucketKey("2026-11-29", "week")).toBe("2026-11-23"); // Sunday belongs to the week starting Monday 23rd
    expect(bucketKey("2026-12-03", "month")).toBe("2026-12");
    expect(bucketKey("2026-12-03", "quarter")).toBe("2026-Q4");
    expect(bucketKey("2026-12-03", "year")).toBe("2026");
    expect(bucketBounds("2024-Q1", "quarter")).toEqual({ start: "2024-01-01", end: "2024-03-31" });
    expect(bucketBounds("2024-02", "month")).toEqual({ start: "2024-02-01", end: "2024-02-29" });
    expect(bucketKeys("2026-01-15", "2026-04-02", "month")).toEqual(["2026-01", "2026-02", "2026-03", "2026-04"]);
    expect(bucketKeys("2026-11-25", "2026-12-08", "week")).toEqual(["2026-11-23", "2026-11-30", "2026-12-07"]);
    expect(bucketKeys("2025-12-31", "2026-01-01", "year")).toEqual(["2025", "2026"]);
  });
});
