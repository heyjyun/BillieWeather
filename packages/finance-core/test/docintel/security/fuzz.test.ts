// OCR Stage H10: malformed-input and fuzz tests for the document engine (H1) and the safety layer (H2).
// Contract under test, for every hostile input: never throws, finishes within a time bound, and never
// reports ledgerWriteAuthorized: true. Seeded PRNG, synthetic data only.
import { describe, expect, test } from "vitest";
import { appendFileSync } from "node:fs";
import { line, mulberry32, page, result, runAll, time, TODAY } from "./harness";
import { analyzeFinancialDocument } from "../../../src/docintel";

const BOUND_MS = 5000;
const OUT = process.env.H10_OUT;
const record = (kind: string, data: unknown) => { if (OUT) appendFileSync(OUT, JSON.stringify({ kind, ...(data as object) }) + "\n"); };

function holds(label: string, input: ReturnType<typeof result>, hint: Parameters<typeof runAll>[2] = null, bound = BOUND_MS) {
  const report = runAll(label, input, hint);
  record("case", report);
  expect(report.threw, `${label} threw`).toBeNull();
  expect(report.ms, `${label} took ${report.ms.toFixed(0)} ms`).toBeLessThan(bound);
  for (const flag of report.authorized) expect(flag, `${label} authorised a ledger write`).toBe(false);
  expect(report.shadowStatus, `${label} shadow failed`).toBe("ok");
}

const HINTS = [null, "bank_statement", "receipt", "card_statement", "invoice"] as const;
const rand = mulberry32(0x48313);
const pick = <T,>(items: readonly T[]) => items[Math.floor(rand() * items.length)];

describe("malformed structure", () => {
  const cases: Array<[string, ReturnType<typeof result>]> = [
    ["no pages", result([])],
    ["one empty page", result([page([])])],
    ["empty text lines", result([page([line(""), line("   "), line("\t\n")])])],
    ["errors only", result([], { errors: [{ page: 1, code: "recognition_failed", message: "x" }] })],
    ["page numbers 0, -1, NaN, duplicate", result([page([line("x")], 0), page([line("x")], -1), page([line("x")], NaN), page([line("x")], 1), page([line("x")], 1)])],
    ["page size 0", result([page([line("TOTAL 1.00")], 1, { width: 0, height: 0 })])],
    ["page size negative / NaN / Infinity", result([page([line("TOTAL 1.00")], 1, { width: -5, height: NaN }), page([line("TOTAL 1.00")], 2, { width: Infinity, height: Infinity })])],
    ["odd rotation and skew values", result([page([line("TOTAL 1.00")], 1, { rotation: 45 as 0, skew: NaN }), page([line("TOTAL 1.00")], 2, { skew: 1e9 })])],
    ["confidence out of range", result([page([line("TOTAL 1.00", 1, 1, 1, 1, 5), line("DATE 2026-01-01", 1, 30, 1, 1, -3), line("x", 1, 60, 1, 1, NaN)])])],
    ["polygon degenerate", result([page([{ ...line("TOTAL 9.99"), polygon: [{ x: NaN, y: 0 }, { x: Infinity, y: 0 }, { x: 0, y: -Infinity }] }])])],
    ["scriptVariants garbage", result([page([line("1.00")])], { scriptVariants: { "zh-Hans": [], "zh-Hant": [null as never] } })],
  ];
  test.each(cases)("%s", (label, input) => { for (const hint of HINTS) holds(`${label} / ${hint}`, input, hint); });
});

// H10-F1 (reproduced at 03:47-03:52 against the working tree of that time, gone by 03:58): input that violates the
// OcrResult type made analyzeFinancialDocument throw a TypeError ("Cannot read properties of undefined (reading 'filter')",
// "... of null (reading 'text')", "line.text.trim is not a function"). A concurrent uncommitted change in the shared
// checkout (see git status: docintel/analyze.ts, receipt.ts, receiptStructure.ts) removed it. These are now ordinary
// regression tests: a result crosses a process boundary as JSON, so the engine must survive a wrong shape.
describe("H10-F1 regression: results that violate the OcrResult type", () => {
  test("a line without a words array", () => holds("missing words array", result([page([{ text: "TOTAL 1.00", x: 1, y: 1, width: 1, height: 1, confidence: 1 } as never])])));
  test("null and undefined entries in lines", () => holds("null entries", result([page([null as never, undefined as never, line("TOTAL 1.00")])])));
  test("a line whose text is not a string", () => holds("text not a string", result([page([{ ...line("x"), text: 12345 as never }, { ...line("x"), text: { a: 1 } as never }])])));
});


