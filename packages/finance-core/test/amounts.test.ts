import fixture from "../fixtures/amount-resolution.json";
import fxFixture from "../fixtures/fx.json";
import { deriveRate, displayConvert, resolveAmounts, type AmountFacts } from "../src/amounts";
import type { FxSnapshot } from "../src/fx";

// The same cases replay in test/services/finance/multi_currency/amount_resolution_contract_test.rb.
type Case = { name: string; facts: unknown; expected?: unknown; error?: string };
const cases = fixture.cases as Case[];

describe("amount resolution contract", () => {
  it("covers at least twenty named cases including mixed settlement", () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
    expect(cases.some((c) => c.error === "mixed_settlement")).toBe(true);
  });

  it.each(cases.map((c) => [c.name, c] as const))("resolves %s like the Ruby Resolver", (_name, example) => {
    const facts = example.facts as AmountFacts;
    if (example.error) expect(() => resolveAmounts(facts)).toThrow(example.error);
    else expect(resolveAmounts(facts)).toEqual(example.expected);
  });

  it("refuses Numbers for money and unknown statuses", () => {
    expect(() => resolveAmounts({ recorded: { amount: -1 as unknown as string, currency: "USD" } })).toThrow("invalid_decimal");
    expect(() => resolveAmounts({ recorded: { amount: "1", currency: "USD" }, bank_posting_status: "lost" as never })).toThrow("invalid_status");
  });
});

describe("deriveRate", () => {
  it("derives settled ÷ original only when both sides are known and no fee is separate", () => {
    expect(deriveRate({ settled_amount: "-725.00", original_amount: "-100.00", settled_currency: "CNY", original_currency: "USD" })).toBe("7.25");
    expect(deriveRate({ settled_amount: "-725.00", original_amount: "-100.00", settled_currency: "CNY", original_currency: "USD", fee_amount: "3.00" })).toBeNull();
    expect(deriveRate({ settled_amount: "-725.00", original_amount: null, settled_currency: "CNY", original_currency: "USD" })).toBeNull();
    expect(deriveRate({ settled_amount: "-100.00", original_amount: "-100.00", settled_currency: "USD", original_currency: "USD" })).toBeNull();
    expect(deriveRate({ settled_amount: "725.00", original_amount: "-100.00", settled_currency: "CNY", original_currency: "USD" })).toBeNull();
  });
});

describe("displayConvert", () => {
  const sheet: FxSnapshot = { ...fxFixture, id: "a".repeat(64), published_at: null, observed_on: {}, rate_type: "daily_reference" } as FxSnapshot;
  const find = (name: string) => resolveAmounts(cases.find((c) => c.name === name)!.facts as AmountFacts);

  it("labels a pending foreign estimate converted at market", () => {
    const pending = find("pending_usd_on_cny_card");
    const result = displayConvert(pending, "USD", sheet, sheet.effective_on);
    expect(result).toMatchObject({ amount: "-100.00", currency: "USD", estimated: true, market: false, complete: true });
    expect(result.components[0]).toMatchObject({ kind: "estimated", rate_type: "identity", converted_amount: "-100.00" });
    const other = Object.keys(sheet.rates).find((code) => code !== "USD" && code !== sheet.base)!;
    const converted = displayConvert(pending, other, sheet, sheet.effective_on);
    expect(converted).toMatchObject({ estimated: true, market: true, complete: true });
    expect(converted.amount).not.toBeNull();
  });

  it("is incomplete when a component cannot be valued or the estimate is unknown", () => {
    expect(displayConvert(find("partial_settlement_unknown_portion"), "CNY", null, sheet.effective_on)).toMatchObject({ complete: false, amount: null, known_amount: "-725.00" });
    expect(displayConvert(find("cancelled_unsettled"), "USD", sheet, sheet.effective_on)).toMatchObject({ complete: false, amount: null, components: [] });
    expect(displayConvert(find("usd_settled_in_cny_derived_rate"), "USD", null, sheet.effective_on)).toMatchObject({ complete: false, market: false, estimated: false });
  });
});
