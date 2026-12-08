import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runEvaluation } from "./eval";

describe("H8 synthetic evaluation (seeded; synthetic data only)", () => {
  const metrics = runEvaluation();
  it("makes no wrong exact link, and is deterministic", () => {
    console.log(`H8 synthetic metrics:\n${JSON.stringify(metrics, null, 2)}`);
    const target = resolve(__dirname, "../../../../../tools/ocr-bench/results/h8-matching.json");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(metrics, null, 2)}\n`);
    expect(metrics.wrongExactDetails).toEqual([]);
    expect(metrics.exact.wrong).toBe(0);
    expect(JSON.stringify(runEvaluation())).toBe(JSON.stringify(metrics));
  });
  it("covers the adversarial scenarios and still links the plain cases", () => {
    for (const scenario of ["adjacent_same_amount", "two_currencies", "currency_only_elsewhere", "refund_equals_purchase", "duplicate_ledger", "missing_receipt", "invoice_instalments", "pending_posted_pair", "pending_only"]) {
      expect(metrics.byScenario[scenario]?.documents).toBeGreaterThan(0);
    }
    expect(metrics.ledgerTransactions).toBeGreaterThan(300);
    expect(metrics.exact.recall ?? 0).toBeGreaterThan(0.5);
    expect(metrics.byScenario.adjacent_same_amount.exact).toBe(0);
    expect(metrics.byScenario.missing_receipt.none).toBe(metrics.byScenario.missing_receipt.documents);
    expect(metrics.refundLinks.exact).toBe(0);
    expect(metrics.refundLinks.wrong).toBe(0);
    expect(metrics.skipped).toBe(0);
  });
});
