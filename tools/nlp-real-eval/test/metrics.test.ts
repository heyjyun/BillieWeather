import { describe, expect, it } from "vitest";
import { breakdownBy, causeOf, errorsByCause, kindAccuracy, merchantResolution, regionOf, reportingImpact, type Observation } from "../analysis";
import { calibrationSummary, highConfidenceErrors, reliabilityBins, selectiveCurve } from "../calibration";
import { measure, percentile, summarizeLatency } from "../perf";
import { aggregate, assertReport, label, singleProvenance } from "../provenance";

const obs = (key: string | null, got: string | null, extra: Partial<Observation["item"]> = {}, pred: Partial<Observation["prediction"]> = {}, amountMinor = -1000): Observation => ({
  item: { id: "x", description: "SYNTHETIC", amountMinor, accountType: null, source: "t", lang: "en", expect: { key, accept: key ? [key.split(".")[0]] : [], kind: "expense", merchant: null }, tags: [], ...extra },
  prediction: { key: got, ...pred }, currency: "USD",
});

describe("provenance", () => {
  it("refuses to aggregate mixed labels and unknown labels", () => {
    expect(() => singleProvenance([{ provenance: "synthetic" }, { provenance: "real" }])).toThrow(/mixed provenance: real \+ synthetic/);
    expect(() => aggregate([label("synthetic", 1), label("mocked-model", 2)], (x) => x)).toThrow(/mixed/);
    expect(() => label("fake" as never, 1)).toThrow(/unknown provenance/);
    expect(() => assertReport({})).toThrow(/no valid provenance/);
  });
  it("combines like labels", () => {
    expect(aggregate([label("real", 1), label("real", 2)], (x) => x.reduce((a, b) => a + b, 0))).toEqual({ provenance: "real", data: 3 });
  });
});

describe("calibration", () => {
  const items = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, confidence: 0.95, correct: i < 9 })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, confidence: 0.6, correct: i < 3 })),
  ];
  it("bins, ECE, MCE and Brier are computed by hand-checkable values", () => {
    const bins = reliabilityBins(items);
    expect(bins.map((b) => [b.from, b.count, b.accuracy])).toEqual([[0.6, 10, 0.3], [0.95, 10, 0.9]]);
    const s = calibrationSummary(items);
    expect(s.ece).toBeCloseTo(0.5 * 0.3 + 0.5 * 0.05, 10);
    expect(s.mce).toBeCloseTo(0.3, 10);
    expect(s.overconfident).toBe(1);
    expect(s.brier).toBeCloseTo((9 * 0.05 ** 2 + 0.95 ** 2 + 3 * 0.4 ** 2 + 7 * 0.6 ** 2) / 20, 10);
  });
  it("a perfectly calibrated set has zero ECE; empty input is null, not zero", () => {
    expect(calibrationSummary([{ id: "1", confidence: 1, correct: true }]).ece).toBe(0);
    expect(calibrationSummary([]).ece).toBeNull();
  });
  it("lists high-confidence errors most confident first, ids only", () => {
    const r = highConfidenceErrors([{ id: "p", confidence: 0.9, correct: false }, { id: "q", confidence: 0.99, correct: false }, { id: "r", confidence: 0.99, correct: true }, { id: "s", confidence: 0.5, correct: false }], 0.85);
    expect(r).toMatchObject({ above: 3, wrong: 2, ids: ["q", "p"] });
    expect(r.wrongRate).toBeCloseTo(2 / 3);
  });
  it("selective curve trades coverage for accuracy", () => {
    const c = selectiveCurve(items, [0, 0.9]);
    expect(c[0]).toMatchObject({ coverage: 1, accuracy: 0.6 });
    expect(c[1]).toMatchObject({ coverage: 0.5, accuracy: 0.9 });
  });
});

describe("error analysis", () => {
  it("assigns one cause per observation", () => {
    expect(causeOf(obs("food.coffee", "food.coffee"))).toBe("correct");
    expect(causeOf(obs("food.coffee", "food.groceries"))).toBe("wrong_same_parent");
    expect(causeOf(obs("food.coffee", "shopping.hobbies"))).toBe("wrong_cross_parent");
    expect(causeOf(obs("food.coffee", "income.salary"))).toBe("wrong_bucket");
    expect(causeOf(obs("food.coffee", null))).toBe("missed_no_merchant");
    expect(causeOf(obs("food.coffee", null, {}, { merchantNames: ["starbucks"] }))).toBe("missed_merchant_known");
    expect(causeOf(obs(null, null))).toBe("correct_abstain");
    expect(causeOf(obs(null, "food.coffee"))).toBe("false_positive_unknown");
    expect(causeOf(obs("food.coffee", "shopping.hobbies", { expect: { key: "food.coffee", accept: ["food"], kind: "expense", merchant: "starbucks" } }, { merchantNames: ["delta"] }))).toBe("wrong_merchant_misresolved");
  });
  it("shares of errors exclude correct outcomes", () => {
    const r = errorsByCause([obs("a.b", "a.b"), obs("a.b", "a.c"), obs("a.b", null)]);
    expect(r).toMatchObject({ n: 3, errors: 2 });
    expect(r.shareOfErrors.wrong_same_parent).toBe(0.5);
  });
});

