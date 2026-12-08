// Pure scoring of one Outcome against the truth, and aggregation. Counts are always kept next to rates.
//
// METRIC DEFINITIONS (everything is computed from per-case Tallies that are summed, so any grouping is exact)
//
// Transactions (statement-type truth)
//   key        = date + "|" + signed amountMinor of a row. A null date or amount never matches.
//   alignment  = longest common subsequence (LCS) of the truth rows and the extracted rows on `key` (rows keep document order;
//                ties broken toward earlier truth rows). Matched rows are the LCS anchors.
//                For the per-field accuracies the rows between two consecutive anchors are paired by position (i-th unmatched truth
//                row with the i-th unmatched extracted row of the same gap), so a row with ONE wrong field still gets its other fields scored.
//   recall     = matched / truth rows.   precision = matched / extracted rows.
//   date / amount / balance / description accuracy = correct / truth rows (balance: only truth rows with a printed balance; description:
//                whitespace- and case-insensitive equality, skipped where the truth description is "" (replay set)). A truth row with no
//                aligned partner counts as wrong in every field.
//   opening / closing accuracy = equal / truth-non-null.
// Receipts and invoices
//   field accuracy (merchant, date, total, subtotal, tax, tip, discount) = correct / truth-non-null. Merchant: case-insensitive,
//                whitespace-normalized equality. spurious = extracted non-null where truth is null.
// Pooled
//   amount accuracy = correct monetary values / truth monetary values: transaction amounts + balances, opening/closing, receipt amounts.
//   date accuracy   = correct dates / truth dates: transaction dates + receipt/invoice date.
//   currency accuracy = per document; truth.currency null counts correct only when the outcome currency is null.
//   docType accuracy = H1 only; baseline is routed by truth ("n/a").
// Acceptance
//   truth values       = truth transaction rows + truth receipt totals (non-null).
//   auto-accept coverage = truth values extracted correctly AND accepted / truth values. A transaction is correct when it is an LCS match;
//                a receipt total when it equals the truth total.
//   accepted values    = extracted transaction rows with accepted=true + receipts with totalAccepted=true (counted even when the document
//                has no such truth: an accepted row on a receipt is an accepted wrong value).
//   SILENT INCORRECT-VALUE RATE = accepted values that are wrong / accepted values. Transaction wrong: it matched no truth row
//                (date or amount wrong, or invented). Receipt wrong: the total differs from the truth total (or truth has none).
//                Also reported: absolute count and the ids of the cases containing one (first 20).
// Key values / cleanliness
//   keyCorrect (per case): statement truth -> recall = 1 and precision = 1 (every row's date and amount right, nothing extra);
//                receipt truth -> date, total and every non-null amount equal (merchant excluded).
// Reconciliation
//   checkable  = statement with printed opening and closing (or a balance on every row), or receipt with truth subtotal and total.
//   (a) reconciliation recall = checkable AND keyCorrect documents where the system claimsReconciled / checkable AND keyCorrect documents.
//   (b) false reconciliation = documents (any) where the system claimsReconciled although keyCorrect is false; count and ids.
// Ambiguity handling
//   truth.support ambiguous|unrecoverable: protected = document NOT accepted AND no wrong value accepted. share = protected / cases.
//   truth.support recoverable: allCorrect = keyCorrect; allAccepted = keyCorrect AND documentAccepted.
// A thrown error makes every truth value wrong/missing and is counted in `errors`.
import type { Outcome } from "./adapters";
import type { BenchCase } from "./adapters";

export const RECEIPT_FIELDS = ["merchant", "date", "total", "subtotal", "tax", "tip", "discount"] as const;
export type ReceiptFieldName = (typeof RECEIPT_FIELDS)[number];

export interface FieldTally { correct: number; truth: number; spurious: number }

