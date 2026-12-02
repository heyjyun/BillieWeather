// The TypeScript engine replays the same independent reference cases as the Ruby engine
// (test/services/tax/calculator_test.rb), so web and native clients calculate identically.
import { describe, expect, it } from "vitest";
import cases from "../fixtures/calculation-cases.json";
import { calculate, cents, dec, rulePackFor, toMoneyString, UnsupportedFilingStatus } from "../src";

describe("tax calculator (shared contract)", () => {
  for (const c of cases.cases as Array<{ name: string; year: number; filing_status: string; wages?: string; self_employment_net?: string; expected: Record<string, string> }>) {
    it(`reference case: ${c.name}`, () => {
      const pack = rulePackFor("US", c.year)!;
      const result = calculate(pack, { filingStatus: c.filing_status, wages: c.wages, seNet: c.self_employment_net });
      for (const [key, expected] of Object.entries(c.expected)) {
        const actual = (result as unknown as Record<string, string | null>)[key];
        expect(actual ?? "0.00", key).toBe(expected);
      }
    });
  }

  it("knowledge-only jurisdictions and unverified years never calculate", () => {
    expect(rulePackFor("GB", 2025)).toBeUndefined();
    expect(rulePackFor("US", 2019)).toBeUndefined();
  });

  it("refuses an unsupported filing status instead of defaulting", () => {
    expect(() => calculate(rulePackFor("US", 2025)!, { filingStatus: "qualifying_surviving_spouse", wages: "1" })).toThrow(UnsupportedFilingStatus);
  });

  it("rounds half up to cents exactly", () => {
    expect(toMoneyString(cents(dec("2.005")))).toBe("2.01");
    expect(toMoneyString(cents(dec("-2.005")))).toBe("-2.01");
    expect(toMoneyString(dec("0.1"))).toBe("0.10");
  });
});
