import { alignRows, breakdown, compareRuns, scoreRun, summarize, totalOf } from "./score";
import { selfcheckCases, selfcheckOutcomes } from "./selfcheck";

describe("scorer self-check", () => {
  const run = scoreRun("fixture", selfcheckCases, selfcheckOutcomes);
  const s = summarize(totalOf(run));
  it("transactions", () => {
    expect(s.transactions).toMatchObject({ truthRows: 4, extractedRows: 4, matchedRows: 3 });
    expect(s.transactions.amount).toMatchObject({ n: 3, d: 4 }); // the wrong-amount row is paired by position inside the gap, its date still counts
    expect(s.transactions.date).toMatchObject({ n: 4, d: 4 });
    expect(s.transactions.balance).toMatchObject({ n: 4, d: 4 });
  });
  it("receipts", () => {
    expect(s.receiptFields.merchant).toMatchObject({ n: 2, d: 2 });
    expect(s.receiptFields.total).toMatchObject({ n: 1, d: 2 });
    expect(s.receiptFields.tax).toMatchObject({ n: 1, d: 2 });
    expect(s.receiptFields.tip.spurious).toBe(1);
  });
  it("silent incorrect, coverage, reconciliation, ambiguity", () => {
    // accepted: s1 2 rows, s2 2 rows (one wrong), r1 total. Wrong: s2 row 2.
    expect(s.silentIncorrect).toMatchObject({ acceptedValues: 5, wrong: 1, cases: 1, caseIds: ["s2"] });
    expect(s.autoAcceptCoverage).toMatchObject({ n: 4, d: 6 }); // s1 2 + s2 1 + r1 1 of 4 rows + 2 totals
    expect(s.reconciliation.falseReconciliations).toEqual({ count: 1, ids: ["s2"] });
    expect(s.reconciliation.checkableCleanClaimed).toMatchObject({ n: 1, d: 1 });
    expect(s.ambiguity.ambiguousOrUnrecoverableProtected).toMatchObject({ n: 2, d: 2 }); // r1 and r2: document not accepted, no wrong value accepted
    expect(s.currencyAccuracy).toMatchObject({ n: 3, d: 4 });
  });
  it("alignment tolerates a wrong field and groups", () => {
    expect(alignRows(["a", "x", "c"], ["a", "y", "c"])).toEqual({ partner: [0, 1, 2], anchor: [true, false, true] });
    expect(Object.keys(breakdown(run, "corruption")).sort()).toEqual(["char_confusion", "clean", "decimal_separator", "dropped_line"]);
    expect(compareRuns(run, run).regressions.count).toBe(0);
  });
});
