// OCR Stage H5: fusion on SYNTHETIC recognition output (not real engines; see tools/ocr-bench/results/h5-engines for those).
// The "primary engine" is a corrupted variant of a synthetic page; the "second engine" is either the uncorrupted page
// (a second engine that happens to read everything right) or a different corruption of it (a second engine with errors of
// its own). The question is not whether fusion picks the better engine, but whether the arithmetic picks right readings
// from the candidates and whether anything wrong becomes verified.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { analyzeFinancialDocument } from "../../../src/docintel";
import { secondReadingRequest } from "../../../src/docintel/fusion";
import { assessFinancialDocument, STRICT_POLICY } from "../../../src/docintel/safety";
import { buildKnown } from "../safety/known";
import type { H1Case } from "../corpus/types";

const READING = new Set(["char_confusion", "decimal_separator", "thousands_separator", "low_confidence", "negative_format", "date_separator"]);

function score(item: H1Case, others: H1Case[]) {
  const options = { today: item.today, deviceCurrency: item.deviceCurrency, ...(item.truth.currency ? { currency: item.truth.currency } : {}), ...(others.length > 0 ? { otherEngines: others.map((other) => other.ocr) } : {}) };
  const document = analyzeFinancialDocument(item.ocr, options);
  const assessment = assessFinancialDocument(document, { policy: STRICT_POLICY, today: item.today, party: "payer" });
  const truth = new Map<string, number>();
  for (const row of item.truth.statement?.transactions ?? []) truth.set(`${row.date}|${row.amountMinor}`, (truth.get(`${row.date}|${row.amountMinor}`) ?? 0) + 1);
  let [right, verified, verifiedWrong, suggested, suggestedWrong, fromAlternate, fromAlternateWrong] = [0, 0, 0, 0, 0, 0, 0];
  (document.statement?.transactions ?? []).forEach((record, index) => {
    const key = `${record.date.value}|${record.amount.value}`;
    const ok = (truth.get(key) ?? 0) > 0;
    if (ok) { truth.set(key, truth.get(key)! - 1); right += 1; }
    const decision = assessment.transactions[index]?.decision;
    if (decision === "verified_candidate") { verified += 1; if (!ok) verifiedWrong += 1; }
    if (decision === "suggested_correction") { suggested += 1; if (!ok) suggestedWrong += 1; }
    if ([...record.amount.edits, ...record.date.edits].some((edit) => edit.startsWith("engine_alternate:"))) { fromAlternate += 1; if (!ok) fromAlternateWrong += 1; }
  });
  return { right, verified, verifiedWrong, suggested, suggestedWrong, fromAlternate, fromAlternateWrong, truth: item.truth.statement?.transactions.length ?? 0, fusion: document.fusion ?? null, request: secondReadingRequest(document, assessment) };
}

