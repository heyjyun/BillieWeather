// The safety assessment of one understood document, and of a batch of them.

import type { OcrResult } from "../../universal/ocr";
import { analyzeFinancialDocument, type AnalyzeOptions } from "../analyze";
import type { FinancialDocument } from "../ir";
import { KNOWN_TERMS, LETTER, UNSUPPORTED_KINDS, VALIDATED_SCRIPT } from "./lexicon";
import { assessReceipt } from "./receiptSafety";
import { assessStatement, currencyGrade } from "./statementSafety";
import {
  DECISION_ORDER, SAFETY_VERSION, STRICT_POLICY, worstDecision,
  type AssessedDocument, type Decision, type DimensionAssessment, type DistributionFlag, type DocumentAssessment, type ResidualReport, type SafetyPolicy,
} from "./types";

export interface SafetyOptions {
  /** "YYYY-MM-DD". */
  today: string;
  policy?: SafetyPolicy;
  /** Whose invoice it is, when the person importing it has said so. */
  party?: "payer" | "issuer" | null;
}

/** More rows than this are not assessed row by row: every decision falls back to review. Measured cost is linear; the limit is a guard, not a tuning knob. */
export const MAX_ASSESSED_ROWS = 5000;

const EMPTY_RESIDUAL: ResidualReport = { amountTokens: 0, explained: 0, accountedFor: 0, unexplained: 0, unexplainedDates: 0, unexplainedColumns: 0, unexplainedSegments: [] };

/** Signs that the document is unlike what this reader was validated on. Each flag is a named rule, not a score. */
export function distributionFlags(document: FinancialDocument): { flags: DistributionFlag[]; unsupportedKind: string | null } {
  const flags: DistributionFlag[] = [];
  const segments = document.pages.flatMap((page) => page.rows.flatMap((row) => row.segments));
  const text = segments.map((segment) => segment.text).join("\n").normalize("NFKC");
  const hard = (code: string) => flags.push({ code, severity: "hard" });
  const soft = (code: string) => flags.push({ code, severity: "soft" });

  // What kind of document: wording of kinds this reader does not handle, however table-like the page is.
  let unsupportedKind: string | null = null;
  for (const { kind, pattern, min } of UNSUPPORTED_KINDS) {
    const distinct = new Set([...text.matchAll(new RegExp(pattern.source, "giu"))].map((match) => match[0].toLowerCase()));
    if (distinct.size >= min && (unsupportedKind === null)) { unsupportedKind = kind; hard(`unsupported_kind:${kind}`); }
  }
  if (document.docType === "unknown") hard("document_type_unknown");
  const [top, second] = document.docTypeCandidates;
  if (document.issues.some((item) => item.code === "doc_type_uncertain" && item.severity === "review") || (top && second && top.type !== second.type && top.score - second.score < 1)) hard("classification_contested");

  // Script and vocabulary.
  const letters = [...text].filter((char) => LETTER.test(char));
  const foreign = letters.filter((char) => !VALIDATED_SCRIPT.test(char)).length;
  if (letters.length >= 20 && foreign / letters.length > 0.3) hard("script_not_validated");
  const words = segments.filter((segment) => /\p{L}{3,}/u.test(segment.text)).length;
  if (words >= 6 && !KNOWN_TERMS.test(text)) hard("terminology_unrecognised");
  if (document.statement && document.statement.header === "inferred") {
    const first = Math.min(...document.statement.transactions.flatMap((record) => record.rows));
    const above = document.pages.flatMap((page) => page.rows).filter((row) => row.id < first).slice(-2);
    if (above.some((row) => row.segments.length >= 3 && row.segments.every((segment) => !/\d/.test(segment.text) && segment.text.length <= 28))) soft("column_headers_not_understood");
  }

  // Recognition quality as the engines themselves report it, and how much had to be repaired.
  if (document.statement) {
    const records = document.statement.transactions;
    const troubled = records.filter((record) => record.amount.edits.length > 0 || record.date.edits.length > 0 || record.issues.some((item) => item.code === "low_confidence" || item.code === "garbled")).length;
    if (records.length >= 4 && troubled / records.length > 0.3) hard("recognition_degraded");
    const incomplete = records.filter((record) => record.amount.value === null || record.date.value === null).length;
    if (records.length >= 4 && incomplete / records.length > 0.3) hard("many_rows_incomplete");
  }
  if (document.issues.some((item) => item.code === "page_uncertain" || item.code === "missing_pages")) hard("pages_uncertain_or_missing");
  if (document.issues.some((item) => item.code === "decimal_ambiguous")) soft("decimal_mark_ambiguous");
  if (document.issues.some((item) => item.code === "date_order_ambiguous")) soft("date_order_ambiguous");
  return { flags, unsupportedKind };
}

