import type { Field } from "../ir";
import type { DocumentAssessment, Decision } from "../safety/types";
import { dayNumber } from "../../receipt/match";
import { merchantSimilarity } from "../../receipt/merchant";
import type { CandidateScore, LedgerTransaction, MatchLevel, MatchOptions, PrintedConversion } from "./types";

export { dayNumber, merchantSimilarity };

const RANK: Record<MatchLevel, number> = { exact: 0, probable: 1, ambiguous: 2, none: 3 };

/** The weaker of two levels (`none` is weakest). */
export const weaker = (a: MatchLevel, b: MatchLevel): MatchLevel => (RANK[a] >= RANK[b] ? a : b);
/** `exact` becomes `probable`; every other level is unchanged. */
export const atMostProbable = (level: MatchLevel): MatchLevel => weaker(level, "probable");
export const levelRank = (level: MatchLevel) => RANK[level];

export const compareIds = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
export const compareRefs = compareIds;

export function sortCandidates(candidates: CandidateScore[]): CandidateScore[] {
  return [...candidates].sort((a, b) => b.score - a.score || Math.abs(a.date_gap_days) - Math.abs(b.date_gap_days)
    || compareIds(a.transactionIds.join(","), b.transactionIds.join(",")));
}

export const similarityPercent = (a: string | null | undefined, b: string | null | undefined): number | null => {
  const value = merchantSimilarity(a, b);
  return value === null ? null : Math.round(value * 100);
};

// ------------------------------------------------------------------ gates from the H2 assessment and field status

export interface Gate {
  /** Set: no suggestion at all, with this reason. */
  skip: string | null;
  /** True: the level may not exceed `probable`. */
  capped: boolean;
  reasons: string[];
}

const BLOCKING: ReadonlySet<Decision> = new Set<Decision>(["conflicting_evidence", "insufficient_evidence", "rejected", "unsupported_document"]);

/** Gate for fields read without an H2 assessment: a field that is not plainly read caps the level or blocks it. */
export function fieldGate(fields: ReadonlyArray<Field<unknown>>): Gate {
  const gate: Gate = { skip: null, capped: false, reasons: [] };
  for (const field of fields) {
    if (field.value === null || field.status === "missing") gate.skip ??= "field_missing";
    else if (field.status === "conflict") gate.skip ??= "field_conflict";
    else if (field.status === "ambiguous" || field.status === "repaired" || field.edits.length > 0) {
      gate.capped = true;
      if (!gate.reasons.includes("field_not_plainly_read")) gate.reasons.push("field_not_plainly_read");
    }
  }
  return gate;
}

/** Gate from H2 decisions: only `verified_candidate` fields may reach `exact`; a blocked amount yields no suggestion. */
export function assessmentGate(decision: Decision | undefined, amountDecision: Decision | undefined, documentDecision: Decision | undefined): Gate {
  const gate: Gate = { skip: null, capped: false, reasons: [] };
  if (documentDecision === "rejected" || documentDecision === "unsupported_document") gate.skip = `document_${documentDecision}`;
  else if (amountDecision && BLOCKING.has(amountDecision)) gate.skip = `amount_${amountDecision}`;
  else if (decision === undefined) { gate.capped = true; gate.reasons.push("assessment_missing_for_record"); }
  else if (decision !== "verified_candidate") { gate.capped = true; gate.reasons.push(`assessment_${decision}`); }
  return gate;
}

export function mergeGates(...gates: Gate[]): Gate {
  return {
    skip: gates.find((gate) => gate.skip)?.skip ?? null,
    capped: gates.some((gate) => gate.capped),
    reasons: [...new Set(gates.flatMap((gate) => gate.reasons))],
  };
}

export const amountDecisionOf = (fields: ReadonlyArray<{ field: string; decision: Decision }> | undefined): Decision | undefined =>
  fields?.find((field) => field.field === "amount" || field.field === "total")?.decision;

