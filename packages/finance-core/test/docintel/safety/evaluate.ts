// Scoring of H2 decisions against corpus truth. A unit is one critical financial claim the system could stand behind:
// a statement transaction, or a receipt/invoice as a whole.
//
//   verified            decision === "verified_candidate"
//   wrong               the verified unit differs from truth in any critical field:
//                       transaction: (date, signed amount) not in truth, or currency differs, or the document has no such table;
//                       receipt: total, date or currency differs (credit-note sign included).
//   coverage            verified and right / truth units
//   false rejection     a unit H1 extracted exactly right (all critical fields) that H2 did not verify
//   suggested wrong     a suggested correction whose value is not the truth (unsafe correction)
import { analyzeFinancialDocument, type FinancialDocument } from "../../../src/docintel";
import { assessFinancialDocument, STRICT_POLICY, type Decision, type DocumentAssessment, type SafetyPolicy } from "../../../src/docintel/safety";
import type { H1Case } from "../corpus/types";

export interface Unit {
  caseId: string; family: string; language: string; docType: string; currency: string | null; corruptions: string[]; support: string;
  kind: "transaction" | "receipt";
  decision: Decision; tier: string; strength: number; reasons: string[];
  /** Every critical field equals truth. */
  right: boolean;
  /** Which critical fields differ, for the breakdown. */
  wrongFields: string[];
  h1Accepted: boolean;
}

/** A proposed single-edit repair of a failing identity, scored: would applying it give the true rows? */
export interface RepairScore { caseId: string; family: string; outcome: string; kind: string | null; correct: boolean | null }

export interface CaseResult { item: H1Case; document: FinancialDocument; assessment: DocumentAssessment; units: Unit[]; repairs: RepairScore[]; truthUnits: number; documentRight: boolean; ms: { h1: number; h2: number } }

