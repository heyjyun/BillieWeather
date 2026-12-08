// OCR Stage H5: fusion measured on REAL engine output for SYNTHETIC document images.
//
// The recognition results under tools/ocr-bench/results/h5-engines were produced by real engines (Apple Vision, PP-OCR
// through ONNX Runtime, tesseract.js) from rendered synthetic documents and seeded degradations of them. No real
// document is involved, and the app runtime is not: this drives the engine-neutral analysis directly.
//
// The run is opt-in (H5_REAL=1) because it reads about 6 MB of results and analyses every image several times.
// These fixtures were used while H1-H4 were developed, so nothing here is an unseen-document measurement.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { analyzeFinancialDocument } from "../../../src/docintel";
import { secondReadingRequest } from "../../../src/docintel/fusion";
import { assessFinancialDocument, STRICT_POLICY } from "../../../src/docintel/safety";
import type { OcrResult } from "../../../src/universal/ocr";

const ROOT = resolve(__dirname, "../../../../../tools/ocr-bench");
const DIR = resolve(ROOT, "results/h5-engines");
const TODAY = "2026-12-08";

interface Truth { id: string; lang: string; kind: string; fields: { currency?: string; date?: string; total?: string }; rows: Array<{ date: string; amount: string }> }
interface Stored { results: Record<string, { ms: number; result: Omit<OcrResult, "engine" | "languages"> }> }

const cache = new Map<string, Stored>();
function engineData(engine: string): Stored {
  if (!cache.has(engine)) cache.set(engine, JSON.parse(gunzipSync(readFileSync(resolve(DIR, `${engine}.json.gz`))).toString("utf8")) as Stored);
  return cache.get(engine)!;
}
function reading(engine: string, id: string): { ocr: OcrResult; ms: number } | null {
  const entry = engineData(engine).results[id];
  if (!entry?.result || !Array.isArray(entry.result.pages)) return null;
  // Every image is one document. The Vision runner is one long-lived process and numbers pages across images, so
  // pages are renumbered from 1 here; nothing else in an engine's output is touched.
  const pages = [...entry.result.pages].sort((a, b) => a.page - b.page).map((page, at) => ({ ...page, page: at + 1 }));
  return { ocr: { engine: { id: engine, version: "bench" }, languages: [], ...entry.result, pages } as OcrResult, ms: entry.ms };
}
const minor = (value: string, exponent: number) => Math.round(Number(value) * 10 ** exponent);

interface Score { units: number; right: number; verified: number; verifiedWrong: number; suggested: number; suggestedWrong: number; fromAlternate: number; fromAlternateWrong: number; compared: number; disagreed: number; unmatched: number; needed: boolean; wrongIds: string[] }

