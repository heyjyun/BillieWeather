// Engine-neutral OCR product metrics: receipt field accuracy, statement reconciliation, document matching.
// Pure functions over plain records; run.ts feeds them from docintel and the matcher. Aggregates only.
// Every result is wrapped with a provenance label (tools/nlp-real-eval/provenance.ts); mixed labels are refused.
import { calibrationSummary, highConfidenceErrors, type Scored } from "../../nlp-real-eval/calibration";

const ratio = (a: number, b: number) => (b === 0 ? null : a / b);
export const fold = (text: string | null | undefined) => (text ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Decimal string ("162.53", "-7.77") to minor units; null when it is not a number. */
export function toMinor(value: string | number | null | undefined, exponent = 2): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.round(n * 10 ** exponent) : null;
}

/** Minor-unit exponent of a currency (the common zero-decimal ones; everything else 2). */
export const exponentOf = (currency: string | null | undefined) => (["JPY", "KRW", "VND", "CLP", "ISK"].includes((currency ?? "").toUpperCase()) ? 0 : 2);

export const RECEIPT_FIELDS = ["merchant", "date", "total", "currency"] as const;
export type ReceiptField = (typeof RECEIPT_FIELDS)[number];
export interface FieldReading { value: string | number | null; confidence: number | null; /** The reader accepted the value without asking a person. */ accepted: boolean }
export interface ReceiptTruth { merchant: string; date: string; total: string; currency: string }
export type ReceiptReading = Record<ReceiptField, FieldReading>;

/** Exact match after normalization; merchant also reports a lenient match (one name contains the other, at least 3 characters). */
export function fieldCorrect(field: ReceiptField, truth: ReceiptTruth, got: FieldReading): { exact: boolean; lenient: boolean } {
  if (got.value === null) return { exact: false, lenient: false };
  // Totals arrive as integer minor units (as docintel holds them).
  if (field === "total") { const hit = Number(got.value) === toMinor(truth.total, exponentOf(truth.currency)); return { exact: hit, lenient: hit }; }
  if (field === "merchant") {
    const a = fold(String(got.value)), b = fold(truth.merchant);
    return { exact: a === b, lenient: a === b || (Math.min(a.length, b.length) >= 3 && (a.includes(b) || b.includes(a))) };
  }
  const hit = String(got.value) === truth[field];
  return { exact: hit, lenient: hit };
}

export function receiptFieldAccuracy(documents: ReadonlyArray<{ id: string; truth: ReceiptTruth; reading: ReceiptReading }>) {
  const fields: Record<string, { n: number; read: number; exact: number; lenient: number; accepted: number; acceptedWrong: number }> = {};
  const scored: Scored[] = [];
  let allCorrect = 0;
  for (const { id, truth, reading } of documents) {
    let every = true;
    for (const field of RECEIPT_FIELDS) {
      const slot = (fields[field] ??= { n: 0, read: 0, exact: 0, lenient: 0, accepted: 0, acceptedWrong: 0 });
      const got = reading[field];
      const { exact, lenient } = fieldCorrect(field, truth, got);
      slot.n++; if (got.value !== null) slot.read++;
      if (exact) slot.exact++; if (lenient) slot.lenient++;
      if (got.accepted) { slot.accepted++; if (!lenient) slot.acceptedWrong++; }
      if (!exact) every = false;
      if (got.confidence !== null && got.value !== null) scored.push({ id: `${id}:${field}`, confidence: got.confidence, correct: lenient });
    }
    if (every) allCorrect++;
  }
  const perField = Object.fromEntries(Object.entries(fields).map(([name, s]) => [name, { ...s, exactRate: ratio(s.exact, s.n), lenientRate: ratio(s.lenient, s.n), readRate: ratio(s.read, s.n), acceptedWrongRate: ratio(s.acceptedWrong, s.accepted) }]));
  return { documents: documents.length, allFieldsExact: allCorrect, allFieldsExactRate: ratio(allCorrect, documents.length), perField, calibration: calibrationSummary(scored), highConfidenceErrors: highConfidenceErrors(scored, 0.9) };
}

// ---- statements