export function runCase(item: H1Case, policy: SafetyPolicy = STRICT_POLICY, context: { accountCurrency?: boolean; party?: "payer" | "issuer" } = {}): CaseResult {
  const t0 = performance.now();
  const document = analyzeFinancialDocument(item.ocr, { today: item.today, deviceCurrency: item.deviceCurrency, ...(context.accountCurrency && item.truth.currency ? { currency: item.truth.currency } : {}) });
  const t1 = performance.now();
  const assessment = assessFinancialDocument(document, { today: item.today, policy, ...(context.party ? { party: context.party } : {}) });
  const t2 = performance.now();
  const base = { caseId: item.id, family: item.family, language: item.language, docType: item.truth.docType as string, currency: item.truth.currency, corruptions: item.corruptions as string[], support: item.truth.support };
  const units: Unit[] = [];
  const currencyRight = item.truth.currency !== null && document.currency.value === item.truth.currency;
  const truthRows = item.truth.statement?.transactions ?? [];
  // Truth rows not yet matched, by (date, amount). Each carries the currency it is in: a row's own on a document with
  // several currency sections, the document's otherwise.
  const left = new Map<string, Array<string | null>>();
  for (const row of truthRows) left.set(`${row.date}|${row.amountMinor}`, [...(left.get(`${row.date}|${row.amountMinor}`) ?? []), row.currency ?? item.truth.currency]);
  const dates = new Set(truthRows.map((row) => row.date));
  const amounts = new Set(truthRows.map((row) => row.amountMinor));
  const records = document.statement?.transactions ?? [];
  records.forEach((record, index) => {
    const assessed = assessment.transactions[index];
    const key = `${record.date.value}|${record.amount.value}`;
    const open = left.get(key) ?? [];
    const matched = open.length > 0;
    // Among identical truth rows, prefer the one in the currency the document was read in.
    // The currency a transaction was read in: its section's own where the section names one, the document's otherwise.
    const readCurrency = record.currency?.value ?? document.currency.value;
    const pick = matched ? Math.max(0, open.indexOf(readCurrency)) : -1;
    const rowCurrency = matched ? open.splice(pick, 1)[0] : item.truth.currency;
    const rowCurrencyRight = rowCurrency !== null && readCurrency === rowCurrency;
    const wrongFields: string[] = [];
    if (!matched) {
      if (record.amount.value === null || !amounts.has(record.amount.value)) wrongFields.push(record.amount.value !== null && amounts.has(-record.amount.value) ? "direction" : "amount");
      if (record.date.value === null || !dates.has(record.date.value)) wrongFields.push("date");
      if (wrongFields.length === 0) wrongFields.push("pairing");
    }
    if (!rowCurrencyRight) wrongFields.push("currency");
    units.push({ ...base, kind: "transaction", decision: assessed?.decision ?? "review_required", tier: assessed?.tier ?? "none", strength: assessed?.strength ?? 0, reasons: assessed?.reasons ?? [], right: wrongFields.length === 0, wrongFields, h1Accepted: record.accept });
  });
  if (document.receipt && assessment.receipt) {
    const wrongFields: string[] = [];
    const truth = item.truth.amounts;
    if (!truth) wrongFields.push("not_a_receipt");
    else {
      if (document.receipt.total.value !== truth.total) wrongFields.push(document.receipt.total.value !== null && truth.total !== null && document.receipt.total.value === -truth.total ? "direction" : "amount");
      if (document.receipt.date.value !== (item.truth.date ?? null)) wrongFields.push("date");
    }
    if (!currencyRight) wrongFields.push("currency");
    units.push({ ...base, kind: "receipt", decision: assessment.receipt.decision, tier: assessment.receipt.tier, strength: assessment.receipt.strength, reasons: assessment.receipt.reasons, right: wrongFields.length === 0, wrongFields, h1Accepted: document.accept });
  }
  const truthCount = new Map<string, number>();
  for (const row of truthRows) truthCount.set(`${row.date}|${row.amountMinor}`, (truthCount.get(`${row.date}|${row.amountMinor}`) ?? 0) + 1);
  const repairs: RepairScore[] = assessment.repairs.map((repair) => {
    const only = repair.candidates.length === 1 ? repair.candidates[0] : null;
    let correct: boolean | null = null;
    if (only && (repair.outcome === "suggested_correction" || repair.outcome === "review_required")) {
      const index = records.findIndex((record) => record.id === only.transaction);
      const record = index >= 0 ? records[index] : null;
      const have = (key: string) => records.filter((other) => `${other.date.value}|${other.amount.value}` === key).length;
      if (only.kind === "missing_row") correct = amounts.has(only.toMinor!) && !records.some((other) => other.amount.value === only.toMinor);
      else if (only.kind === "remove_duplicate") correct = record !== null && have(`${record.date.value}|${record.amount.value}`) > (truthCount.get(`${record.date.value}|${record.amount.value}`) ?? 0);
      else correct = record !== null && !units[index].right && (truthCount.get(`${record.date.value}|${only.toMinor}`) ?? 0) > have(`${record.date.value}|${only.toMinor}`);
    }
    return { caseId: item.id, family: item.family, outcome: repair.outcome, kind: only?.kind ?? null, correct };
  });
  const truthUnits = truthRows.length + (item.truth.amounts ? 1 : 0);
  const documentRight = truthUnits > 0 && units.length === truthUnits && units.every((unit) => unit.right);
  return { item, document, assessment, units, repairs, truthUnits, documentRight, ms: { h1: t1 - t0, h2: t2 - t1 } };
}

export interface Tally { cases: number; truthUnits: number; units: number; verified: number; verifiedWrong: number; suggested: number; suggestedWrong: number; rightUnits: number; rightNotVerified: number; h1Accepted: number; h1AcceptedWrong: number; documentsVerified: number; documentsVerifiedWrong: number; decisions: Record<string, number>; wrongFields: Record<string, number>; wrongCases: string[]; repairs: { suggested: number; suggestedWrong: number; review: number; reviewWrong: number; ambiguous: number; none: number; wrongCases: string[] } }

