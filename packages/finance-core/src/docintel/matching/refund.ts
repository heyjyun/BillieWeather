import type { CandidateScore, LedgerTransaction, MatchOptions, MatchSuggestion } from "./types";
import { DEFAULT_OPTIONS } from "./types";
import { accountOk, dayNumber, similarityPercent, sortCandidates } from "./util";

/**
 * A credit that mirrors an earlier purchase: opposite sign, equal magnitude, same currency, a later date, the same
 * business. A suggestion that the credit is that purchase's refund; at most `probable` (timing proves nothing), and
 * `ambiguous` when several purchases fit (a refund equal to two purchases).
 */
export function refundSuggestion(
  documentRef: string, creditAbsMinor: number, currency: string, date: string, description: string | null,
  ledger: readonly LedgerTransaction[], options: MatchOptions,
): MatchSuggestion | null {
  const window = options.refundWindowDays ?? DEFAULT_OPTIONS.refundWindowDays;
  const candidates: CandidateScore[] = [];
  for (const tx of ledger) {
    if (tx.pending || tx.amountMinor >= 0 || -tx.amountMinor !== creditAbsMinor || tx.currency !== currency || !accountOk(tx, options)) continue;
    const gap = dayNumber(date) - dayNumber(tx.date);
    if (gap <= 0 || gap > window) continue;
    const overlap = similarityPercent(description, tx.description);
    if (overlap === null || overlap < 80) continue;
    candidates.push({
      transactionIds: [tx.id], amount_equal: true, date_gap_days: -gap, currency_equal: true, description_overlap: overlap, pending: false,
      via_foreign_amount: false, parts: 1, score: 60 + overlap / 5 - Math.min(20, Math.floor(gap / 7)), reasons: ["opposite_sign_equal_magnitude", "original_earlier"],
    });
  }
  if (candidates.length === 0) return null;
  const reasons = candidates.length > 1 ? ["multiple_originals"] : ["single_original"];
  return {
    documentRef, kind: "refund", level: candidates.length > 1 ? "ambiguous" : "probable", candidates: sortCandidates(candidates), reasons,
    autoActionAuthorized: false,
  };
}
