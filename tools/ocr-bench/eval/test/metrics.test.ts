import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { chainProven, exponentOf, fieldCorrect, matchingAccuracy, receiptFieldAccuracy, statementReconciliation, toMinor, type ReceiptReading } from "../metrics";
import { runOcrEval } from "../run";

const truth = { merchant: "BIOLADEN GRÜNE AUE", date: "2026-01-22", total: "162.53", currency: "EUR" };
const read = (over: Partial<Record<keyof ReceiptReading, { value: string | number | null; confidence?: number | null; accepted?: boolean }>> = {}): ReceiptReading => {
  const base = { merchant: "Bioladen Grune Aue", date: "2026-01-22", total: 16253, currency: "EUR" };
  return Object.fromEntries(Object.entries(base).map(([k, v]) => { const o = over[k as keyof ReceiptReading]; return [k, { value: o ? o.value : v, confidence: o?.confidence ?? 0.9, accepted: o?.accepted ?? false }]; })) as ReceiptReading;
};

describe("receipt fields", () => {
  it("folds case, accents and punctuation; totals compare in minor units", () => {
    expect(fieldCorrect("merchant", truth, { value: "bioladen grune aue", confidence: null, accepted: false }).exact).toBe(true);
    expect(fieldCorrect("total", truth, { value: 16253, confidence: null, accepted: false }).exact).toBe(true);
    expect(fieldCorrect("total", truth, { value: 1625, confidence: null, accepted: false }).exact).toBe(false);
    expect(fieldCorrect("merchant", truth, { value: "Bioladen", confidence: null, accepted: false })).toEqual({ exact: false, lenient: true });
  });
  it("zero-decimal currencies use exponent 0", () => {
    expect(exponentOf("JPY")).toBe(0);
    expect(toMinor("15780", exponentOf("JPY"))).toBe(15780);
    expect(fieldCorrect("total", { ...truth, total: "15780", currency: "JPY" }, { value: 15780, confidence: null, accepted: false }).exact).toBe(true);
  });
  it("counts accepted-but-wrong values and feeds calibration", () => {
    const r = receiptFieldAccuracy([
      { id: "a", truth, reading: read() },
      { id: "b", truth, reading: read({ total: { value: 99999, confidence: 0.99, accepted: true } }) },
      { id: "c", truth, reading: read({ date: { value: null } }) },
    ]);
    expect(r.allFieldsExact).toBe(1);
    expect(r.perField.total).toMatchObject({ exact: 2, accepted: 1, acceptedWrong: 1, acceptedWrongRate: 1 });
    expect(r.perField.date).toMatchObject({ read: 2, exact: 2 });
    expect(r.highConfidenceErrors.ids).toEqual(["b:total"]);
  });
});

describe("statement reconciliation", () => {
  const rows = [{ date: "2026-10-02", amount: "10.00", balance: "110.00" }, { date: "2026-10-03", amount: "-5.50", balance: "104.50" }];
  const good = { rows: [{ date: "2026-10-02", amountMinor: 1000 }, { date: "2026-10-03", amountMinor: -550 }], constraints: [{ code: "running_balance", holds: true, tested: 3, held: 3 }], accepted: true };
  it("a proof needs a tested balance constraint that held everywhere", () => {
    expect(chainProven(good.constraints)).toBe(true);
    expect(chainProven([{ code: "running_balance", holds: false, tested: 3, held: 2 }])).toBe(false);
    expect(chainProven([{ code: "running_balance", holds: true, tested: 0, held: 0 }])).toBe(false);
  });
  it("reports proof rate, row accuracy and false proofs", () => {
    const wrongButProven = { ...good, rows: [{ date: "2026-10-02", amountMinor: 1000 }, { date: "2026-10-03", amountMinor: -500 }] };
    const r = statementReconciliation([
      { id: "ok", truthRows: rows, read: good },
      { id: "falseproof", truthRows: rows, read: wrongButProven },
      { id: "unread", truthRows: rows, read: null },
      { id: "unproven", truthRows: rows, read: { ...good, constraints: [] } },
    ]);
    expect(r).toMatchObject({ documents: 4, understood: 3, balanceChainProven: 2, falseProof: 1, provenPrecision: 0.5, unprovenButExact: 1, acceptedWrong: 1, allRowsExact: 2 });
    expect(r.rowAccuracy).toBeCloseTo((2 + 1 + 0 + 2) / 8);
  });
});

describe("matching", () => {
  it("separates a wrong exact link from a missed one", () => {
    const r = matchingAccuracy([
      { id: "1", expectLevel: "exact", expectIds: [1], level: "exact", ids: [1] },
      { id: "2", expectLevel: "exact", expectIds: [2], level: "exact", ids: [3] },
      { id: "3", expectLevel: "exact", expectIds: [4], level: "probable", ids: [4] },
      { id: "4", expectLevel: "none", expectIds: [], level: "none", ids: [] },
    ]);
    expect(r).toMatchObject({ wrongExact: 1, exactGiven: 2, linkable: 3, levelAccuracy: 0.75 });
    expect(r.exactPrecision).toBe(0.5);
    expect(r.exactRecall).toBeCloseTo(1 / 3);
    expect(r.confusion.exact.probable).toBe(1);
  });
});

describe("end to end on the synthetic fixtures", () => {
  it("is labelled synthetic and the matcher reproduces its fixture", () => {
    const report = runOcrEval(resolve(__dirname, "../../../.."));
    expect(report.provenance).toBe("synthetic");
    expect(report.perfectText.provenance).toBe("synthetic");
    expect(report.matching.data.levelAccuracy).toBe(1);
    expect(report.matching.data.wrongExact).toBe(0);
    expect(report.perfectText.data.statementReconciliation.falseProof).toBe(0);
    expect(report.perfectText.data.receiptFields.perField.total.exactRate).toBe(1);
  });
});
