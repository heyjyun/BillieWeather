import type { FinancialDocument } from "../ir";
import type { DocumentAssessment } from "../safety/types";
import type { CandidateScore, LedgerTransaction, MatchOptions, MatchSuggestion, SkippedRef } from "./types";
import { DEFAULT_OPTIONS } from "./types";
import {
  accountOk, adapt, amountDecisionOf, amountForms, assessmentGate, atMostProbable, compareIds, currencyOf, dayNumber, fieldGate, mergeGates,
  merchantSimilarity, similarityPercent, sortCandidates, type Gate,
} from "./util";

/**
 * Invoice -> payment(s). One payment or an instalment set (bounded subset sum over the payments in the window).
 * One fitting subset of one payment at the same business may be `exact`; instalment sets are at most `probable`;
 * more than one fitting subset is `ambiguous`. A truncated candidate list caps the level.
 */
export function matchInvoiceDocument(
  document: FinancialDocument, assessment: DocumentAssessment | null, ledger: readonly LedgerTransaction[], options: MatchOptions,
  replaced: ReadonlyMap<string, string[]>,
): { suggestions: MatchSuggestion[]; skipped: SkippedRef[] } {
  const ref = options.documentRef ?? "document";
  const receipt = document.receipt;
  const skip = (reason: string) => ({ suggestions: [], skipped: [{ documentRef: ref, reason }] });
  if (!receipt) return skip("no_invoice_understanding");
  const base = fieldGate([receipt.total, receipt.date]);
  const gate: Gate = assessment
    ? mergeGates({ skip: base.skip, capped: false, reasons: [] }, assessmentGate(assessment.receipt?.decision, amountDecisionOf(assessment.receipt?.fields), assessment.decision))
    : base;
  if (gate.skip) return skip(gate.skip);
  const currency = currencyOf(document);
  if (currency === null) return skip("currency_unknown");
  const total = receipt.total.value as number;
  if (total <= 0) return skip("invoice_total_not_positive");
  const date = receipt.date.value as string;
  const due = receipt.dueDate.value;
  const merchant = receipt.merchant.value;
  const maxParts = options.maxParts ?? DEFAULT_OPTIONS.maxParts;
  const maxCandidates = options.maxCandidates ?? DEFAULT_OPTIONS.maxCandidates;
  const windowEnd = Math.max(dayNumber(date), due ? dayNumber(due) : 0) + (options.invoiceWindowDays ?? DEFAULT_OPTIONS.invoiceWindowDays);

  const reasons = [...gate.reasons];
  if (merchant === null) reasons.push("merchant_unknown");
  const forms = amountForms(ref, total, currency, options.printedConversions);
  const out: Array<{ ids: string[]; txs: LedgerTransaction[]; via: boolean; form: number }> = [];
  let truncated = false;
  forms.forEach((form, formIndex) => {
    let pool = ledger.filter((tx) => accountOk(tx, options) && tx.amountMinor < 0 && dayNumber(tx.date) >= dayNumber(date) - 1 && dayNumber(tx.date) <= windowEnd)
      .map((tx) => ({ tx, adapted: adapt(tx, form.currency) }))
      .filter((entry): entry is { tx: LedgerTransaction; adapted: NonNullable<ReturnType<typeof adapt>> } => entry.adapted !== null && -entry.adapted.amountMinor <= form.amount)
      .filter((entry) => merchant === null || (merchantSimilarity(merchant, entry.tx.description) ?? 0) >= 0.8);
    pool.sort((a, b) => (merchantSimilarity(merchant, b.tx.description) ?? 0) - (merchantSimilarity(merchant, a.tx.description) ?? 0)
      || a.tx.date.localeCompare(b.tx.date) || compareIds(a.tx.id, b.tx.id));
    if (pool.length > maxCandidates) { truncated = true; pool = pool.slice(0, maxCandidates); }
    const amounts = pool.map((entry) => -entry.adapted.amountMinor);
    const walk = (start: number, chosen: number[], sum: number) => {
      if (sum === form.amount && chosen.length > 0) {
        const entries = chosen.map((index) => pool[index]);
        out.push({ ids: entries.map((entry) => entry.tx.id).sort(compareIds), txs: entries.map((entry) => entry.tx), via: form.printed || entries.some((entry) => entry.adapted.viaForeign), form: formIndex });
        return;
      }
      if (chosen.length >= maxParts) return;
      for (let i = start; i < pool.length; i += 1) {
        if (sum + amounts[i] > form.amount) continue;
        walk(i + 1, [...chosen, i], sum + amounts[i]);
      }
    };
    walk(0, [], 0);
  });
  if (truncated) reasons.push("candidate_cap_reached");

  const seen = new Set<string>();
  const subsets = out.filter((entry) => { const key = entry.ids.join(","); if (seen.has(key)) return false; seen.add(key); return true; });
  if (subsets.length === 0) {
    const differing = ledger.some((tx) => tx.currency !== currency && tx.amountMinor < 0 && Math.abs(tx.amountMinor) === total);
    return { suggestions: [{ documentRef: ref, kind: "invoice_payment", level: "none", candidates: [], reasons: [...reasons, differing ? "currency_differs_no_printed_conversion" : "no_payment_set_fits"], autoActionAuthorized: false }], skipped: [] };
  }

  const candidates: CandidateScore[] = subsets.map((subset) => {
    const gap = Math.min(...subset.txs.map((tx) => dayNumber(tx.date) - dayNumber(date)));
    const overlap = merchant === null ? null : Math.min(...subset.txs.map((tx) => similarityPercent(merchant, tx.description) ?? 0));
    return {
      transactionIds: subset.ids, amount_equal: true, date_gap_days: gap, currency_equal: !subset.via, description_overlap: overlap,
      pending: subset.txs.some((tx) => tx.pending === true), via_foreign_amount: subset.via, parts: subset.txs.length,
      score: 50 + (overlap ?? 0) / 4 - 10 * (subset.txs.length - 1) - Math.min(20, Math.max(0, gap)), reasons: subset.txs.length > 1 ? ["instalments_sum_to_total"] : ["single_payment_equal"],
    };
  });
  let level: MatchSuggestion["level"];
  if (subsets.length > 1) { level = "ambiguous"; reasons.push("multiple_payment_sets_fit"); }
  else {
    const only = candidates[0];
    const sameBusiness = only.description_overlap !== null && only.description_overlap >= 80;
    const near = only.date_gap_days >= 0 && only.date_gap_days <= 14;
    level = only.parts === 1 && sameBusiness && near ? "exact" : "probable";
    if (only.parts > 1) reasons.push("instalment_set_at_most_probable");
  }
  if (gate.capped || truncated || candidates.some((c) => c.pending || c.via_foreign_amount)) level = atMostProbable(level);
  if (candidates.some((c) => c.pending)) reasons.push("pending_match_capped");
  for (const [postedId, pendingIds] of replaced) if (subsets.some((s) => s.ids.includes(postedId)) && pendingIds.length) reasons.push("pending_superseded_by_posted");
  return { suggestions: [{ documentRef: ref, kind: "invoice_payment", level, candidates: sortCandidates(candidates), reasons: [...new Set(reasons)], autoActionAuthorized: false }], skipped: [] };
}