function countsOf(decisions: readonly Decision[]): Record<Decision, number> {
  const counts = Object.fromEntries(DECISION_ORDER.map((decision) => [decision, 0])) as Record<Decision, number>;
  for (const decision of decisions) counts[decision] += 1;
  return counts;
}

/** Assess a document H1 has understood. Pure and deterministic; never throws on a well-formed `FinancialDocument`. */
export function assessFinancialDocument(document: FinancialDocument, options: SafetyOptions): DocumentAssessment {
  const policy = options.policy ?? STRICT_POLICY;
  const { flags, unsupportedKind } = distributionFlags(document);
  const reasons: string[] = [];
  const rows = document.statement?.transactions.length ?? 0;
  const budget = { rows, limitReached: rows > MAX_ASSESSED_ROWS, reasons: rows > MAX_ASSESSED_ROWS ? ["row_limit"] : [] as string[] };

  let statementSafety = document.statement && !budget.limitReached ? assessStatement(document, policy, null) : null;
  // Residual evidence is itself a distribution signal: a layout this reader understood leaves little money unexplained.
  if (statementSafety) {
    const { residual } = statementSafety;
    const records = document.statement!.transactions.length;
    if (residual.unexplainedColumns > 0) flags.push({ code: "unexplained_money_column", severity: "hard" });
    if (residual.unexplainedDates >= Math.max(2, Math.ceil(records * 0.2))) flags.push({ code: "unexplained_dates", severity: "hard" });
    if (residual.unexplained >= Math.max(3, Math.ceil(residual.amountTokens * 0.25))) flags.push({ code: "unexplained_amounts", severity: "hard" });
    else if (residual.unexplained > 0) flags.push({ code: "some_unexplained_amounts", severity: "soft" });
  }
  const hardFlags = flags.filter((flag) => flag.severity === "hard");
  const cap: Decision | null = unsupportedKind || document.docType === "unknown" ? "unsupported_document" : budget.limitReached ? "review_required" : policy.enforceDistribution && hardFlags.length > 0 ? "review_required" : null;
  if (cap) reasons.push(...hardFlags.map((flag) => flag.code), ...budget.reasons);
  if (statementSafety && cap) statementSafety = assessStatement(document, policy, cap);
  const receipt = document.receipt && !document.statement ? assessReceipt(document, policy, { today: options.today, party: options.party ?? null }, cap) : null;

  const classification: DimensionAssessment = {
    dimension: "classification", basis: "heuristic",
    grade: document.docType === "unknown" ? "absent" : unsupportedKind ? "contradicted" : flags.some((flag) => flag.code === "classification_contested") ? "weak" : (document.docTypeCandidates[0]?.evidence.some((item) => item.kind === "constraint") ? "established" : "supported"),
    reasons: [document.docType, ...(unsupportedKind ? [`wording_of:${unsupportedKind}`] : [])],
  };
  const distribution: DimensionAssessment = {
    dimension: "distribution", basis: "heuristic", grade: hardFlags.length > 0 ? "weak" : flags.length > 0 ? "supported" : "established",
    reasons: flags.length > 0 ? flags.map((flag) => flag.code) : ["no_unfamiliarity_signal"],
  };
  const dimensions: DimensionAssessment[] = [classification, distribution, ...(statementSafety ? statementSafety.dimensions : [currencyGrade(document)])];

  const transactions = statementSafety?.transactions ?? [];
  const decisions = [...transactions.map((item) => item.decision), ...(receipt ? [receipt.decision] : [])];
  let decision: Decision;
  if (cap === "unsupported_document") decision = "unsupported_document";
  else if (decisions.length === 0) decision = document.statement && budget.limitReached ? "review_required" : "insufficient_evidence";
  else {
    decision = worstDecision(decisions);
    // A document is verified as a whole only if nothing is missing from it, which rows alone cannot show.
    const completeness = statementSafety?.dimensions.find((item) => item.dimension === "completeness");
    if (decision === "verified_candidate" && completeness && completeness.grade !== "established") { decision = "review_required"; reasons.push(`completeness:${completeness.grade}`); }
    if (cap && worstDecision([decision, cap]) !== decision) decision = cap;
  }
  return {
    version: SAFETY_VERSION, decision, dimensions, symmetries: statementSafety?.symmetries ?? [], residual: statementSafety?.residual ?? EMPTY_RESIDUAL, repairs: statementSafety?.repairs ?? [], distribution: flags,
    transactions, receipt, counts: countsOf(decisions), ledgerWriteAuthorized: false, budget, reasons,
  };
}

