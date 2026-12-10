// VL2-c adversarial probe for aec92d62 (PWA-099). Copy to packages/finance-core/test/ in an export and run with
// the clients/universal vitest config. Ruby (Finance::ReceiptMatcher#same_receipt_day?) parses with Date.iso8601,
// which rejects an impossible calendar date; this side uses Date.parse, which V8 rolls over (2026-02-30 -> 03-02).
import { describe, expect, it } from "vitest";
import { findDuplicateReceipt } from "../src/receipt/match";

const base = { sha256: null, amountMinor: 4360, time: null, merchant: "CORNER BISTRO", receiptNumber: "A-10442", direction: "purchase" };
const pair = (a: string | null, b: string | null) =>
  findDuplicateReceipt({ ...base, id: "new", date: a } as never, [{ ...base, id: "old", date: b } as never])?.kind ?? null;

describe("PWA-099 date window edges", () => {
  it("month and year boundaries count as one day apart", () => {
    expect(pair("2026-11-30", "2026-12-01")).toBe("same_receipt");
    expect(pair("2026-12-31", "2027-01-01")).toBe("same_receipt");
    expect(pair("2026-11-29", "2026-12-01")).toBe("possible");
    expect(pair(null, "2026-12-01")).toBe("possible");
  });

  it("an impossible calendar date is never a proof of the same day (Ruby parity)", () => {
    // Ruby: Date.iso8601("2026-02-30") raises Date::Error -> same_receipt_day? false -> "possible".
    expect(pair("2026-02-30", "2026-03-02")).toBe("possible");
  });
});