function score(id: string, truth: Truth, primary: OcrResult, others: OcrResult[]): Score {
  const exponent = truth.fields.currency === "JPY" || truth.fields.currency === "KRW" ? 0 : 2;
  const options = { today: TODAY, deviceCurrency: truth.fields.currency ?? "USD", ...(truth.fields.currency ? { currency: truth.fields.currency } : {}), ...(others.length > 0 ? { otherEngines: others } : {}) };
  const document = analyzeFinancialDocument(primary, options);
  const assessment = assessFinancialDocument(document, { policy: STRICT_POLICY, today: TODAY, party: "payer" });
  const out: Score = { units: 0, right: 0, verified: 0, verifiedWrong: 0, suggested: 0, suggestedWrong: 0, fromAlternate: 0, fromAlternateWrong: 0, compared: document.fusion?.compared ?? 0, disagreed: document.fusion?.disagreed ?? 0, unmatched: document.fusion?.unmatched ?? 0, needed: secondReadingRequest(document, assessment).needed, wrongIds: [] };
  const tally = (ok: boolean, decision: string | undefined, edits: readonly string[]) => {
    if (ok) out.right += 1;
    if (decision === "verified_candidate") { out.verified += 1; if (!ok) { out.verifiedWrong += 1; out.wrongIds.push(id); } }
    if (decision === "suggested_correction") { out.suggested += 1; if (!ok) out.suggestedWrong += 1; }
    if (edits.some((edit) => edit.startsWith("engine_alternate:"))) { out.fromAlternate += 1; if (!ok) out.fromAlternateWrong += 1; }
  };
  if (truth.rows.length > 0) {
    // A statement: one unit per printed transaction, right when both the date and the absolute amount are right.
    // (The fixtures' truth signs follow each layout's own convention; sign is measured by the H2 benchmark, not here.)
    out.units = truth.rows.length;
    const left = new Map<string, number>();
    for (const row of truth.rows) { const key = `${row.date}|${Math.abs(minor(row.amount, exponent))}`; left.set(key, (left.get(key) ?? 0) + 1); }
    (document.statement?.transactions ?? []).forEach((record, index) => {
      const key = `${record.date.value}|${Math.abs(record.amount.value ?? Number.NaN)}`;
      const ok = (left.get(key) ?? 0) > 0;
      if (ok) left.set(key, left.get(key)! - 1);
      tally(ok, assessment.transactions[index]?.decision, [...record.amount.edits, ...record.date.edits]);
    });
  } else if (truth.fields.total !== undefined && truth.kind.startsWith("receipt")) {
    out.units = 1;
    const receipt = document.receipt;
    if (receipt) {
      const ok = receipt.total.value === minor(truth.fields.total, exponent) && (truth.fields.date === undefined || receipt.date.value === truth.fields.date);
      tally(ok, assessment.receipt?.decision, [...receipt.total.edits, ...receipt.date.edits]);
    }
  }
  return out;
}

const run = process.env.H5_REAL === "1" && existsSync(resolve(DIR, "index.json")) ? test : test.skip;

