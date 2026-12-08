// OCR product evaluation on the SYNTHETIC fixtures (tools/ocr-bench/fixtures/truth.json, packages/finance-core match cases).
//   tools/ocr-bench/eval/run.sh [--out report.json]
// The "engine" here is the fixtures' own ground-truth text (perfect OCR) and a seeded digit-confusion corruption of it, so the
// figures measure the document-intelligence layer (H1/H3 bridge, ReceiptMatcher) and not any OCR engine. A real engine's
// output goes through the same metrics with provenance "public" or "real" (see RESULTS.md).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeFinancialDocument } from "../../../packages/finance-core/src/docintel";
import { matchReceipt, type MatchCandidate, type ReceiptForMatch } from "../../../packages/finance-core/src/receipt/match";
import type { OcrLine, OcrResult } from "../../../packages/finance-core/src/universal/ocr";
import { measure } from "../../nlp-real-eval/perf";
import { banner, label, type Provenance } from "../../nlp-real-eval/provenance";
import { exponentOf, matchingAccuracy, receiptFieldAccuracy, statementReconciliation, toMinor, type MatchOutcome, type ReceiptReading, type ReceiptTruth, type StatementRead, type StatementTruthRow } from "./metrics";

interface TruthDoc { kind: string; lang: string; degradation: string; fields: ReceiptTruth; rows?: Array<StatementTruthRow & { description?: string }>; pages: Array<{ width: number; height: number; segments: Array<{ box: number[]; text: string }> }> }

/** Deterministic corruption: a seeded digit confusion on a share of lines that contain a digit. */
function corrupt(text: string, salt: number, rate: number): string {
  const swap: Record<string, string> = { "0": "8", "1": "7", "3": "8", "5": "6", "6": "5", "8": "3" };
  let h = (salt * 2654435761) >>> 0;
  return [...text].map((ch) => { h = (h * 1664525 + 1013904223) >>> 0; return swap[ch] && (h >>> 8) % 1000 < rate * 1000 ? swap[ch] : ch; }).join("");
}

function toOcr(doc: TruthDoc, rate: number): OcrResult {
  const pages = doc.pages.map((page, p) => ({
    page: p + 1, width: page.width, height: page.height, rotation: 0 as const,
    lines: page.segments.map((seg, i): OcrLine => {
      const text = rate > 0 ? corrupt(seg.text, p * 1000 + i + 17, rate) : seg.text;
      const box = { x: seg.box[0], y: seg.box[1], width: seg.box[2] - seg.box[0], height: seg.box[3] - seg.box[1] };
      return { text, confidence: 0.95, ...box, words: [{ text, confidence: 0.95, ...box }] };
    }),
  }));
  return { engine: { id: "truth-segments", version: rate > 0 ? `corrupt-${rate}` : "perfect" }, languages: [], errors: [], unsupported: [], pages };
}

const TODAY = "2026-12-08";

function evaluateVariant(docs: Array<[string, TruthDoc]>, rate: number, provenance: Provenance) {
  const receipts: Array<{ id: string; truth: ReceiptTruth; reading: ReceiptReading }> = [];
  const statements: Array<{ id: string; truthRows: StatementTruthRow[]; read: StatementRead | null }> = [];
  const analyze = (doc: TruthDoc) => analyzeFinancialDocument(toOcr(doc, rate), { today: TODAY });
  for (const [id, doc] of docs) {
    if (doc.kind.startsWith("receipt_")) {
      const result = analyze(doc);
      const r = result.receipt;
      const reading = (field: { value: string | number | null; confidence: number | null; status: string } | undefined) => ({ value: field?.value ?? null, confidence: field?.confidence ?? null, accepted: field?.status === "proven" });
      receipts.push({ id, truth: doc.fields, reading: { merchant: reading(r?.merchant), date: reading(r?.date), total: reading(r?.total), currency: reading(result.currency) } });
    } else if (doc.kind === "statement" && doc.rows?.length) {
      const result = analyze(doc);
      const st = result.statement;
      statements.push({ id, truthRows: doc.rows, exponent: exponentOf(doc.fields.currency), read: st ? { rows: st.transactions.map((t) => ({ date: t.date.value, amountMinor: t.amount.value, balanceMinor: t.balance.value })), constraints: result.constraints.map(({ code, holds, tested, held }) => ({ code, holds, tested, held })), accepted: result.accept } : null });
    }
  }
  const input = docs.filter(([, d]) => d.kind.startsWith("receipt_") || (d.kind === "statement" && d.rows?.length)).map(([, d]) => d);
  return label(provenance, {
    corruptionRate: rate,
    receiptFields: receiptFieldAccuracy(receipts),
    statementReconciliation: statementReconciliation(statements),
    performance: measure(input, (doc) => analyze(doc), { warmup: 3, sampleEvery: 5 }),
  });
}

