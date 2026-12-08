// OCR Stage H1: the constraint solvers choose among candidate readings only what the arithmetic proves.
import { solveChain, solveReceipt, type Candidate, type ChainRow } from "../../src/docintel";

const lit = (minor: number): Candidate => ({ minor, cost: 0, edits: [] });
const alt = (minor: number, edit = "O->0", cost = 1): Candidate => ({ minor, cost, edits: [edit] });
const row = (amounts: Candidate[], balances: Candidate[] | null): ChainRow => ({ amounts, balances });

describe("statement balance chain", () => {
  it("proves every row of a clean statement", () => {
    const result = solveChain([row([lit(-500)], [lit(9500)]), row([lit(2000)], [lit(11500)]), row([lit(-250)], [lit(11250)])], [lit(10000)], [lit(11250)]);
    expect(result.rows.map((item) => item.amountStatus)).toEqual(["proven", "proven", "proven"]);
    expect(result).toMatchObject({ tested: 4, held: 4, differenceMinor: 0, openingStatus: "proven", closingStatus: "proven", ambiguous: false });
  });

  it("chooses the alternative reading the balances prove, and marks it repaired", () => {
    // The amount was recognized as "5O.00": literally unreadable as 50.00, one edit away.
    const result = solveChain([row([lit(-500)], [lit(9500)]), row([alt(-5000)], [lit(4500)]), row([lit(-100)], [lit(4400)])], [lit(10000)], null);
    expect(result.rows[1]).toMatchObject({ amountStatus: "repaired", link: "held" });
    expect(result.rows[1].amount).toMatchObject({ minor: -5000, edits: ["O->0"] });
    expect(result.held).toBe(3);
  });

  it("prefers the literal reading when it satisfies the balances", () => {
    const result = solveChain([row([lit(-1250), alt(-125000, "decimal_restored", 2)], [lit(8750)])], [lit(10000)], null);
    expect(result.rows[0].amount!.minor).toBe(-1250);
    expect(result.rows[0].amountStatus).toBe("proven");
  });

  it("decides the direction of an unsigned amount from the balance", () => {
    const both = (value: number) => [lit(-value), lit(value)];
    const result = solveChain([row(both(500), [lit(9500)]), row(both(2000), [lit(11500)])], [lit(10000)], null);
    expect(result.rows.map((item) => item.amount!.minor)).toEqual([-500, 2000]);
    expect(result.rows.every((item) => item.amountStatus === "proven")).toBe(true);
  });

  it("never invents a value: a misread amount no reading explains is a conflict with the implied amount offered", () => {
    const result = solveChain([row([lit(-500)], [lit(9500)]), row([lit(-300)], [lit(9100)]), row([lit(-100)], [lit(9000)])], [lit(10000)], null);
    expect(result.rows[1]).toMatchObject({ amountStatus: "conflict", link: "broken", impliedAmount: -400 });
    expect(result.rows[1].amount!.minor).toBe(-300);
    expect(result.rows[0].amountStatus).toBe("proven");
    expect(result.rows[2].amountStatus).toBe("proven");
  });

  it("does not trust a repaired balance that only one link supports", () => {
    const result = solveChain([row([lit(-500)], [alt(9500)])], [lit(10000)], null);
    expect(result.rows[0].balanceStatus).toBe("ambiguous");
  });

  it("tests rows without a printed balance together, through the next printed balance", () => {
    const result = solveChain([row([lit(-500)], null), row([lit(-200)], null), row([lit(-300)], [lit(9000)])], [lit(10000)], null);
    expect(result.rows.map((item) => item.amountStatus)).toEqual(["proven", "proven", "proven"]);
    expect(result).toMatchObject({ tested: 1, held: 1 });
  });

  it("proves a statement without balances by opening + net = closing, and repairs one misread row", () => {
    const clean = solveChain([row([lit(-500)], null), row([lit(2000)], null)], [lit(10000)], [lit(11500)]);
    expect(clean.rows.every((item) => item.amountStatus === "proven")).toBe(true);
    const repaired = solveChain([row([lit(-500)], null), row([lit(200000), alt(2000, "decimal_restored", 2)], null)], [lit(10000)], [lit(11500)]);
    expect(repaired.rows[1].amount!.minor).toBe(2000);
    expect(repaired.rows[1].amountStatus).toBe("repaired");
  });

  it("leaves unsigned rows that only their sum tests as ambiguous", () => {
    const both = (value: number) => [lit(-value), lit(value)];
    const result = solveChain([row(both(500), null), row(both(500), null)], [lit(10000)], [lit(10000)]);
    expect(result.rows.map((item) => item.amountStatus)).toEqual(["ambiguous", "ambiguous"]);
  });

  it("reports a mismatch it cannot explain", () => {
    const result = solveChain([row([lit(-500)], null), row([lit(2000)], null)], [lit(10000)], [lit(12000)]);
    expect(result).toMatchObject({ tested: 1, held: 0, differenceMinor: -500, closingStatus: "read" });
    expect(result.rows.every((item) => item.amountStatus === "read")).toBe(true);
  });

  it("restarts after a row that could not be read at all", () => {
    const result = solveChain([row([lit(-500)], [lit(9500)]), row([], null), row([lit(-100)], [lit(9000)]), row([lit(-50)], [lit(8950)])], [lit(10000)], null);
    expect(result.rows.map((item) => item.link)).toEqual(["held", "untested", "untested", "held"]);
    expect(result.rows[2].amountStatus).toBe("read");
  });
});

