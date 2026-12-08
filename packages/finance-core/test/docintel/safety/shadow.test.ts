// Shadow mode: a report beside the existing flow that can never be the ground for a ledger write.
import { parseReceiptText } from "../../../src/receipt/parse";
import { shadowFinancialSafety } from "../../../src/docintel/safety";
import { buildKnown } from "./known";

const dev = buildKnown("dev");
const options = (item: (typeof dev)[number]) => ({ today: item.today, deviceCurrency: item.deviceCurrency, ...(item.truth.currency ? { currency: item.truth.currency } : {}) });

test("every report is a shadow that authorises nothing", () => {
  for (const item of dev.filter((_, index) => index % 6 === 0)) {
    const report = shadowFinancialSafety(item.ocr, options(item));
    expect(report.mode).toBe("shadow");
    expect(report.status).toBe("ok");
    expect(report.ledgerWriteAuthorized).toBe(false);
    for (const entry of report.attention) expect(entry.decision).not.toBe("verified_candidate");
  }
});

test("it never throws: input that is not a recognition result becomes a failed report", () => {
  const report = shadowFinancialSafety(null as never, { today: "2026-12-08" });
  expect(report).toMatchObject({ status: "failed", decision: "insufficient_evidence", ledgerWriteAuthorized: false });
});

test("the legacy parser is a second reader: its total is compared, not replaced", () => {
  const outcomes = { agree: 0, disagree: 0, one_missing: 0 };
  for (const item of dev.filter((candidate) => candidate.truth.docType === "receipt" && candidate.corruptions.length === 0)) {
    const lines = item.ocr.pages.flatMap((page) => page.lines.map((line) => ({ text: line.text, confidence: line.confidence ?? null })));
    const legacy = parseReceiptText(lines, { defaultCurrency: item.truth.currency, today: item.today, dateOrder: null });
    const before = JSON.stringify(legacy);
    const report = shadowFinancialSafety(item.ocr, options(item), { party: "payer" }, legacy);
    expect(JSON.stringify(legacy)).toBe(before);
    expect(report.legacyComparison).not.toBeNull();
    outcomes[report.legacyComparison!.total] += 1;
  }
  expect(outcomes.agree).toBeGreaterThan(0);
});

test("a failing sum yields a proposal for a person, and the report still authorises nothing", () => {
  const item = dev.find((candidate) => candidate.id === "dev/card-cr-summary/s4")!;
  const report = shadowFinancialSafety(item.ocr, options(item));
  expect(report.proposals[0]).toMatchObject({ outcome: "suggested_correction" });
  expect(report.decision).not.toBe("verified_candidate");
  expect(report.ledgerWriteAuthorized).toBe(false);
});

test("a receipt report carries what H6 read, with the decision on each field, and invents nothing", () => {
  let verifiedTotals = 0;
  for (const item of dev.filter((candidate) => candidate.truth.docType === "receipt" && candidate.corruptions.length === 0)) {
    const report = shadowFinancialSafety(item.ocr, options(item), { party: "payer" });
    const output = report.receiptOutput!;
    expect(output.exponent).toBe(item.truth.exponent);
    expect(output.currency.decision === "verified_candidate" ? output.currency.value : null).toSatisfy((value: string | null) => value === null || value === item.truth.currency);
    if (output.total.decision === "verified_candidate") { verifiedTotals += 1; expect(output.total.value).toBe(item.truth.amounts?.total); }
    if (output.date.decision === "verified_candidate") expect(output.date.value).toBe(item.truth.date);
  }
  expect(verifiedTotals).toBeGreaterThan(0);
  const statement = dev.find((candidate) => candidate.truth.docType !== "receipt")!;
  expect(shadowFinancialSafety(statement.ocr, options(statement)).receiptOutput).toBeNull();
});