export function evaluateMatching(repoRoot: string, provenance: Provenance) {
  const file = JSON.parse(readFileSync(join(repoRoot, "packages/finance-core/fixtures/receipts/match-cases.json"), "utf8")) as { cases: Array<{ name: string; receipt: ReceiptForMatch; candidates: MatchCandidate[]; expect: { level: MatchOutcome["level"]; ids?: Array<string | number> } }> };
  const outcomes: MatchOutcome[] = file.cases.map((c, i) => {
    const result = matchReceipt(c.receipt, c.candidates);
    return { id: String(i), expectLevel: c.expect.level, expectIds: c.expect.ids ?? [], level: result.level, ids: result.best?.ids ?? [] };
  });
  return label(provenance, matchingAccuracy(outcomes));
}

export function runOcrEval(repoRoot: string) {
  const truth = JSON.parse(readFileSync(join(repoRoot, "tools/ocr-bench/fixtures/truth.json"), "utf8")).documents as Record<string, TruthDoc>;
  const docs = Object.entries(truth).filter(([, d]) => d.degradation === "none");
  return {
    kind: "ocr-product-evaluation", provenance: "synthetic" as Provenance,
    note: "Synthetic fixtures; 'engine' is the fixtures' own text, so this measures the document-intelligence layer, not an OCR engine.",
    fixtures: { total: Object.keys(truth).length, undegraded: docs.length },
    perfectText: evaluateVariant(docs, 0, "synthetic"), corruptedText: evaluateVariant(docs, 0.03, "synthetic"),
    matching: evaluateMatching(repoRoot, "synthetic"),
  };
}

function main(args: string[]) {
  const report = runOcrEval(process.env.NLP_BENCH_ROOT ?? process.cwd());
  console.log(banner(report.provenance));
  for (const [name, v] of [["perfect text", report.perfectText], ["3% digit corruption", report.corruptedText]] as const) {
    const f = v.data.receiptFields, s = v.data.statementReconciliation;
    console.log(`[${v.provenance}] ${name}: receipts ${f.documents}, all fields exact ${(f.allFieldsExactRate! * 100).toFixed(1)}%, total ${(f.perField.total.exactRate! * 100).toFixed(1)}%; statements ${s.documents}, chain proven ${((s.balanceChainProofRate ?? 0) * 100).toFixed(1)}%, rows exact ${((s.rowAccuracy ?? 0) * 100).toFixed(1)}%, false proof ${s.falseProof}; analyze p95 ${v.data.performance.latency.p95Ms.toFixed(2)}ms`);
  }
  const m = report.matching.data;
  console.log(`[${report.matching.provenance}] matching: ${m.cases} cases, level accuracy ${((m.levelAccuracy ?? 0) * 100).toFixed(1)}%, exact precision ${((m.exactPrecision ?? 0) * 100).toFixed(1)}%, wrong exact ${m.wrongExact}`);
  const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
  if (out) { writeFileSync(out, JSON.stringify(report, null, 2) + "\n"); console.log(`report ${out}`); }
}

if (process.argv[1] && /(run|ocr-eval)\.(mjs|ts)$/.test(process.argv[1]) && !process.env.VITEST) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`error: ${(error as Error).message}`); process.exit(2); }
}