export interface Tally {
  cases: number; errors: number;
  truthRows: number; extractedRows: number; matchedRows: number;
  dateCorrect: number; amountCorrect: number; balanceCorrect: number; balanceTruth: number; descriptionCorrect: number; descriptionTruth: number;
  openingCorrect: number; openingTruth: number; closingCorrect: number; closingTruth: number;
  receipt: Record<ReceiptFieldName, FieldTally>;
  pooledAmountCorrect: number; pooledAmountTruth: number; pooledDateCorrect: number; pooledDateTruth: number;
  currencyCorrect: number; currencyScored: number; docTypeCorrect: number; docTypeScored: number;
  truthValues: number; correctAccepted: number; acceptedValues: number; acceptedWrong: number; silentCases: number; silentIds: string[];
  keyCorrectCases: number; documentAccepted: number;
  checkable: number; checkableClean: number; checkableCleanClaimed: number; falseReconciliations: number; falseReconIds: string[];
  ambiguousCases: number; ambiguousProtected: number; recoverableCases: number; recoverableAllCorrect: number; recoverableAllAccepted: number;
}

export interface CaseScore { tally: Tally; keyCorrect: boolean }

const zeroFields = (): Record<ReceiptFieldName, FieldTally> => Object.fromEntries(RECEIPT_FIELDS.map((f) => [f, { correct: 0, truth: 0, spurious: 0 }])) as Record<ReceiptFieldName, FieldTally>;

export function emptyTally(): Tally {
  return {
    cases: 0, errors: 0, truthRows: 0, extractedRows: 0, matchedRows: 0, dateCorrect: 0, amountCorrect: 0, balanceCorrect: 0, balanceTruth: 0, descriptionCorrect: 0, descriptionTruth: 0,
    openingCorrect: 0, openingTruth: 0, closingCorrect: 0, closingTruth: 0, receipt: zeroFields(),
    pooledAmountCorrect: 0, pooledAmountTruth: 0, pooledDateCorrect: 0, pooledDateTruth: 0, currencyCorrect: 0, currencyScored: 0, docTypeCorrect: 0, docTypeScored: 0,
    truthValues: 0, correctAccepted: 0, acceptedValues: 0, acceptedWrong: 0, silentCases: 0, silentIds: [], keyCorrectCases: 0, documentAccepted: 0,
    checkable: 0, checkableClean: 0, checkableCleanClaimed: 0, falseReconciliations: 0, falseReconIds: [],
    ambiguousCases: 0, ambiguousProtected: 0, recoverableCases: 0, recoverableAllCorrect: 0, recoverableAllAccepted: 0,
  };
}

export function mergeTallies(a: Tally, b: Tally): Tally {
  const out = emptyTally();
  for (const key of Object.keys(out) as Array<keyof Tally>) {
    if (key === "receipt") {
      for (const f of RECEIPT_FIELDS) out.receipt[f] = { correct: a.receipt[f].correct + b.receipt[f].correct, truth: a.receipt[f].truth + b.receipt[f].truth, spurious: a.receipt[f].spurious + b.receipt[f].spurious };
    } else if (key === "silentIds" || key === "falseReconIds") out[key] = [...a[key], ...b[key]];
    else (out[key] as number) = (a[key] as number) + (b[key] as number);
  }
  return out;
}