/** Recognition result in, understanding and assessment out. The assessment never changes the understanding. */
export function analyzeAndAssess(result: OcrResult, analyze: AnalyzeOptions, safety?: Partial<SafetyOptions>): AssessedDocument {
  const document = analyzeFinancialDocument(result, analyze);
  return { document, assessment: assessFinancialDocument(document, { today: analyze.today, ...safety }) };
}

export interface BatchAssessment {
  decision: Decision;
  documents: number;
  counts: Record<Decision, number>;
  /** Transactions that appear in more than one document of the batch (overlapping statements, a receipt and its card line). */
  crossDocumentDuplicates: Array<{ key: string; documents: number[] }>;
  mixedCurrencies: string[];
  ledgerWriteAuthorized: false;
  reasons: string[];
}

/** A batch is as good as its worst document; and it can be wrong in ways no single document shows. */
export function assessBatch(items: readonly AssessedDocument[]): BatchAssessment {
  const seen = new Map<string, Set<number>>();
  const receipts = new Map<string, Set<number>>();
  const currencies = new Set<string>();
  items.forEach(({ document }, index) => {
    if (document.currency.value) currencies.add(document.currency.value);
    for (const record of document.statement?.transactions ?? []) {
      if (record.date.value === null || record.amount.value === null) continue;
      const key = `${document.currency.value ?? "?"}|${record.date.value}|${record.amount.value}|${(record.description.value ?? "").toLowerCase().replace(/\s+/g, " ")}`;
      seen.set(key, (seen.get(key) ?? new Set()).add(index));
    }
    if (document.receipt && document.receipt.total.value !== null && document.receipt.date.value !== null) {
      const key = `${document.currency.value ?? "?"}|${document.receipt.date.value}|${document.receipt.total.value}|${(document.receipt.number.value ?? document.receipt.merchant.value ?? "").toLowerCase()}`;
      receipts.set(key, (receipts.get(key) ?? new Set()).add(index));
    }
  });
  const crossDocumentDuplicates = [...seen, ...receipts].filter(([, where]) => where.size > 1).map(([key, where]) => ({ key, documents: [...where] }));
  const all = items.flatMap(({ assessment }) => [...assessment.transactions.map((item) => item.decision), ...(assessment.receipt ? [assessment.receipt.decision] : [])]);
  const reasons: string[] = [];
  let decision = items.length === 0 ? "insufficient_evidence" as Decision : worstDecision(items.map(({ assessment }) => assessment.decision));
  if (crossDocumentDuplicates.length > 0) { reasons.push(`cross_document_duplicates:${crossDocumentDuplicates.length}`); if (decision === "verified_candidate" || decision === "suggested_correction") decision = "review_required"; }
  if (currencies.size > 1) reasons.push("several_currencies_in_batch");
  return { decision, documents: items.length, counts: countsOf(all), crossDocumentDuplicates, mixedCurrencies: [...currencies].sort(), ledgerWriteAuthorized: false, reasons };
}
