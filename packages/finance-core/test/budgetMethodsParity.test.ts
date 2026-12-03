// Shared Ruby/TypeScript parity cases for the eight budgeting methods. The same JSON is run by
// test/services/finance/budget_methods_test.rb against Finance::BudgetMethods; a case that passes here
// and fails there (or the reverse) is a platform discrepancy (spec §22/§23).
import fixtures from "./fixtures/budget-methods.json";
import * as methods from "../src/budget/methods";

type Fn = (...args: unknown[]) => unknown;

function expectSubset(actual: unknown, expected: unknown, path: string): void {
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), `${path} is an array`).toBe(true);
    expect((actual as unknown[]).length, `${path}.length`).toBe(expected.length);
    expected.forEach((value, index) => expectSubset((actual as unknown[])[index], value, `${path}[${index}]`));
  } else if (expected !== null && typeof expected === "object") {
    expect(actual !== null && typeof actual === "object", `${path} is an object`).toBe(true);
    for (const [key, value] of Object.entries(expected)) {
      expect(Object.prototype.hasOwnProperty.call(actual, key), `${path}.${key} exists`).toBe(true);
      expectSubset((actual as Record<string, unknown>)[key], value, `${path}.${key}`);
    }
  } else {
    expect(actual, path).toEqual(expected);
  }
}

describe("budget method parity fixtures", () => {
  for (const testCase of fixtures.cases) {
    it(testCase.name, () => {
      const fn = (methods as unknown as Record<string, Fn>)[testCase.fn];
      expect(typeof fn, testCase.fn).toBe("function");
      expectSubset(fn(...(testCase.args as unknown[])), testCase.expected, testCase.fn);
    });
  }
});
