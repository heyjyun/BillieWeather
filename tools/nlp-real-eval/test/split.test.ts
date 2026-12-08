import { describe, expect, it } from "vitest";
import { bucketOf, merchantKey, splitOf } from "../split";

const word = (i: number) => Array.from({ length: 5 }, (_, k) => String.fromCharCode(97 + Math.floor(i / 26 ** k) % 26)).join("");

describe("split", () => {
  it("keys the merchant, not the store, city, reference or processor", () => {
    const keys = ["STARBUCKS STORE #1234 SEATTLE WA", "SQ *STARBUCKS 0821", "Starbucks #88 Portland", "POS PURCHASE STARBUCKS 99", "STARBUCKS"].map(merchantKey);
    expect(new Set(keys).size).toBe(1);
    expect(merchantKey("支付宝-滴滴出行 订单123")).toBe(merchantKey("微信支付-滴滴出行"));
    expect(merchantKey("12345 000")).toBe("(none)");
  });
  it("is deterministic and keeps one merchant in one split", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `SHOP${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + ((i * 7) % 26))} STORE #${i} CITY`);
    const first = lines.map((line) => splitOf(line));
    expect(lines.map((line) => splitOf(line))).toEqual(first);
    const bySplit = new Map<string, string>();
    for (const line of lines) { const key = merchantKey(line); const split = splitOf(line); expect(bySplit.get(key) ?? split).toBe(split); bySplit.set(key, split); }
  });
  it("allocates roughly 60/20/20 over many merchants", () => {
    const counts = { dev: 0, validation: 0, "held-out": 0 };
    for (let i = 0; i < 3000; i++) counts[splitOf(`${word(i)} shop ${i}`)]++;
    expect(counts.dev / 3000).toBeGreaterThan(0.55);
    expect(counts.dev / 3000).toBeLessThan(0.65);
    expect(counts["held-out"] / 3000).toBeGreaterThan(0.15);
    expect(counts["held-out"] / 3000).toBeLessThan(0.25);
  });
  it("changes with the salt", () => {
    const moved = Array.from({ length: 100 }, (_, i) => `${word(i + 7000)} shop`).filter((line) => splitOf(line) !== splitOf(line, "other-salt"));
    expect(moved.length).toBeGreaterThan(20);
    expect(bucketOf("a")).toBe(bucketOf("a"));
  });
});
