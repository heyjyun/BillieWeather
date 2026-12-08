// OCR Stage H1: candidate readings of OCR-ambiguous amounts and dates. The literal reading always comes first
// (cost 0); every other reading names what was changed, and nothing here chooses between them.
import { amountReadings, dateReadings, tokenKind, type AmountContext } from "../../src/docintel";

const usd: AmountContext = { decimal: ".", exponent: 2 };
const eur: AmountContext = { decimal: ",", exponent: 2 };
const minors = (text: string, context = usd) => amountReadings(text, context).map((reading) => reading.minor);
const best = (text: string, context = usd) => amountReadings(text, context)[0];

describe("amount readings", () => {
  it("reads clean amounts literally, at no cost", () => {
    for (const [text, minor] of [["1,234.56", 123456], ["-12.30", -1230], ["12.30-", -1230], ["(12.30)", -1230], ["$48.60", 4860], ["12.30 CR", 1230], ["USD 5.00", 500]] as const) {
      expect(best(text)).toMatchObject({ minor, cost: 0, edits: [] });
    }
    expect(best("1.234,56", eur)).toMatchObject({ minor: 123456, cost: 0 });
    expect(best("1 234,56", eur)).toMatchObject({ minor: 123456, cost: 0 });
  });

  it("offers digit readings for look-alike letters, and says which", () => {
    expect(best("1O.5O")).toMatchObject({ minor: 1050, cost: 2, edits: ["O->0", "O->0"] });
    expect(best("l2.50")).toMatchObject({ minor: 1250, edits: ["l->1"] });
    expect(best("4B.60")).toMatchObject({ minor: 4860, edits: ["B->8"] });
    expect(best("12.S0")).toMatchObject({ minor: 1250, edits: ["S->5"] });
  });

  it("never reads a word as a number", () => {
    for (const text of ["Solo", "ID", "Bio Oil", "SOS", "Total"]) expect(amountReadings(text, usd)).toEqual([]);
  });

  it("keeps both readings when a leading letter may be a currency sign or a digit", () => {
    expect(minors("S12.50").sort((a, b) => a - b)).toEqual([1250, 51250]);
    expect(amountReadings("S12.50", usd).find((reading) => reading.minor === 1250)).toMatchObject({ currencyHint: "$", edits: ["S->$"] });
  });

  it("offers the restored decimal mark next to the literal whole number", () => {
    expect(minors("1250")).toEqual([125000, 1250]);
    expect(amountReadings("1250", usd)[1]).toMatchObject({ minor: 1250, cost: 2, edits: ["decimal_restored"] });
    expect(minors("12 50")).toContain(1250);
  });

  it("repairs separators the engine swapped or doubled", () => {
    expect(best("12,50")).toMatchObject({ minor: 1250, edits: ["decimal_mark_swapped"] });
    expect(best("1.234.56")).toMatchObject({ minor: 123456, edits: ["separators_normalized"] });
    expect(best("1,234 .56")).toMatchObject({ minor: 123456, edits: ["space_removed"] });
    expect(best("1.234,56")).toMatchObject({ minor: 123456, edits: ["separators_normalized"] });
  });

  it("reads a tilde or long dash in front of a number as a possible minus", () => {
    expect(best("~12.30")).toMatchObject({ minor: -1230, cost: 1, edits: ["dash->minus"] });
    expect(best("—12.30")).toMatchObject({ minor: -1230 });
  });

  it("treats every separator as grouping in a currency without a minor unit", () => {
    expect(best("1,200", { decimal: ".", exponent: 0 })).toMatchObject({ minor: 1200, cost: 0 });
    expect(best("¥132,560", { decimal: null, exponent: 0 })).toMatchObject({ minor: 132560, currencyHint: "¥" });
    expect(best("1.200", { decimal: ".", exponent: 0 })).toMatchObject({ minor: 1200 });
  });

  it("tries both decimal marks while the document has not shown which it uses", () => {
    expect(minors("12,50", { decimal: null, exponent: 2 })).toEqual([1250]);
    expect(minors("1.234", { decimal: null, exponent: 2 })).toEqual([123400]);
  });
});

describe("date readings", () => {
  const isos = (text: string, order: "dmy" | "mdy" | null = null) => dateReadings(text, order).map((reading) => reading.iso);

  it("reads unambiguous dates literally", () => {
    expect(dateReadings("2026-03-04", null)[0]).toMatchObject({ iso: "2026-03-04", cost: 0 });
    expect(isos("28.10.2026")).toEqual(["2026-10-28"]);
    expect(isos("4 Mar 2026")).toEqual(["2026-03-04"]);
    expect(isos("2026年3月4日")).toEqual(["2026-03-04"]);
  });

  it("keeps both orders of a numeric date that proves neither, flagged", () => {
    const readings = dateReadings("03/04/2026", null);
    expect(readings.map((reading) => reading.iso).sort()).toEqual(["2026-03-04", "2026-04-03"]);
    expect(readings.every((reading) => reading.orderAmbiguous)).toBe(true);
    expect(isos("03/04/2026", "dmy")).toEqual(["2026-04-03"]);
  });

  it("offers repairs for misread separators and digits", () => {
    expect(dateReadings("03l04l2026", "mdy")[0]).toMatchObject({ iso: "2026-03-04", edits: ["l->/"] });
    expect(dateReadings("2O26-03-04", null)[0]).toMatchObject({ iso: "2026-03-04", edits: ["O->0"] });
    expect(dateReadings("28,10,2026", null)[0]).toMatchObject({ iso: "2026-10-28", edits: ["separator_normalized"] });
    expect(dateReadings("28110112026", null)).toEqual([]);
    expect(dateReadings("2811012026", null)[0]).toMatchObject({ iso: "2026-10-28", edits: ["1->/"] });
    expect(dateReadings("28102026", null)[0]).toMatchObject({ iso: "2026-10-28", edits: ["separator_restored"] });
  });

  it("reports a day and month without a year as partial, never with an invented year", () => {
    expect(dateReadings("02.10.", null)[0]).toMatchObject({ iso: null, partial: { kind: "pair", a: 2, b: 10 } });
    expect(dateReadings("8月4日", null)[0]).toMatchObject({ iso: null, partial: { kind: "exact", month: 8, day: 4 } });
  });
});

describe("token kinds", () => {
  it("tells dates, amounts and text apart, and admits when a value could be either", () => {
    expect(tokenKind("2026-03-04", usd).kind).toBe("date");
    expect(tokenKind("1,234.56", usd).kind).toBe("amount");
    expect(tokenKind("Grocery Store", usd).kind).toBe("text");
    expect(tokenKind("12.10", eur)).toMatchObject({ alsoDate: true, alsoAmount: true });
    expect(tokenKind("123456789012", usd).kind).toBe("text");
  });
});