export function currencyOf(document: { currency: Field<string> }, record?: { currency?: Field<string> }): string | null {
  return record?.currency?.value ?? document.currency.value ?? null;
}

// ------------------------------------------------------------------ amount forms and ledger adaptation

export interface AmountForm { amount: number; currency: string; printed: boolean }

/** The amount as the document prints it, plus its printed conversion when the document prints both. Never a computed rate. */
export function amountForms(ref: string, amount: number, currency: string, printed: readonly PrintedConversion[] | undefined): AmountForm[] {
  const forms: AmountForm[] = [{ amount, currency, printed: false }];
  const sign = amount < 0 ? -1 : 1;
  for (const conversion of printed ?? []) {
    if (conversion.documentRef !== ref) continue;
    if (Math.abs(amount) === conversion.amountMinor && currency === conversion.currency) forms.push({ amount: sign * conversion.settlementAmountMinor, currency: conversion.settlementCurrency, printed: true });
    else if (Math.abs(amount) === conversion.settlementAmountMinor && currency === conversion.settlementCurrency) forms.push({ amount: sign * conversion.amountMinor, currency: conversion.currency, printed: true });
  }
  return forms;
}

export interface Adapted { tx: LedgerTransaction; amountMinor: number; currency: string; viaForeign: boolean }

/** The ledger transaction in the form's currency: its own, or its printed foreign amount. Otherwise null. */
export function adapt(tx: LedgerTransaction, currency: string): Adapted | null {
  if (tx.currency === currency) return { tx, amountMinor: tx.amountMinor, currency, viaForeign: false };
  if (tx.foreignCurrency === currency && tx.foreignAmountMinor !== undefined && tx.foreignAmountMinor !== null) {
    const sign = tx.amountMinor < 0 ? -1 : 1;
    return { tx, amountMinor: sign * Math.abs(tx.foreignAmountMinor), currency, viaForeign: true };
  }
  return null;
}

export const accountOk = (tx: LedgerTransaction, options: MatchOptions) => !options.accountId || !tx.accountId || tx.accountId === options.accountId;

// ------------------------------------------------------------------ pending vs posted

/**
 * A pending transaction that has a posted twin (same account, currency and amount, posted 0..7 days later, compatible
 * description) is the same payment seen earlier: it is set aside and the posted one is matched. One twin per posted entry.
 * Returns the ledger without the superseded entries and which pending ids each posted id replaced.
 */
export function supersedePending(ledger: readonly LedgerTransaction[]): { ledger: LedgerTransaction[]; replaced: Map<string, string[]> } {
  const sorted = [...ledger].sort((a, b) => a.date.localeCompare(b.date) || compareIds(a.id, b.id));
  const pending = sorted.filter((tx) => tx.pending);
  const dropped = new Set<string>();
  const replaced = new Map<string, string[]>();
  for (const posted of sorted.filter((tx) => !tx.pending)) {
    const twin = pending.find((p) => !dropped.has(p.id) && p.amountMinor === posted.amountMinor && p.currency === posted.currency
      && (p.accountId ?? "") === (posted.accountId ?? "")
      && dayNumber(posted.date) - dayNumber(p.date) >= 0 && dayNumber(posted.date) - dayNumber(p.date) <= 7
      && (similarityMaybe(p.description, posted.description)));
    if (!twin) continue;
    dropped.add(twin.id);
    replaced.set(posted.id, [...(replaced.get(posted.id) ?? []), twin.id]);
  }
  return { ledger: ledger.filter((tx) => !dropped.has(tx.id)), replaced };
}

function similarityMaybe(a: string | undefined, b: string | undefined): boolean {
  const value = merchantSimilarity(a, b);
  return value === null || value >= 0.5;
}

// ------------------------------------------------------------------ assessment lookups

export const transactionAssessment = (assessment: DocumentAssessment | null, id: string) => assessment?.transactions.find((entry) => entry.id === id);