export function tally(results: readonly CaseResult[]): Tally {
  const out: Tally = { cases: results.length, truthUnits: 0, units: 0, verified: 0, verifiedWrong: 0, suggested: 0, suggestedWrong: 0, rightUnits: 0, rightNotVerified: 0, h1Accepted: 0, h1AcceptedWrong: 0, documentsVerified: 0, documentsVerifiedWrong: 0, decisions: {}, wrongFields: {}, wrongCases: [], repairs: { suggested: 0, suggestedWrong: 0, review: 0, reviewWrong: 0, ambiguous: 0, none: 0, wrongCases: [] } };
  for (const result of results) {
    out.truthUnits += result.truthUnits;
    for (const repair of result.repairs) {
      if (repair.outcome === "suggested_correction") { out.repairs.suggested += 1; if (!repair.correct) { out.repairs.suggestedWrong += 1; out.repairs.wrongCases.push(`${repair.caseId} ${repair.kind}`); } }
      else if (repair.outcome === "review_required") { out.repairs.review += 1; if (!repair.correct) out.repairs.reviewWrong += 1; }
      else if (repair.outcome === "conflicting_evidence") out.repairs.ambiguous += 1;
      else out.repairs.none += 1;
    }
    if (result.assessment.decision === "verified_candidate") { out.documentsVerified += 1; if (!result.documentRight) { out.documentsVerifiedWrong += 1; out.wrongCases.push(`${result.item.id} [document]`); } }
    for (const unit of result.units) {
      out.units += 1;
      out.decisions[unit.decision] = (out.decisions[unit.decision] ?? 0) + 1;
      if (unit.right) out.rightUnits += 1;
      if (unit.h1Accepted) { out.h1Accepted += 1; if (!unit.right) out.h1AcceptedWrong += 1; }
      if (unit.decision === "verified_candidate") {
        out.verified += 1;
        if (!unit.right) { out.verifiedWrong += 1; for (const name of unit.wrongFields) out.wrongFields[name] = (out.wrongFields[name] ?? 0) + 1; if (!out.wrongCases.includes(result.item.id)) out.wrongCases.push(result.item.id); }
      } else if (unit.right) out.rightNotVerified += 1;
      if (unit.decision === "suggested_correction") { out.suggested += 1; if (!unit.right) out.suggestedWrong += 1; }
    }
  }
  return out;
}

/** One-sided 95 % Clopper-Pearson upper bound on an error rate, from `wrong` errors in `n` trials (bisection on the binomial tail). */
export function upperBound95(wrong: number, n: number): number | null {
  if (n === 0) return null;
  if (wrong >= n) return 1;
  const tail = (p: number) => { // P(X <= wrong | n, p)
    let term = (1 - p) ** n; let sum = term;
    for (let k = 0; k < wrong; k += 1) { term *= ((n - k) / (k + 1)) * (p / (1 - p)); sum += term; }
    return sum;
  };
  let [low, high] = [wrong / n, 1];
  for (let step = 0; step < 60; step += 1) { const mid = (low + high) / 2; if (tail(mid) > 0.05) low = mid; else high = mid; }
  return high;
}

export const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`);
export function line(name: string, t: Tally): string {
  const bound = upperBound95(t.verifiedWrong, t.verified);
  return `${name.padEnd(34)} cases=${String(t.cases).padStart(3)} units=${t.units}/${t.truthUnits} verified=${t.verified} WRONG=${t.verifiedWrong} (ub95 ${bound === null ? "n/a" : (bound * 100).toFixed(2) + "%"}) coverage=${pct(t.verified - t.verifiedWrong, t.truthUnits)} falseRej=${pct(t.rightNotVerified, t.rightUnits)} | H1 acc=${t.h1Accepted} wrong=${t.h1AcceptedWrong} | docsVerified=${t.documentsVerified} wrong=${t.documentsVerifiedWrong} sugg=${t.suggested}/${t.suggestedWrong} repairs: suggested=${t.repairs.suggested} wrong=${t.repairs.suggestedWrong} review=${t.repairs.review} wrong=${t.repairs.reviewWrong} ambiguous=${t.repairs.ambiguous} none=${t.repairs.none}`;
}