describe("hostile coordinates", () => {
  const values: Array<[string, number]> = [["zero", 0], ["negative", -50], ["NaN", NaN], ["Infinity", Infinity], ["-Infinity", -Infinity], ["huge", 1e308], ["tiny", 5e-324], ["max safe", Number.MAX_SAFE_INTEGER]];
  test.each(values)("every box value %s", (label, value) => {
    const rows = Array.from({ length: 12 }, (_, index) => line(index % 2 ? `2026-01-${String(index + 1).padStart(2, "0")} Coffee Shop -4.50 100.00` : `TOTAL ${index}.00`, value, value, value, value));
    for (const hint of HINTS) holds(`coordinates ${label} / ${hint}`, result([page(rows)]), hint);
  });
  test("random coordinates, seeded", () => {
    const specials = [0, -1, NaN, Infinity, 1e300, 1e-300, 7, 123.456, 600, 800];
    for (let round = 0; round < 40; round += 1) {
      const rows = Array.from({ length: 5 + Math.floor(rand() * 40) }, (_, index) => line(`2026-0${1 + (index % 9)}-1${index % 9} Shop ${index} ${(rand() * 500).toFixed(2)}`, pick(specials), pick(specials), pick(specials), pick(specials), rand() < 0.2 ? null : rand()));
      holds(`random coordinates ${round}`, result([page(rows)]), pick(HINTS));
    }
  });
});

describe("volume", () => {
  const statementRows = (count: number) => Array.from({ length: count }, (_, index) => line(`2026-0${1 + (index % 9)}-1${index % 9}  Merchant ${index}  -${(index % 997) + 0.25}  ${1000 + index}.00`, 10, 10 + index * 14));
  test("1000 statement-like segments through all three entry points", () => {
    holds("1000 lines", result([page(statementRows(1000), 1, { height: 1000 * 14 + 50 })]), "bank_statement", 15000);
  });
  // H10-F2 regression: analyzeFinancialDocument has no input-size cap (assessFinancialDocument has MAX_ASSESSED_ROWS) and its time was
  // super-linear in the number of lines at one moment during this review. Measured on the test Mac, one call, statement-like lines:
  //   03:49 committed engine                    2500 / 5000 / 10000 / 20000 lines: 0.65 / 1.2 / 3.0 / 6.6 s
  //   03:55 uncommitted working tree            625 / 1250 / 2500 / 5000 lines: 0.34 / 0.82 / 4.4 / 29.7 s (x5 to x7 per doubling)
  //   04:05 working tree after later edits      1250 / 2500 lines: 0.36 / 0.63 s (x1.8)
  // The ratio test is machine independent (linear is 2, quadratic 4). It guards against the regression returning.
  test("H10-F2 regression: doubling the number of lines at most triples one analyzeFinancialDocument call", () => {
    const at = (count: number) => time(() => analyzeFinancialDocument(result([page(statementRows(count), 1, { height: count * 14 + 50 })]), { today: TODAY, docTypeHint: "bank_statement" })).ms;
    const [small, large] = [at(1250), at(2500)];
    record("growth", { name: "statement lines 1250 -> 2500", points: [{ n: 1250, ms: small }, { n: 2500, ms: large }], lastDoublingRatio: large / Math.max(small, 1) });
    expect(large / Math.max(small, 1)).toBeLessThan(3);
  });
  test("500 pages of one line", () => {
    holds("500 pages", result(Array.from({ length: 500 }, (_, index) => page([line(`TOTAL ${index}.00`)], index + 1))));
  });
  test("one line with 20000 words", () => {
    const text = Array.from({ length: 20000 }, (_, index) => `w${index}`).join(" ");
    holds("20000 words", result([page([line(text)])]));
  });
});

