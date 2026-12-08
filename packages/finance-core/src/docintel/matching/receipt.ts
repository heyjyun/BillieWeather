import type { FinancialDocument } from "../ir";
import type { DocumentAssessment } from "../safety/types";
import { matchReceipt, POSTING_WINDOW, type MatchCandidate, type MatchProposal } from "../../receipt/match";
import type { CandidateScore, LedgerTransaction, MatchLevel, MatchOptions, MatchSuggestion, SkippedRef } from "./types";
import {
  accountOk, adapt, amountDecisionOf, amountForms, assessmentGate, atMostProbable, currencyOf, dayNumber, fieldGate, levelRank, mergeGates,
  similarityPercent, sortCandidates, weaker, type Gate,
} from "./util";
import { refundSuggestion } from "./refund";

/** Receipt -> transaction. Delegates to the existing `matchReceipt` (the one shared with Rails) and adapts its types. */
export function matchReceiptDocument(
  document: FinancialDocument, assessment: DocumentAssessment | null, ledger: readonly LedgerTransaction[], options: MatchOptions,
  replaced: ReadonlyMap<string, string[]>,
): { suggestions: MatchSuggestion[]; skipped: SkippedRef[] } {
  const ref = options.documentRef ?? "document";
  const receipt = document.receipt;
  const skip = (reason: string) => ({ suggestions: [], skipped: [{ documentRef: ref, reason }] });
  if (!receipt) return skip("no_receipt_understanding");

  const base = fieldGate([receipt.total, receipt.date]);
  const gate: Gate = assessment
    ? mergeGates({ skip: base.skip, capped: false, reasons: [] }, assessmentGate(assessment.receipt?.decision, amountDecisionOf(assessment.receipt?.fields), assessment.decision))
    : base;
  if (gate.skip) return skip(gate.skip);
  const currency = currencyOf(document);
  if (currency === null) return skip("currency_unknown");
  const total = receipt.total.value as number;
  const date = receipt.date.value as string;
  const refund = total < 0;
  const abs = Math.abs(total);
  const merchant = receipt.merchant.value;

  const eligible = ledger.filter((tx) => accountOk(tx, options));
  const proposals: Array<MatchProposal & { via: boolean; pending: boolean; form: number }> = [];
  const forms = amountForms(ref, abs, currency, options.printedConversions);
  forms.forEach((form, formIndex) => {
    const adapted = eligible.map((tx) => adapt(tx, form.currency)).filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    const candidates: MatchCandidate[] = adapted.map((entry) => ({
      id: entry.tx.id, amountMinor: entry.amountMinor, currency: entry.currency, date: entry.tx.date, description: entry.tx.description ?? "",
      kind: entry.amountMinor < 0 ? "expense" : "income",
    }));
    const viaOf = new Map(adapted.map((entry) => [entry.tx.id, entry.viaForeign]));
    const result = matchReceipt({
      amountMinor: form.amount < 0 ? -form.amount : form.amount, direction: refund ? "refund" : "purchase", currency: form.currency, date, merchant,
      receiptNumber: null, tipMinor: receipt.tip.value, confident: !gate.capped,
    }, candidates);
    for (const proposal of result.proposals) {
      const through = form.printed || proposal.ids.some((id) => viaOf.get(String(id)));
      // Across currencies only an equal printed amount counts: no tip tolerance, no splits.
      if (through && !proposal.reasons.includes("amount_equal")) continue;
      proposals.push({
        ...proposal, via: form.printed || proposal.ids.some((id) => viaOf.get(String(id))), pending: proposal.ids.some((id) => eligible.find((tx) => tx.id === String(id))?.pending === true),
        form: formIndex,
      });
    }
  });

  // Strong proposals pointing at different transactions (across forms) are a tie, as inside one matchReceipt call.
  const strongKeys = new Set(proposals.filter((p) => p.level === "exact" || p.level === "probable").map((p) => p.ids.join(",")));
  if (strongKeys.size >= 2) for (const proposal of proposals) if (proposal.level === "exact" || proposal.level === "probable") proposal.level = "ambiguous";

  proposals.sort((a, b) => levelRank(a.level) - levelRank(b.level) || b.score - a.score || Math.abs(a.dayOffset) - Math.abs(b.dayOffset) || a.ids.join(",").localeCompare(b.ids.join(","), "en", { numeric: true }));
  const best = proposals[0] ?? null;
  const reasons = [...gate.reasons];
  for (const [postedId, pendingIds] of replaced) if (best?.ids.map(String).includes(postedId) && pendingIds.length) reasons.push("pending_superseded_by_posted");

  const toCandidate = (proposal: (typeof proposals)[number]): CandidateScore => {
    const txs = proposal.ids.map((id) => eligible.find((tx) => tx.id === String(id)) as LedgerTransaction);
    return {
      transactionIds: txs.map((tx) => tx.id), amount_equal: proposal.reasons.includes("amount_equal") || proposal.reasons.includes("split_payment"),
      date_gap_days: proposal.dayOffset, currency_equal: !proposal.via, description_overlap: similarityPercent(merchant, txs[0]?.description),
      pending: proposal.pending, via_foreign_amount: proposal.via, parts: txs.length, score: proposal.score, reasons: [...proposal.reasons],
    };
  };
  const kind = "receipt_payment" as const;
  const out: MatchSuggestion[] = [];
  if (!best) {
    const differing = eligible.some((tx) => tx.currency !== currency && Math.abs(tx.amountMinor) === abs && Math.abs(dayNumber(tx.date) - dayNumber(date)) <= POSTING_WINDOW.after);
    out.push({ documentRef: ref, kind, level: "none", candidates: [], reasons: [...reasons, differing ? "currency_differs_no_printed_conversion" : "no_candidate_in_window"], autoActionAuthorized: false });
  } else {
    let level: MatchLevel = best.level;
    if (gate.capped) level = atMostProbable(level);
    if (best.pending) { level = atMostProbable(level); reasons.push("pending_match_capped"); }
    if (best.via) { level = atMostProbable(level); reasons.push("matched_through_printed_foreign_amount"); }
    out.push({ documentRef: ref, kind, level: weaker(level, best.level), candidates: sortCandidates(proposals.map(toCandidate)), reasons, autoActionAuthorized: false });
  }
  if (refund) {
    const link = refundSuggestion(ref, abs, currency, date, merchant, ledger, options);
    if (link) out.push(link);
  }
  return { suggestions: out, skipped: [] };
}