export interface StatementTruthRow { date: string; amount: string; balance?: string }
export interface StatementRead { rows: Array<{ date: string | null; amountMinor: number | null; balanceMinor?: number | null }>; constraints: Array<{ code: string; holds: boolean; tested: number; held: number }>; accepted: boolean }

/** A chain is proven when a balance constraint was tested on at least one row and held on all of them. */
export const chainProven = (constraints: StatementRead["constraints"]) => constraints.some((c) => /balance|opening/.test(c.code) && c.tested > 0 && c.held === c.tested);

export function statementReconciliation(documents: ReadonlyArray<{ id: string; truthRows: readonly StatementTruthRow[]; read: StatementRead | null; exponent?: number }>) {
  let withTruthBalances = 0, understood = 0, proven = 0, rowsExactDocs = 0, provenAndExact = 0, falseProof = 0, unprovenButExact = 0, acceptedWrong = 0, rowsTruth = 0, rowsExact = 0, rowCountMatch = 0;
  for (const { truthRows, read, exponent = 2 } of documents) {
    if (truthRows.some((row) => row.balance !== undefined)) withTruthBalances++;
    rowsTruth += truthRows.length;
    if (!read) continue;
    understood++;
    const exact = read.rows.length === truthRows.length && truthRows.every((row, i) => read.rows[i].date === row.date && read.rows[i].amountMinor === toMinor(row.amount, exponent));
    if (read.rows.length === truthRows.length) rowCountMatch++;
    // Row-level credit is by position, which is how the chain proves it.
    rowsExact += truthRows.filter((row, i) => read.rows[i] && read.rows[i].date === row.date && read.rows[i].amountMinor === toMinor(row.amount, exponent)).length;
    const isProven = chainProven(read.constraints);
    if (exact) rowsExactDocs++;
    if (isProven) { proven++; if (exact) provenAndExact++; else falseProof++; } else if (exact) unprovenButExact++;
    if (read.accepted && !exact) acceptedWrong++;
  }
  return {
    documents: documents.length, understood, understoodRate: ratio(understood, documents.length),
    balanceChainProven: proven, balanceChainProofRate: ratio(proven, documents.length),
    allRowsExact: rowsExactDocs, allRowsExactRate: ratio(rowsExactDocs, documents.length),
    rowAccuracy: ratio(rowsExact, rowsTruth), rowCountMatch: ratio(rowCountMatch, understood),
    // A proof that holds while rows are wrong would be the dangerous case; it should stay at zero.
    falseProof, falseProofRate: ratio(falseProof, proven), provenPrecision: ratio(provenAndExact, proven), unprovenButExact, acceptedWrong, withTruthBalances,
  };
}

// ---- document matching

export type Level = "exact" | "probable" | "ambiguous" | "none";
export interface MatchOutcome { id: string; expectLevel: Level; expectIds: ReadonlyArray<string | number>; level: Level; ids: ReadonlyArray<string | number> }

const sameIds = (a: ReadonlyArray<string | number>, b: ReadonlyArray<string | number>) => a.length === b.length && a.every((id) => b.map(String).includes(String(id)));

export function matchingAccuracy(outcomes: readonly MatchOutcome[]) {
  const levels: Level[] = ["exact", "probable", "ambiguous", "none"];
  const confusion: Record<string, Record<string, number>> = {};
  for (const level of levels) confusion[level] = Object.fromEntries(levels.map((l) => [l, 0]));
  let levelHits = 0, exactGiven = 0, exactRight = 0, exactWrong = 0, linkable = 0, linked = 0;
  for (const o of outcomes) {
    confusion[o.expectLevel][o.level]++;
    if (o.expectLevel === o.level) levelHits++;
    if (o.expectLevel === "exact") { linkable++; if (o.level === "exact" && sameIds(o.ids, o.expectIds)) linked++; }
    if (o.level === "exact") { exactGiven++; if (o.expectLevel === "exact" && sameIds(o.ids, o.expectIds)) exactRight++; else exactWrong++; }
  }
  return { cases: outcomes.length, levelAccuracy: ratio(levelHits, outcomes.length), exactPrecision: ratio(exactRight, exactGiven), exactRecall: ratio(linked, linkable), wrongExact: exactWrong, exactGiven, linkable, confusion };
}