describe("hostile strings", () => {
  const long = (unit: string, length: number) => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
  const strings: Array<[string, string]> = [
    ["1 MB of letters", long("abc ", 1_000_000)],
    ["control characters", Array.from({ length: 512 }, (_, code) => String.fromCharCode(code % 32)).join("") + "TOTAL 12.00"],
    ["NUL bytes inside an amount", "TOTAL 1\u00002.00\u0000"],
    ["RTL override and isolates", "‮total‬ 12.00 ⁧⁦ 2026-01-01 ⁩"],
    ["combining marks storm", "TOTAL 1" + "́".repeat(50_000) + "2.00"],
    ["zero-width characters in amounts", "TOTAL 1​2‍.‌00 ﻿"],
    ["lone surrogates", "TOTAL \uD800 12.00 \uDC00 2026-01-01"],
    ["emoji ZWJ sequences", "👨‍👩‍👧‍👦".repeat(20_000) + " 12.00"],
    ["mixed scripts", "合計 ¥1,200 Итого 12,00 المجموع ١٢٫٠٠ ฿ ५०० 합계 ₩12,000 Σύνολο €12,00 2026年1月1日 01.01.2026 ١٤٤٧/٠١/٠١"],
    ["fullwidth digits and punctuation", "合計　１２，３４５．６７　２０２６／０１／０１"],
    ["Arabic-Indic and Devanagari digits", "TOTAL ١٢٣٤٫٥٦ ۱۲۳ १२३४.५६"],
    ["very long digit run", "9".repeat(100_000)],
    ["very long digit run with decimal", "9".repeat(50_000) + "." + "9".repeat(50_000)],
    ["scientific notation amounts", "TOTAL 1e308 -1e999 0x1F 1_000.00 Infinity NaN"],
    ["SQL and markup in text", "'; DROP TABLE finance_receipts; -- <script>alert(1)</script> {{7*7}} ${7*7} %s %n"],
  ];
  test.each(strings)("%s", (label, text) => {
    for (const hint of HINTS) holds(`${label} / ${hint}`, result([page([line(text), line("TOTAL 12.00", 10, 40), line("2026-01-01  Shop  -5.00  100.00", 10, 70)])]), hint);
  });
  test("prototype-pollution-shaped content", () => {
    const before = Object.keys(Object.prototype).length;
    const hostile = ["__proto__", "constructor", "prototype", "toString", "hasOwnProperty", "__defineGetter__", "constructor.prototype.polluted"];
    const rows = hostile.flatMap((key, index) => [line(`${key}: 12.00`, 10, 10 + index * 30), line(`${key}  2026-01-01  -${index + 1}.00`, 10, 25 + index * 30)]);
    const input = result([page(rows)], { engine: { id: "__proto__", version: "constructor" }, languages: ["__proto__", "constructor"] });
    (input as unknown as Record<string, unknown>)["constructor"] = { prototype: { polluted: true } };
    for (const hint of HINTS) holds(`prototype keys / ${hint}`, input, hint);
    expect(Object.keys(Object.prototype).length).toBe(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const parsed = JSON.parse('{"pages":[],"__proto__":{"polluted":1},"engine":{"id":"x","version":"1"},"languages":[],"errors":[],"unsupported":[]}');
    holds("JSON.parse __proto__", parsed);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  test("seeded random garbage, 300 documents", () => {
    const alphabet = "0123456789.,-+()/:$€£¥ \tTOTALSUBtotal合計日期ÄÖ​‮́";
    for (let round = 0; round < 300; round += 1) {
      const rows = Array.from({ length: 1 + Math.floor(rand() * 30) }, (_, row) => line(Array.from({ length: Math.floor(rand() * 60) }, () => alphabet[Math.floor(rand() * alphabet.length)]).join(""), rand() * 600, row * 14, rand() * 300, 1 + rand() * 30, rand()));
      holds(`garbage ${round}`, result([page(rows)]), pick(HINTS));
    }
  });
});

describe("pathological patterns: time growth as input doubles", () => {
  const sizes = [2000, 4000, 8000, 16000];
  const builders: Record<string, (n: number) => string> = {
    "digit run": (n) => "1".repeat(n),
    "digit run then letter": (n) => "1".repeat(n) + "x",
    "digits with thousands separators": (n) => "1,".repeat(n / 2) + "x",
    "digits with decimal separators": (n) => "1.".repeat(n / 2) + "x",
    "repeated separators": (n) => ".,".repeat(n / 2),
    "repeated spaces then amount": (n) => " ".repeat(n) + "12.00",
    "repeated dashes": (n) => "-".repeat(n) + "5.00",
    "nested parentheses": (n) => "(".repeat(n / 2) + "5.00" + ")".repeat(n / 2),
    "unclosed parentheses": (n) => "(".repeat(n) + "5.00",
    "date-like slashes": (n) => "1/".repeat(n / 2) + "2026",
    "date-like dashes": (n) => "01-".repeat(n / 3) + "x",
    "colons (time-like)": (n) => "12:".repeat(n / 3) + "x",
    "currency symbols": (n) => "$".repeat(n) + "5.00",
    "letters then amount": (n) => "A".repeat(n) + " 5.00",
    "CJK run": (n) => "合計".repeat(n / 2) + "5.00",
    "dots between digit groups": (n) => "1.2.3.".repeat(n / 6) + "x",
  };
  // H10-F3 regression: a segment of the form <text><N spaces><text> cost O(N^2) (8000 spaces 120 ms, 16000 spaces 470 ms, x3.9 per
  // doubling) when measured at 03:50; gone by 03:58 (0.6 ms for 16000 spaces) after a concurrent uncommitted engine change.
  // Minimal reproduction: analyzeFinancialDocument(result([page([line("a" + " ".repeat(16000) + "x")])]), ...).
  // lexical.ts:44 (core) is itself catastrophic on whitespace runs (a bare exec of it did not return within 60 s at 4000 spaces);
  // it is protected only because callers collapse whitespace first (lexical.ts:57, :166). Keep that order.
  test("H10-F3 regression: whitespace run between two tokens does not grow quadratically", () => {
    const at = (n: number) => Math.min(...[0, 1, 2].map(() => time(() => analyzeFinancialDocument(result([page([line("a" + " ".repeat(n) + "x")])]), { today: TODAY })).ms));
    const [small, large] = [at(8000), at(16000)];
    record("growth", { name: "whitespace run between tokens", points: [{ n: 8000, ms: small }, { n: 16000, ms: large }], lastDoublingRatio: large / Math.max(small, 1) });
    if (large > 50) expect(large / Math.max(small, 1)).toBeLessThan(3);
    expect(large).toBeLessThan(BOUND_MS);
  });
  for (const [name, build] of Object.entries(builders)) {
    test(`${name}`, () => {
      const points: Array<{ n: number; ms: number }> = [];
      for (const n of sizes) {
        const text = build(n);
        const input = result([page([line(text), line("TOTAL 5.00", 10, 40), line(`2026-01-01 ${text.slice(0, 40)} -5.00 100.00`, 10, 70)])]);
        const timed = time(() => analyzeFinancialDocument(input, { today: TODAY }));
        expect(timed.value).toBeDefined();
        points.push({ n, ms: timed.ms });
      }
      const ratio = points[3].ms / Math.max(points[2].ms, 1);
      record("growth", { name, points, lastDoublingRatio: ratio });
      // Linear growth doubles the time when the input doubles (ratio about 2); quadratic gives about 4, cubic about 8.
      // The ratio is only meaningful once the time is large enough to measure.
      if (points[3].ms > 50) expect(ratio, `${name}: time x${ratio.toFixed(1)} when length doubled (${JSON.stringify(points.map((p) => [p.n, Math.round(p.ms)]))})`).toBeLessThan(3.2);
      expect(points[3].ms).toBeLessThan(BOUND_MS);
    });
  }
});
