// Bounded search for the single change that would make a failing identity hold.
//
// A span of the balance chain fails by a known difference d. This file lists every single edit that removes d:
//
//   sign_flip             one amount with the opposite sign                        (-2a = d)
//   alternative_reading   another reading of one amount's printed text             (a' - a = d)
//   remove_duplicate      one row that also appears identically elsewhere, removed (-a = d)
//   missing_row           an amount printed in the span that no row uses, added    (m = d)
//
// The search is linear in the span (no combinations of edits: two edits can explain any difference, so a pair proves
// nothing). A proposal is made only when exactly one edit fits; when it also has support that is not arithmetic (a CR
// marker beside the figure, the reading being one of the text's own readings, the twin row, the unused token), it is
// offered as a suggested correction, otherwise as something to look at. Two or more fitting edits are reported as
// ambiguous and nothing is proposed. The document itself is never changed here.

import type { FinancialDocument, Segment } from "../ir";
import { amountReadings, type AmountContext } from "../lexical";
import { INFLOW, OUTFLOW } from "./lexicon";

export interface CorrectionCandidate {
  kind: "sign_flip" | "alternative_reading" | "remove_duplicate" | "missing_row";
  /** The transaction the edit applies to; null for a row that is not there. */
  transaction: string | null;
  fromMinor: number | null;
  toMinor: number | null;
  /** Evidence for this edit that does not come from the arithmetic. Empty: the sum is its only ground. */
  support: string[];
}

export interface SpanRepair {
  /** Index of the first transaction in the failing span, and how many it holds. */
  from: number;
  span: number;
  /** What must be added to the span's amounts for the identity to hold, in minor units. */
  differenceMinor: number;
  candidates: CorrectionCandidate[];
  outcome: "suggested_correction" | "review_required" | "conflicting_evidence" | "insufficient_evidence";
  reasons: string[];
}

export interface BrokenSpan { from: number; span: number; differenceMinor: number }

const CREDIT_MARK = /(?<![A-Za-z])CR(?![A-Za-z])|\+\s*\d|\d\s*\+/;
const DEBIT_MARK = /(?<![A-Za-z])DR(?![A-Za-z])|-\s*\d|\d\s*-|\(\s*\d[\d.,\s]*\)/;
export const MAX_REPAIR_SPAN = 400;

export function repairSpans(document: FinancialDocument, broken: readonly BrokenSpan[], unexplained: readonly Segment[], rowOfSegment: (segment: number) => number | undefined): SpanRepair[] {
  const statement = document.statement;
  if (!statement) return [];
  const records = statement.transactions;
  const context: AmountContext = { decimal: document.decimal, exponent: document.exponent };
  const keyOf = (index: number) => `${records[index].date.value}|${records[index].amount.value}|${(records[index].description.value ?? "").toLowerCase()}`;
  const count = new Map<string, number>();
  records.forEach((_, index) => count.set(keyOf(index), (count.get(keyOf(index)) ?? 0) + 1));

  return broken.map(({ from, span, differenceMinor: difference }) => {
    const candidates: CorrectionCandidate[] = [];
    if (difference === 0 || span > MAX_REPAIR_SPAN) return { from, span, differenceMinor: difference, candidates, outcome: "insufficient_evidence" as const, reasons: [span > MAX_REPAIR_SPAN ? "span_over_search_budget" : "no_difference"] };
    const rowIds = new Set<number>();
    for (let index = from; index < from + span; index += 1) {
      const record = records[index];
      for (const id of record.rows) rowIds.add(id);
      const amount = record.amount.value;
      if (amount === null) continue;
      const printed = record.amount.provenance.map((item) => item.text).join(" ").normalize("NFKC");
      const description = record.description.value ?? "";
      if (amount !== 0 && -2 * amount === difference) {
        const support: string[] = [];
        const toPositive = amount < 0;
        if ((toPositive ? CREDIT_MARK : DEBIT_MARK).test(printed)) support.push(toPositive ? "credit_marker_beside_amount" : "debit_marker_beside_amount");
        const [inflow, outflow] = [INFLOW.test(description), OUTFLOW.test(description)];
        if (inflow !== outflow && inflow === toPositive) support.push("description_names_this_direction");
        candidates.push({ kind: "sign_flip", transaction: record.id, fromMinor: amount, toMinor: -amount, support });
      }
      for (const alternative of record.amount.alternatives) {
        if (alternative.value - amount !== difference || alternative.value === -amount) continue;
        candidates.push({ kind: "alternative_reading", transaction: record.id, fromMinor: amount, toMinor: alternative.value, support: alternative.cost <= 1 ? ["reading_of_the_printed_text", ...alternative.edits.map((edit) => `edit:${edit}`)] : [] });
      }
      if (-amount === difference && ((count.get(keyOf(index)) ?? 0) > 1 || record.issues.some((item) => item.code === "duplicate_row"))) {
        // Of identical rows only one candidate is listed: which twin is removed makes no difference to the result.
        if (!candidates.some((item) => item.kind === "remove_duplicate" && item.fromMinor === amount)) candidates.push({ kind: "remove_duplicate", transaction: record.id, fromMinor: amount, toMinor: null, support: ["identical_row_in_document"] });
      }
    }
    for (const segment of unexplained) {
      const row = rowOfSegment(segment.id);
      if (row === undefined || !rowIds.has(row)) continue;
      const reading = amountReadings(segment.text.normalize("NFKC"), context).find((item) => item.cost === 0);
      if (reading && Math.abs(reading.minor) === Math.abs(difference)) candidates.push({ kind: "missing_row", transaction: null, fromMinor: null, toMinor: difference, support: ["unused_amount_printed_in_span"] });
    }
    if (candidates.length === 0) return { from, span, differenceMinor: difference, candidates, outcome: "insufficient_evidence" as const, reasons: ["no_single_edit_explains_the_difference"] };
    if (candidates.length > 1) return { from, span, differenceMinor: difference, candidates, outcome: "conflicting_evidence" as const, reasons: [`several_single_edits_fit:${candidates.length}`] };
    const only = candidates[0];
    return only.support.length > 0
      ? { from, span, differenceMinor: difference, candidates, outcome: "suggested_correction" as const, reasons: ["one_edit_fits", ...only.support] }
      : { from, span, differenceMinor: difference, candidates, outcome: "review_required" as const, reasons: ["one_edit_fits_on_arithmetic_alone"] };
  });
}