test("fusion on synthetic recognition output: candidates from a second reading, chosen by arithmetic", () => {
  const all = [...buildKnown("dev"), ...buildKnown("heldout"), ...buildKnown("blind")].filter((item) => item.truth.statement && item.truth.currency);
  const cleanOf = new Map(all.filter((item) => item.corruptions.length === 0).map((item) => [item.id, item]));
  const base = (item: H1Case) => item.id.split("/").slice(0, 3).join("/");
  const siblings = new Map<string, H1Case[]>();
  for (const item of all) if (item.corruptions.length > 0) siblings.set(base(item), [...(siblings.get(base(item)) ?? []), item]);
  const sum = () => ({ documents: 0, truth: 0, right: 0, verified: 0, verifiedWrong: 0, suggested: 0, suggestedWrong: 0, fromAlternate: 0, fromAlternateWrong: 0, compared: 0, disagreed: 0, unmatched: 0, secondReadingRequested: 0 });
  const totals = { alone: sum(), withPerfectSecond: sum(), withImperfectSecond: sum(), selective: sum() };
  const add = (into: ReturnType<typeof sum>, result: ReturnType<typeof score>) => {
    into.documents += 1; into.truth += result.truth; into.right += result.right; into.verified += result.verified; into.verifiedWrong += result.verifiedWrong;
    into.suggested += result.suggested; into.suggestedWrong += result.suggestedWrong; into.fromAlternate += result.fromAlternate; into.fromAlternateWrong += result.fromAlternateWrong;
    into.compared += result.fusion?.compared ?? 0; into.disagreed += result.fusion?.disagreed ?? 0; into.unmatched += result.fusion?.unmatched ?? 0; if (result.request.needed) into.secondReadingRequested += 1;
  };
  for (const item of all) {
    if (item.corruptions.length === 0 || !item.corruptions.every((name) => READING.has(name))) continue;
    const clean = cleanOf.get(base(item));
    const other = (siblings.get(base(item)) ?? []).find((candidate) => candidate !== item && candidate.corruptions.every((name) => READING.has(name)) && candidate.corruptions.join() !== item.corruptions.join());
    if (!clean || !other) continue;
    const alone = score(item, []);
    add(totals.alone, alone);
    add(totals.withPerfectSecond, score(item, [clean]));
    const imperfect = score(item, [other]);
    add(totals.withImperfectSecond, imperfect);
    // Selective: the second engine runs only where the first reading asked for it.
    add(totals.selective, alone.request.needed ? imperfect : alone);
  }
  console.log("H5 fusion (synthetic recognition output):", JSON.stringify(totals));
  const directory = resolve(__dirname, "../../../../../tools/ocr-bench/results");
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, "h5-fusion-synthetic.json"), `${JSON.stringify({ note: "Synthetic recognition output, not real engines. Primary = a corrupted variant; second = the uncorrupted page (perfect) or another corruption (imperfect). Known data (dev, held-out, blind-1), strict policy with account currency.", totals }, null, 2)}\n`);
  expect(totals.alone.documents).toBeGreaterThan(50);
  // A second reading never makes a wrong value verified, and a value taken from it is never verified silently.
  for (const mode of Object.values(totals)) expect(mode.verifiedWrong).toBe(0);
  expect(totals.withPerfectSecond.right).toBeGreaterThanOrEqual(totals.alone.right);
});

test("a value taken from another engine is a suggestion, never a silent acceptance; a date the engines read differently is not verified", () => {
  const item = buildKnown("dev").find((candidate) => candidate.corruptions.length === 0 && candidate.family === "stmt-signed-balance" && (candidate.truth.statement?.transactions.length ?? 0) >= 5)!;
  const damage = (ocr: typeof item.ocr, pick: (text: string) => boolean, change: (text: string) => string) => {
    let done = false;
    return { ...ocr, pages: ocr.pages.map((page) => ({ ...page, lines: page.lines.map((line) => { if (done || !pick(line.text)) return line; done = true; return { ...line, text: change(line.text), words: line.words.map((word) => ({ ...word, text: change(word.text) })) }; }) })) };
  };
  const options = { today: item.today, deviceCurrency: item.deviceCurrency, currency: item.truth.currency! };
  // The primary engine misreads the first date of the table as another valid day; the second engine reads it right.
  const firstDate = item.truth.statement!.transactions[2].date;
  const printed = item.ocr.pages.flatMap((page) => page.lines).find((line) => /\d/.test(line.text) && line.text.includes(firstDate.slice(8, 10)) && /^[\d./\- ]+$/.test(line.text.trim()));
  if (!printed) return;
  const wrongDay = String(((Number(firstDate.slice(8, 10)) % 27) + 1)).padStart(2, "0");
  const primary = damage(item.ocr, (text) => text === printed.text, (text) => text.replace(firstDate.slice(8, 10), wrongDay));
  const document = analyzeFinancialDocument(primary, { ...options, otherEngines: [item.ocr] });
  const assessment = assessFinancialDocument(document, { policy: STRICT_POLICY, today: item.today, party: "payer" });
  expect(document.fusion?.disagreed).toBeGreaterThan(0);
  const touched = assessment.transactions.filter((unit) => unit.reasons.join("+").includes("engines_disagree_on_date"));
  expect(touched.length).toBeGreaterThan(0);
  for (const unit of touched) expect(unit.decision).not.toBe("verified_candidate");
});
