import fixture from "../fixtures/budget-restatements.json";
import { closable, closePolicy, DEFAULT_CLOSE_POLICY, inGrace, planRestatements, type ClosePolicy, type RestatablePeriod } from "../src/budget/restatement";
import { localDateIn, periodWindow, windowsBetween, type PeriodConfig } from "../src/budget/periods";

describe("closed budget periods and late data (F4 / O4) — shared fixture", () => {
  for (const c of fixture.policies) it(`policy: ${c.name}`, () => expect(closePolicy(c.mode, c.graceDays)).toEqual(c.expected));
  for (const c of fixture.closable) {
    it(`closing: ${c.name}`, () => {
      expect(closable(c.to, c.today, c.policy as ClosePolicy)).toBe(c.closable);
      expect(inGrace(c.to, c.today, c.policy as ClosePolicy)).toBe(c.inGrace);
    });
  }
  for (const c of fixture.chains) {
    it(`chain: ${c.name}`, () => {
      const before = JSON.stringify(c.periods);
      expect(planRestatements(c.periods as RestatablePeriod[], c.policy as ClosePolicy)).toEqual(c.expected);
      expect(JSON.stringify(c.periods)).toBe(before);
    });
  }
});

describe("closed budget periods — behaviour", () => {
  it("the default (O4 undecided) closes when the engine always did and never changes a figure afterwards", () => {
    expect(DEFAULT_CLOSE_POLICY).toEqual({ mode: "grace_period", graceDays: 0 });
    expect(closePolicy()).toEqual(DEFAULT_CLOSE_POLICY);
    expect(closable("2026-11-30", "2026-12-01")).toBe(true);
    const late = fixture.chains.find((chain) => chain.periods.length > 1)!;
    const planned = planRestatements(late.periods as RestatablePeriod[]);
    expect(planned.length).toBeGreaterThan(0);
    expect(planned.every((item) => !item.applied)).toBe(true);
  });

  it("a restatement run is idempotent: applying its result leaves nothing to restate", () => {
    const chain = fixture.chains[1];
    const planned = planRestatements(chain.periods as RestatablePeriod[], chain.policy as ClosePolicy);
    const applied = (chain.periods as RestatablePeriod[]).map((period) => {
      const fix = planned.find((item) => item.from === period.from);
      return fix ? { ...period, spentMinor: fix.spentMinor, carriedInMinor: fix.carriedInMinor, carryOutMinor: fix.carryOutMinor } : period;
    });
    expect(planRestatements(applied, chain.policy as ClosePolicy)).toEqual([]);
  });

  it("time zones: the same instant closes November in Auckland and not yet in Los Angeles", () => {
    const instant = "2026-12-01T09:00:00Z";
    const auckland = localDateIn(instant, "Pacific/Auckland");
    const losAngeles = localDateIn(instant, "America/Los_Angeles");
    expect([auckland, losAngeles]).toEqual(["2026-12-01", "2026-12-01"]);
    const early = "2026-12-01T05:00:00Z";
    expect(localDateIn(early, "Pacific/Auckland")).toBe("2026-12-01");
    expect(localDateIn(early, "America/Los_Angeles")).toBe("2026-11-30");
    expect(closable("2026-11-30", localDateIn(early, "Pacific/Auckland"))).toBe(true);
    expect(closable("2026-11-30", localDateIn(early, "America/Los_Angeles"))).toBe(false);
  });

  it("custom periods: biweekly and month-start-day windows close and wait by their own end dates", () => {
    const biweekly: PeriodConfig = { kind: "biweekly", startsOn: "2026-11-02" };
    const windows = windowsBetween("2026-11-02", "2026-12-13", biweekly);
    expect(windows.map((w) => `${w.from}..${w.to}`)).toEqual(["2026-11-02..2026-11-15", "2026-11-16..2026-11-29", "2026-11-30..2026-12-13"]);
    const grace = closePolicy("grace_period", 10);
    expect(windows.map((w) => closable(w.to, "2026-12-09", grace))).toEqual([true, false, false]);
    expect(windows.map((w) => inGrace(w.to, "2026-12-09", grace))).toEqual([false, true, false]);
    const payday = periodWindow("2026-12-10", { kind: "month", monthStartDay: 25 })!;
    expect(payday).toMatchObject({ from: "2026-11-25", to: "2026-12-24" });
    expect(closable(payday.to, "2026-12-25")).toBe(true);
    expect(closable(payday.to, "2026-12-24")).toBe(false);
  });

  it("a multi-period chain keeps each period's carried-in equal to the corrected carry-out before it", () => {
    const periods: RestatablePeriod[] = Array.from({ length: 6 }, (_, index) => {
      const month = String(index + 1).padStart(2, "0");
      const last = ["31", "28", "31", "30", "31", "30"][index];
      return { from: `2026-${month}-01`, to: `2026-${month}-${last}`, plannedMinor: 10000, carriedInMinor: index * 2000, spentMinor: 8000, carryOutMinor: (index + 1) * 2000,
        measuredSpentMinor: index === 1 ? 9500 : 8000, rollover: { mode: "both" as const } };
    });
    const planned = planRestatements(periods, closePolicy("restatement"));
    expect(planned.map((item) => item.from)).toEqual(["2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01"]);
    expect(planned.map((item) => item.reason)).toEqual(["data", "carry_chain", "carry_chain", "carry_chain", "carry_chain"]);
    for (let index = 1; index < planned.length; index += 1) expect(planned[index].carriedInMinor).toBe(planned[index - 1].carryOutMinor);
    expect(planned.at(-1)!.carryOutMinor).toBe(12000 - 1500);
  });
});