run("fusion on real engine output for synthetic document images", () => {
  const index = JSON.parse(readFileSync(resolve(DIR, "index.json"), "utf8")) as { entries?: Array<{ id: string; variant: string; class: string; engine: string }> } & Record<string, unknown>;
  const entries = (index.entries ?? Object.values(index).find(Array.isArray)) as Array<{ id: string; variant: string; class: string; engine: string }>;
  const ids = [...new Set(entries.map((entry) => entry.id))].sort();
  const classOf = new Map(entries.map((entry) => [entry.id, entry.variant === "orig" ? entry.class : `variant-${entry.variant}`]));
  const arms: Array<{ name: string; primary: string; others: string[] }> = [
    { name: "vision", primary: "vision-app", others: [] },
    { name: "vision+ppocr", primary: "vision-app", others: ["onnx-node-v6small"] },
    { name: "vision+tesseract", primary: "vision-app", others: ["tesseract"] },
    { name: "vision+ppocr+tesseract", primary: "vision-app", others: ["onnx-node-v6small", "tesseract"] },
    { name: "ppocr", primary: "onnx-node-v6small", others: [] },
    { name: "ppocr+vision", primary: "onnx-node-v6small", others: ["vision-app"] },
    { name: "ppocr+tiny", primary: "onnx-node-v6small", others: ["onnx-node-v6tiny"] },
    { name: "tesseract", primary: "tesseract", others: [] },
    { name: "tesseract+vision", primary: "tesseract", others: ["vision-app"] },
  ];
  const blank = () => ({ documents: 0, units: 0, right: 0, verified: 0, verifiedWrong: 0, suggested: 0, suggestedWrong: 0, fromAlternate: 0, fromAlternateWrong: 0, compared: 0, disagreed: 0, unmatched: 0, secondEngineRuns: 0, engineMs: 0, wrongIds: [] as string[] });
  type Sum = ReturnType<typeof blank>;
  const totals: Record<string, { all: Sum; byClass: Record<string, Sum> }> = {};
  const add = (name: string, group: string, result: Score, ms: number, secondRuns: number) => {
    totals[name] ??= { all: blank(), byClass: {} };
    for (const into of [totals[name].all, (totals[name].byClass[group] ??= blank())]) {
      into.documents += 1; into.units += result.units; into.right += result.right; into.verified += result.verified; into.verifiedWrong += result.verifiedWrong;
      into.suggested += result.suggested; into.suggestedWrong += result.suggestedWrong; into.fromAlternate += result.fromAlternate; into.fromAlternateWrong += result.fromAlternateWrong;
      into.compared += result.compared; into.disagreed += result.disagreed; into.unmatched += result.unmatched; into.secondEngineRuns += secondRuns; into.engineMs += ms;
      into.wrongIds.push(...result.wrongIds);
    }
  };
  const changes: Array<{ arm: string; id: string; rightBefore: number; rightAfter: number; verifiedBefore: number; verifiedAfter: number }> = [];
  for (const id of ids) {
    const truthPath = resolve(DIR, "truth", `${id}.json`);
    if (!existsSync(truthPath)) continue;
    const truth = JSON.parse(readFileSync(truthPath, "utf8")) as Truth;
    if (truth.rows.length === 0 && !(truth.fields.total !== undefined && truth.kind.startsWith("receipt"))) continue;
    const group = classOf.get(id) ?? "unknown";
    const alone = new Map<string, Score>();
    for (const arm of arms) {
      const primary = reading(arm.primary, id);
      const others = arm.others.map((engine) => reading(engine, id));
      if (!primary || others.some((other) => other === null)) continue;
      const result = score(id, truth, primary.ocr, others.map((other) => other!.ocr));
      const otherMs = others.reduce((sum, other) => sum + other!.ms, 0);
      add(arm.name, group, result, primary.ms + otherMs, arm.others.length);
      if (arm.others.length === 0) { alone.set(arm.primary, result); continue; }
      const before = alone.get(arm.primary);
      if (!before) continue;
      if (before.right !== result.right || before.verified !== result.verified) changes.push({ arm: arm.name, id, rightBefore: before.right, rightAfter: result.right, verifiedBefore: before.verified, verifiedAfter: result.verified });
      // Selective: the other engines run only where the first reading asked for a second one.
      add(`${arm.name} (selective)`, group, before.needed ? result : before, primary.ms + (before.needed ? otherMs : 0), before.needed ? arm.others.length : 0);
    }
  }
  const table = Object.entries(totals).map(([name, { all }]) => ({ arm: name, documents: all.documents, units: all.units, right: all.right, verified: all.verified, verifiedWrong: all.verifiedWrong, suggested: all.suggested, suggestedWrong: all.suggestedWrong, fromAlternate: all.fromAlternate, fromAlternateWrong: all.fromAlternateWrong, disagreed: all.disagreed, compared: all.compared, unmatched: all.unmatched, secondEngineRuns: all.secondEngineRuns, engineSeconds: Math.round(all.engineMs / 100) / 10 }));
  console.table(table);
  for (const [name, { all }] of Object.entries(totals)) if (all.wrongIds.length > 0) console.log("WRONG VERIFIED", name, [...new Set(all.wrongIds)].join(" "));
  mkdirSync(resolve(ROOT, "results"), { recursive: true });
  writeFileSync(resolve(ROOT, "results/h5-fusion-real-engines.json"), `${JSON.stringify({
    note: "Real engines (Apple Vision accurate, PP-OCRv6 small/tiny on onnxruntime-node, tesseract.js) on SYNTHETIC document images: 119 bench fixtures and 130 seeded degradations. Strict policy with the account currency given. Units: statement transactions (date and absolute amount) and receipt totals (total and date). The fixtures were visible during H1-H4 development: not an unseen-document measurement. Engine time is the engines' own per-document time from the harness, summed; analysis time is not included.",
    today: TODAY, table, totals, changes,
  }, null, 2)}\n`);
  expect(table.length).toBeGreaterThan(0);
});
