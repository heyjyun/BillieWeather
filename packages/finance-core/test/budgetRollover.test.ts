import fixture from "../fixtures/budget-rollover.json";
import { availableWithCarry, computeRollover, rolloverChain, rolloverKey, rolloverProblems, type ClosingPeriod, type RolloverPolicy } from "../src/budget/rollover";

describe("rollover (§7) — shared fixture", () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      const result = computeRollover(c.period as ClosingPeriod, c.policy as RolloverPolicy);
      expect(result.carryMinor).toBe(c.carryMinor);
      expect(result.remainderMinor).toBe(c.remainderMinor);
      if (c.lines) expect(result.lines.map(({ label, carryMinor }) => ({ label, carryMinor }))).toEqual(c.lines);
    });
  }
});

describe("rollover determinism and idempotency", () => {
  const rows = [
    { from: "2026-10-01", plannedMinor: 50000, spentMinor: 40000 },
    { from: "2026-11-01", plannedMinor: 50000, spentMinor: 65000 },
    { from: "2026-12-01", plannedMinor: 50000, spentMinor: 20000 },
  ];

  it("chains carries period to period", () => {
    const chain = rolloverChain(rows, { mode: "both" });
    expect(chain.map((r) => [r.carriedInMinor, r.carryOutMinor, r.availableMinor])).toEqual([[0, 10000, 50000], [10000, -5000, 60000], [-5000, 25000, 45000]]);
  });

  it("is order-independent and repeatable (replaying gives the same chain)", () => {
    const once = rolloverChain(rows, { mode: "both", surplusCapMinor: 8000 });
    const again = rolloverChain([...rows].reverse(), { mode: "both", surplusCapMinor: 8000 });
    expect(again).toEqual(once);
    expect(rolloverChain(rows, { mode: "both", surplusCapMinor: 8000 })).toEqual(once);
  });

  it("per-line chains carry each envelope separately", () => {
    const chain = rolloverChain([
      { from: "2026-11-01", plannedMinor: 30000, spentMinor: 25000, lines: [{ label: "Food", plannedMinor: 20000, spentMinor: 15000 }, { label: "Fun", plannedMinor: 10000, spentMinor: 10000 }] },
      { from: "2026-12-01", plannedMinor: 30000, spentMinor: 30000, lines: [{ label: "Food", plannedMinor: 20000, spentMinor: 26000 }, { label: "Fun", plannedMinor: 10000, spentMinor: 4000 }] },
    ], { mode: "surplus", perLine: true });
    // Food carried 5000 in, then spent 26000 of 25000 available → no carry; Fun 6000 left → carries.
    expect(chain.map((r) => r.carryOutMinor)).toEqual([5000, 6000]);
  });

  it("stable idempotency keys and never-negative availability", () => {
    expect(rolloverKey(42, "2026-12-01")).toBe("budget:42:rollover:2026-12-01");
    expect(availableWithCarry(10000, -15000)).toBe(0);
    expect(rolloverProblems({ mode: "sometimes" as never })).toEqual(["mode_invalid"]);
    expect(rolloverProblems({ mode: "both", surplusCapMinor: -1 })).toEqual(["cap_invalid"]);
    expect(rolloverProblems({ mode: "both", surplusCapMinor: 0, deficitCapMinor: null })).toEqual([]);
  });
});