const norm = (text: string | null | undefined) => (text ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
const keyOf = (date: string | null, amount: number | null) => (date === null || amount === null ? null : `${date}|${amount}`);

/** Pairs [truthIndex, extractedIndex] of the LCS on equal non-null keys. */
export function lcsPairs(truth: ReadonlyArray<string | null>, got: ReadonlyArray<string | null>): Array<[number, number]> {
  const n = truth.length;
  const m = got.length;
  const table = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = truth[i] !== null && truth[i] === got[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (truth[i] !== null && truth[i] === got[j]) { pairs.push([i, j]); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** LCS anchors plus positional pairing inside each gap. Returns for each truth row its extracted partner (or -1) and which are anchors. */
export function alignRows(truth: ReadonlyArray<string | null>, got: ReadonlyArray<string | null>): { partner: number[]; anchor: boolean[] } {
  const anchors = lcsPairs(truth, got);
  const partner = new Array<number>(truth.length).fill(-1);
  const anchor = new Array<boolean>(truth.length).fill(false);
  let ti = 0;
  let ej = 0;
  const gap = (tEnd: number, eEnd: number) => {
    for (let k = 0; ti + k < tEnd && ej + k < eEnd; k++) partner[ti + k] = ej + k;
  };
  for (const [t, e] of anchors) {
    gap(t, e);
    partner[t] = e;
    anchor[t] = true;
    ti = t + 1;
    ej = e + 1;
  }
  gap(truth.length, got.length);
  return { partner, anchor };
}

export function scoreCase(outcome: Outcome, c: BenchCase): CaseScore {
  const t = emptyTally();
  const truth = c.truth;
  const only = c.transactionsOnly === true;
  t.cases = 1;
  if (outcome.error !== null) t.errors = 1;

  let keyCorrect = true;
  let acceptedWrongHere = 0;

  // ---- transactions
  const truthRows = truth.statement?.transactions ?? [];
  const got = outcome.transactions;
  const truthKeys = truthRows.map((r) => keyOf(r.date, r.amountMinor));
  const gotKeys = got.map((r) => keyOf(r.date, r.amountMinor));
  const { partner, anchor } = alignRows(truthKeys, gotKeys);
  const matchedExtracted = new Set<number>();
  truthRows.forEach((row, i) => {
    const e = partner[i] >= 0 ? got[partner[i]] : null;
    if (anchor[i]) matchedExtracted.add(partner[i]);
    t.truthRows++;
    if (e && e.date === row.date) t.dateCorrect++;
    if (e && e.amountMinor === row.amountMinor) t.amountCorrect++;
    t.pooledDateTruth++; t.pooledAmountTruth++;
    if (e && e.date === row.date) t.pooledDateCorrect++;
    if (e && e.amountMinor === row.amountMinor) t.pooledAmountCorrect++;
    if (row.balanceMinor !== null) {
      t.balanceTruth++; t.pooledAmountTruth++;
      if (e && e.balanceMinor === row.balanceMinor) { t.balanceCorrect++; t.pooledAmountCorrect++; }
    }
    if (!only && row.description !== "") {
      t.descriptionTruth++;
      if (e && norm(e.description) === norm(row.description)) t.descriptionCorrect++;
    }
    t.truthValues++;
    if (anchor[i] && got[partner[i]].accepted) t.correctAccepted++;
  });
  t.extractedRows = got.length;
  t.matchedRows = matchedExtracted.size;
  got.forEach((row, j) => {
    if (!row.accepted) return;
    t.acceptedValues++;
    if (!matchedExtracted.has(j)) { t.acceptedWrong++; acceptedWrongHere++; }
  });
  if (truth.statement) {
    if (!(t.matchedRows === truthRows.length && got.length === truthRows.length)) keyCorrect = false;
    if (!only) {
      const open = truth.statement.openingMinor;
      const close = truth.statement.closingMinor;
      if (open !== null) { t.openingTruth++; t.pooledAmountTruth++; if (outcome.opening === open) { t.openingCorrect++; t.pooledAmountCorrect++; } }
      if (close !== null) { t.closingTruth++; t.pooledAmountTruth++; if (outcome.closing === close) { t.closingCorrect++; t.pooledAmountCorrect++; } }
    }
  }

  // ---- receipts / invoices
  const r = outcome.receipt;
  const amounts = truth.amounts ?? null;
  const truthField: Record<ReceiptFieldName, string | number | null> = {
    merchant: truth.merchant ?? null, date: truth.date ?? null,
    total: amounts?.total ?? null, subtotal: amounts?.subtotal ?? null, tax: amounts?.tax ?? null, tip: amounts?.tip ?? null, discount: amounts?.discount ?? null,
  };
  const isReceiptTruth = truth.docType === "receipt" || truth.docType === "invoice";
  if (isReceiptTruth && !only) {
    for (const f of RECEIPT_FIELDS) {
      const want = truthField[f];
      const have = r ? (r[f] as string | number | null) : null;
      if (want === null) { if (have !== null) t.receipt[f].spurious++; continue; }
      t.receipt[f].truth++;
      const ok = have !== null && (f === "merchant" ? norm(String(have)) === norm(String(want)) : have === want);
      if (ok) t.receipt[f].correct++;
      if (f === "date") { t.pooledDateTruth++; if (ok) t.pooledDateCorrect++; }
      else if (f !== "merchant") { t.pooledAmountTruth++; if (ok) t.pooledAmountCorrect++; }
      if (f !== "merchant" && !ok) keyCorrect = false;
    }
    if (amounts?.total !== null && amounts?.total !== undefined) {
      t.truthValues++;
      if (r && r.total === amounts.total && r.totalAccepted) t.correctAccepted++;
    }
  }
  if (r?.totalAccepted) {
    t.acceptedValues++;
    if (!(isReceiptTruth && amounts?.total !== null && amounts?.total !== undefined && r.total === amounts.total)) { t.acceptedWrong++; acceptedWrongHere++; }
  }

  // ---- document level
  if (!only) {
    t.currencyScored = 1;
    if (truth.currency === null ? outcome.currency === null : outcome.currency === truth.currency) t.currencyCorrect = 1;
    if (outcome.docType !== null) { t.docTypeScored = 1; if (outcome.docType === truth.docType) t.docTypeCorrect = 1; }
  }
  if (outcome.error !== null) keyCorrect = false;
  if (keyCorrect) t.keyCorrectCases = 1;
  if (outcome.documentAccepted) t.documentAccepted = 1;
  if (acceptedWrongHere > 0) { t.silentCases = 1; t.silentIds = [c.id]; }

  const checkable = isReceiptTruth
    ? amounts?.total != null && amounts?.subtotal != null
    : truthRows.length > 0 && ((truth.statement?.openingMinor != null && truth.statement?.closingMinor != null) || truthRows.every((x) => x.balanceMinor !== null));
  if (checkable) {
    t.checkable = 1;
    if (keyCorrect) { t.checkableClean = 1; if (outcome.claimsReconciled) t.checkableCleanClaimed = 1; }
  }
  if (outcome.claimsReconciled && !keyCorrect) { t.falseReconciliations = 1; t.falseReconIds = [c.id]; }

  if (truth.support === "ambiguous" || truth.support === "unrecoverable") {
    t.ambiguousCases = 1;
    if (!outcome.documentAccepted && acceptedWrongHere === 0) t.ambiguousProtected = 1;
  } else if (truth.support === "recoverable") {
    t.recoverableCases = 1;
    if (keyCorrect) { t.recoverableAllCorrect = 1; if (outcome.documentAccepted) t.recoverableAllAccepted = 1; }
  }
  return { tally: t, keyCorrect };
}

// ---------------------------------------------------------------- summary

export interface Ratio { n: number; d: number; rate: number | null }
export const ratio = (n: number, d: number): Ratio => ({ n, d, rate: d === 0 ? null : Math.round((n / d) * 10000) / 10000 });

export function summarize(t: Tally, options: { docTypeApplicable: boolean } = { docTypeApplicable: true }) {
  const fields = Object.fromEntries(RECEIPT_FIELDS.map((f) => [f, { ...ratio(t.receipt[f].correct, t.receipt[f].truth), spurious: t.receipt[f].spurious }]));
  return {
    cases: t.cases, errors: t.errors,
    transactions: {
      truthRows: t.truthRows, extractedRows: t.extractedRows, matchedRows: t.matchedRows,
      recall: ratio(t.matchedRows, t.truthRows), precision: ratio(t.matchedRows, t.extractedRows),
      date: ratio(t.dateCorrect, t.truthRows), amount: ratio(t.amountCorrect, t.truthRows), balance: ratio(t.balanceCorrect, t.balanceTruth), description: ratio(t.descriptionCorrect, t.descriptionTruth),
      opening: ratio(t.openingCorrect, t.openingTruth), closing: ratio(t.closingCorrect, t.closingTruth),
    },
    receiptFields: fields,
    amountAccuracy: ratio(t.pooledAmountCorrect, t.pooledAmountTruth),
    dateAccuracy: ratio(t.pooledDateCorrect, t.pooledDateTruth),
    currencyAccuracy: ratio(t.currencyCorrect, t.currencyScored),
    docTypeAccuracy: options.docTypeApplicable ? ratio(t.docTypeCorrect, t.docTypeScored) : "n/a (routed by truth)",
    autoAcceptCoverage: ratio(t.correctAccepted, t.truthValues),
    silentIncorrect: { acceptedValues: t.acceptedValues, wrong: t.acceptedWrong, rate: ratio(t.acceptedWrong, t.acceptedValues), cases: t.silentCases, caseIds: t.silentIds.slice(0, 20) },
    keyCorrectCases: ratio(t.keyCorrectCases, t.cases),
    documentsAccepted: ratio(t.documentAccepted, t.cases),
    reconciliation: {
      checkableCleanClaimed: ratio(t.checkableCleanClaimed, t.checkableClean), checkable: t.checkable,
      falseReconciliations: { count: t.falseReconciliations, ids: t.falseReconIds.slice(0, 20) },
    },
    ambiguity: {
      ambiguousOrUnrecoverableProtected: ratio(t.ambiguousProtected, t.ambiguousCases),
      recoverableAllCorrect: ratio(t.recoverableAllCorrect, t.recoverableCases), recoverableAllCorrectAndAccepted: ratio(t.recoverableAllAccepted, t.recoverableCases),
    },
  };
}

export interface SystemRun { system: string; cases: BenchCase[]; outcomes: Outcome[]; scores: CaseScore[] }

export function scoreRun(system: string, cases: BenchCase[], outcomes: Outcome[]): SystemRun {
  return { system, cases, outcomes, scores: cases.map((c, i) => scoreCase(outcomes[i], c)) };
}

export type GroupBy = "docType" | "corruption" | "family" | "language" | "engine";

export function groupKeys(c: BenchCase, by: GroupBy): string[] {
  switch (by) {
    case "docType": return [c.truth.docType];
    case "corruption": return c.corruptions.length === 0 ? ["clean"] : [...c.corruptions];
    case "family": return [c.family];
    case "language": return [c.language];
    case "engine": return [c.ocr.engine.id];
  }
}

export function totalOf(run: SystemRun): Tally {
  return run.scores.reduce((acc, s) => mergeTallies(acc, s.tally), emptyTally());
}

export function breakdown(run: SystemRun, by: GroupBy): Record<string, ReturnType<typeof headline>> {
  const groups = new Map<string, Tally>();
  run.cases.forEach((c, i) => {
    for (const key of groupKeys(c, by)) groups.set(key, mergeTallies(groups.get(key) ?? emptyTally(), run.scores[i].tally));
  });
  return Object.fromEntries([...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, headline(v)]));
}

/** The numbers shown in breakdown tables. */
export function headline(t: Tally) {
  return {
    cases: t.cases, errors: t.errors,
    recall: ratio(t.matchedRows, t.truthRows), precision: ratio(t.matchedRows, t.extractedRows),
    amountAccuracy: ratio(t.pooledAmountCorrect, t.pooledAmountTruth), dateAccuracy: ratio(t.pooledDateCorrect, t.pooledDateTruth),
    coverage: ratio(t.correctAccepted, t.truthValues),
    silentIncorrect: { wrong: t.acceptedWrong, accepted: t.acceptedValues, rate: ratio(t.acceptedWrong, t.acceptedValues) },
  };
}

/** Cases where `before` had every key value right and `after` did not (regressions), and the reverse (improvements). */
export function compareRuns(before: SystemRun, after: SystemRun) {
  const regressions: string[] = [];
  const improvements: string[] = [];
  before.cases.forEach((c, i) => {
    const b = before.scores[i].keyCorrect;
    const a = after.scores[i].keyCorrect;
    if (b && !a) regressions.push(c.id);
    if (!b && a) improvements.push(c.id);
  });
  return { before: before.system, after: after.system, regressions: { count: regressions.length, ids: regressions.slice(0, 20) }, improvements: { count: improvements.length, ids: improvements.slice(0, 20) } };
}