describe("reporting impact", () => {
  it("moves money between category roots and income/expense buckets, per currency", () => {
    const rows = [
      obs("food.coffee", "food.groceries", {}, {}, -1000), // same root: not moved
      obs("food.coffee", "shopping.hobbies", {}, {}, -3000), // moved root, same bucket
      obs("income.salary", null, {}, {}, 5000), // abstained: stays income by sign
      obs("income.salary", "transfers.internal", {}, {}, 2000), // crosses bucket
      obs(null, "food.coffee", {}, {}, -999), // no gold: ignored
    ];
    const usd = reportingImpact(rows).USD;
    expect(usd.rows).toBe(4);
    expect(usd.movedRows).toBe(3);
    expect(usd.shareOfAbsoluteMoved).toBeCloseTo(10000 / 11000);
    expect(usd.shareOfAbsoluteAcrossBuckets).toBeCloseTo(2000 / 11000);
    expect(usd.categories.food).toMatchObject({ truthMinor: -4000, predictedMinor: -1000, deltaMinor: 3000 });
    expect(usd.categories.uncategorized.predictedMinor).toBe(5000);
    expect(usd.buckets.income).toMatchObject({ truthMinor: 7000, predictedMinor: 5000, deltaMinor: -2000 });
    expect(usd.buckets.transfer.deltaMinor).toBe(2000);
    expect(usd.netTruthMinor).toBe(usd.netPredictedMinor);
  });
  it("never sums across currencies", () => {
    const eur = { ...obs("food.coffee", "food.coffee"), currency: "EUR" };
    expect(Object.keys(reportingImpact([obs("food.coffee", "food.coffee"), eur])).sort()).toEqual(["EUR", "USD"]);
  });
});

describe("merchant, kind and region", () => {
  const withMerchant = (merchant: string | null, names: string[]) => obs("food.coffee", "food.coffee", { expect: { key: "food.coffee", accept: [], kind: "expense", merchant } }, { merchantNames: names });
  it("merchant resolution separates hit, wrong, miss and false merchant", () => {
    const r = merchantResolution([withMerchant("starbucks", ["Starbucks Corp"]), withMerchant("starbucks", ["Dunkin"]), withMerchant("starbucks", []), withMerchant(null, ["Acme"]), withMerchant(null, [])]);
    expect(r).toMatchObject({ labelled: 3, hit: 1, wrong: 1, miss: 1, none: 2, falseMerchant: 1, noneOk: 1 });
    expect(r.precision).toBe(0.5);
  });
  it("kind accuracy has a confusion matrix and skips cases without a kind", () => {
    const r = kindAccuracy([obs("a.b", "a.b", {}, { kind: "expense" }), obs("a.b", "a.b", {}, { kind: "transfer" }), obs("a.b", "a.b")]);
    expect(r.n).toBe(2);
    expect(r.accuracy).toBe(0.5);
    expect(r.confusion.expense).toEqual({ expense: 1, transfer: 1 });
  });
  it("regions come from the currency, else the language, and small cells are suppressed", () => {
    expect(regionOf("eur", "de")).toBe("EU");
    expect(regionOf(null, "de")).toBe("lang:de");
    const list = [...Array.from({ length: 5 }, () => ({ ...obs("a.b", "a.b"), region: "US" })), { ...obs("a.b", null), region: "JP" }];
    const b = breakdownBy(list, (o) => o.region!);
    expect(b.JP).toEqual({ suppressed: true, n: 1 });
    expect(b.US).toMatchObject({ n: 5, accuracy: 1 });
  });
});

describe("performance", () => {
  it("percentiles use nearest rank", () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4], 95)).toBe(4);
    expect(summarizeLatency([1, 1, 1, 1]).throughputPerSec).toBeCloseTo(1000);
  });
  it("measure times every input and reports memory", () => {
    let calls = 0;
    const r = measure([1, 2, 3, 4, 5], () => { calls++; }, { warmup: 2, sampleEvery: 1 });
    expect(calls).toBe(7);
    expect(r.latency.n).toBe(5);
    expect(r.memory.rssPeakMB).toBeGreaterThanOrEqual(r.memory.rssBeforeMB);
  });
});
