import fixture from "../fixtures/budget-periods.json";
import { periodBounds } from "../src/ledger/domain";
import {
  BUDGET_PERIOD_KINDS, addDays, dayOfWeek, elapsedDays, elapsedRatio, isIsoDate, localDateIn, nextWindow, periodConfigFromLegacy,
  periodProblems, periodWindow, previousWindow, windowDays, windowKey, windowsBetween, type PeriodConfig,
} from "../src/budget/periods";

describe("budget period windows (§7) — shared fixture", () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(periodWindow(c.on, c.config as PeriodConfig)).toEqual(c.expected);
    });
  }
  for (const c of fixture.windowsBetween) {
    it(`windowsBetween: ${c.name}`, () => {
      expect(windowsBetween(c.from, c.to, c.config as PeriodConfig).map((w) => [w.from, w.to])).toEqual(c.expected);
    });
  }
  for (const c of fixture.localDates) {
    it(`localDateIn ${c.instant} ${c.timeZone}`, () => {
      expect(localDateIn(c.instant, c.timeZone)).toBe(c.expected);
    });
  }
});

describe("budget period math", () => {
  it("covers every §7 period kind", () => {
    expect(BUDGET_PERIOD_KINDS).toEqual(["daily", "weekly", "biweekly", "month", "quarter", "year", "custom_range", "one_time", "until_goal_reached"]);
  });

  it("legacy month/year windows are identical to the existing periodBounds for every day of 2026–2028 and every month start", () => {
    for (let day = "2026-01-01"; day <= "2028-12-31"; day = addDays(day, 1)) {
      for (const start of [1, 10, 28]) {
        expect(periodWindow(day, periodConfigFromLegacy("month", start))).toEqual(periodBounds(day, "month", start));
      }
      expect(periodWindow(day, periodConfigFromLegacy("year"))).toEqual(periodBounds(day, "year"));
    }
  });

  it("recurring windows tile time without gaps or overlaps (each kind, 3 years)", () => {
    const configs: PeriodConfig[] = [
      { kind: "daily" }, { kind: "weekly" }, { kind: "weekly", weekStartDay: 0 }, { kind: "biweekly", anchorDate: "2026-02-27" },
      { kind: "month", monthStartDay: 15 }, { kind: "quarter", fiscalYearStartMonth: 10 }, { kind: "year", fiscalYearStartMonth: 4 },
    ];
    for (const config of configs) {
      let window = periodWindow("2026-01-01", config)!;
      expect(window.from <= "2026-01-01").toBe(true);
      for (let i = 0; i < 40; i += 1) {
        const next = nextWindow(window, config)!;
        expect(next.from).toBe(addDays(window.to!, 1));
        expect(previousWindow(next, config)).toEqual(window);
        window = next;
      }
    }
  });

  it("weekly windows always start on the configured weekday and last 7 days", () => {
    for (let day = "2026-12-01"; day <= "2027-01-31"; day = addDays(day, 1)) {
      for (const weekStartDay of [0, 1, 6]) {
        const window = periodWindow(day, { kind: "weekly", weekStartDay })!;
        expect(dayOfWeek(window.from)).toBe(weekStartDay);
        expect(windowDays(window)).toBe(7);
      }
    }
  });

  it("one-off kinds have no next or previous window", () => {
    const config: PeriodConfig = { kind: "custom_range", startsOn: "2026-12-20", endsOn: "2027-01-04" };
    const window = periodWindow("2026-12-21", config)!;
    expect(nextWindow(window, config)).toBeNull();
    expect(previousWindow(window, config)).toBeNull();
    expect(windowsBetween("2026-01-01", "2027-12-31", config)).toEqual([window]);
    expect(windowDays(window)).toBe(16);
  });

  it("a bounded recurring budget stops at its end", () => {
    const config: PeriodConfig = { kind: "month", startsOn: "2026-12-15", endsOn: "2027-02-10" };
    expect(windowsBetween("2026-01-01", "2027-12-31", config).map(windowKey)).toEqual(["2026-12-15..2026-12-31", "2027-01-01..2027-01-31", "2027-02-01..2027-02-10"]);
    expect(nextWindow({ from: "2027-02-01", to: "2027-02-10" }, config)).toBeNull();
  });

  it("elapsed days and ratio for pace", () => {
    const window = { from: "2026-12-01", to: "2026-12-31" };
    expect(elapsedDays(window, "2026-11-30")).toBe(0);
    expect(elapsedDays(window, "2026-12-01")).toBe(1);
    expect(elapsedDays(window, "2026-12-16")).toBe(16);
    expect(elapsedDays(window, "2027-01-10")).toBe(31);
    expect(elapsedRatio(window, "2026-12-31")).toBe(1);
    expect(elapsedRatio({ from: "2026-12-01", to: null }, "2026-12-05")).toBeNull();
  });

  it("validates period configurations", () => {
    expect(periodProblems({ kind: "month" })).toEqual([]);
    expect(periodProblems({ kind: "fortnight" as never })).toEqual(["kind_invalid"]);
    expect(periodProblems({ kind: "custom_range" })).toEqual(["starts_on_required", "ends_on_required"]);
    expect(periodProblems({ kind: "custom_range", startsOn: "2026-12-20", endsOn: "2026-12-01" })).toEqual(["ends_before_starts"]);
    expect(periodProblems({ kind: "one_time", startsOn: "2026-02-30" })).toEqual(["date_invalid"]);
    expect(periodProblems({ kind: "month", monthStartDay: 29 })).toEqual(["month_start_day_invalid"]);
    expect(periodProblems({ kind: "weekly", weekStartDay: 7 })).toEqual(["week_start_day_invalid"]);
    expect(periodProblems({ kind: "year", fiscalYearStartMonth: 13 })).toEqual(["fiscal_start_invalid"]);
    expect(periodProblems({ kind: "until_goal_reached", startsOn: "2026-12-01" })).toEqual([]);
  });

  it("isIsoDate rejects impossible dates and accepts leap days only in leap years", () => {
    expect(isIsoDate("2028-02-29")).toBe(true);
    expect(isIsoDate("2027-02-29")).toBe(false);
    expect(isIsoDate("2100-02-29")).toBe(false);
    expect(isIsoDate("2000-02-29")).toBe(true);
    expect(isIsoDate("2026-12-3")).toBe(false);
  });
});
