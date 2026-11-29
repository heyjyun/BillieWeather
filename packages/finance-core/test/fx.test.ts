import fixture from "../fixtures/fx.json";
import { convertFx, fxPositionChange, validateFxSnapshot, valuationCurrencies, type FxSnapshot } from "../src/fx";

const sheet: FxSnapshot = {...fixture, id: "a".repeat(64), published_at: null, observed_on: {}, rate_type: "daily_reference"};
describe("FX decimal contract", () => {
  it.each(fixture.cases)("values %s %s in %s", (amount, from, to, expected) => {
    expect(convertFx(amount, from, to!, sheet.effective_on, sheet).converted_amount).toBe(expected);
  });
  it("separates a fixed opening holding's revaluation from changes in quantity", () => {
    const old = {...sheet, rates:{...sheet.rates, CNY:"7"}, effective_on:"2024-05-09"};
    const holding = {account:"bank", liability:false, currency:"CNY", amount:"100000"};
    const change = fxPositionChange([holding],[{...holding, amount:"100072"}],"USD",sheet.effective_on,old,sheet);
    expect(change).toMatchObject({fx_change:"-396.82", balance_change:"10.00", total_change:"-386.82"});
  });
  it("reports stale observations and refuses look-ahead", () => {
    expect(convertFx("1","EUR","CNY","2024-05-20",sheet).warnings).toContain("stale_reference");
    expect(convertFx("1","EUR","CNY","2024-05-09",sheet).converted_amount).toBeNull();
  });
  it("validates dates, positive quotes, ISO minor units and the offshore extension", () => {
    validateFxSnapshot(sheet);
    expect(valuationCurrencies).toContain("CNH");
    expect(() => validateFxSnapshot({...sheet, effective_on:"2024-02-31"})).toThrow();
    expect(() => validateFxSnapshot({...sheet, rates:{...sheet.rates, EUR:"-0.1"}})).toThrow();
  });
});