describe("receipt arithmetic", () => {
  const base = { tip: [], discount: [], tender: [], items: [], taxIncluded: false };

  it("proves subtotal + tax = total", () => {
    const result = solveReceipt({ ...base, subtotal: [lit(4500)], tax: [lit(360)], total: [lit(4860)] });
    expect(result.status).toMatchObject({ total: "proven", subtotal: "proven", tax: "proven" });
    expect(result.held).toEqual(["subtotal+tax=total"]);
  });

  it("repairs the one misread amount the sum pins down", () => {
    const result = solveReceipt({ ...base, subtotal: [lit(4500)], tax: [lit(360)], total: [lit(486000), alt(4860, "decimal_restored", 2)] });
    expect(result.values.total!.minor).toBe(4860);
    expect(result.status.total).toBe("repaired");
  });

  it("reports totals that do not add up, without changing them", () => {
    const result = solveReceipt({ ...base, subtotal: [lit(4500)], tax: [lit(360)], total: [lit(4960)] });
    expect(result.values.total!.minor).toBe(4960);
    expect(result.status.total).toBe("conflict");
    expect(result).toMatchObject({ failed: ["subtotal+tax=total"], differenceMinor: 100 });
  });

  it("leaves tax out only when the receipt says prices include it", () => {
    expect(solveReceipt({ ...base, subtotal: [lit(1080)], tax: [lit(80)], total: [lit(1080)] }).status.total).toBe("conflict");
    const included = solveReceipt({ ...base, subtotal: [lit(1080)], tax: [lit(80)], total: [lit(1080)], taxIncluded: true });
    expect(included.status.total).toBe("proven");
  });

  it("picks the total after the tip among two printed totals", () => {
    const result = solveReceipt({ ...base, subtotal: [lit(4000)], tax: [lit(320)], tip: [lit(800)], total: [lit(5120), { minor: 4320, cost: 0.5, edits: [] }] });
    expect(result.values.total!.minor).toBe(5120);
    expect(result.status.total).toBe("proven");
    expect(result.ambiguous).toBe(false);
  });

  it("accepts a tender line or the items as proof of a total printed without a subtotal", () => {
    expect(solveReceipt({ ...base, subtotal: [], tax: [], total: [lit(2599)], tender: [lit(2599)] }).status.total).toBe("proven");
    expect(solveReceipt({ ...base, subtotal: [], tax: [], total: [lit(2599)], items: [[lit(1000)], [lit(1599)]] }).status.total).toBe("proven");
    expect(solveReceipt({ ...base, subtotal: [], tax: [], total: [lit(2599)] }).status.total).toBe("read");
  });

  it("says so when two readings both add up", () => {
    // Either the subtotal or the total lost a digit: 45.00 + 3.60 = 48.60 and 40.00 + 3.60 = 43.60 both hold.
    const result = solveReceipt({ ...base, subtotal: [lit(4500), alt(4000, "S->5")], tax: [lit(360)], total: [alt(4860, "B->8"), alt(4360, "B->8")] });
    expect(result.ambiguous).toBe(true);
    expect(result.status.total).toBe("ambiguous");
  });
});
