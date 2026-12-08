import type { FinancialDocument, TransactionRecord } from "../ir";
import type { DocumentAssessment } from "../safety/types";
import type { CandidateScore, LedgerTransaction, MatchKind, MatchLevel, MatchOptions, MatchSuggestion, SkippedRef } from "./types";
import { DEFAULT_OPTIONS } from "./types";
import { refundSuggestion } from "./refund";
import {
  accountOk, adapt, amountDecisionOf, amountForms, assessmentGate, atMostProbable, currencyOf, dayNumber, fieldGate, mergeGates, merchantSimilarity,
  similarityPercent, sortCandidates, transactionAssessment, type Gate,
} from "./util";

interface Edge { tx: number; gap: number; overlap: number | null; via: boolean }
interface Row {
  ref: string; amount: number; currency: string; dates: string[]; description: string | null; gate: Gate; edges: Edge[];
  weakDescriptionSeen: boolean; foreignCurrencySeen: boolean;
}

const STRONG = 80;
const WEAK = 30;

/**
 * Statement rows <-> ledger. Rows and the ledger entries that could be them (equal amount and currency, a date within the
 * window, a description that is not clearly another business) form connected groups. Inside a group:
 *   one row, one entry                  already_recorded (exact only when the description agrees)
 *   equal counts, descriptions separate already_recorded, exact; equal counts, only the dates separate: probable
 *   one row, identical entries          possible_duplicate (ambiguous; never merged)
 *   anything else                       statement_row, ambiguous
 *   a row with no entry                 missing_in_ledger, level none (a prompt to review, never a creation)
 */
export function matchStatementDocument(
  document: FinancialDocument, assessment: DocumentAssessment | null, ledger: readonly LedgerTransaction[], options: MatchOptions,
  replaced: ReadonlyMap<string, string[]>,
): { suggestions: MatchSuggestion[]; skipped: SkippedRef[] } {
  const statement = document.statement;
  if (!statement) return { suggestions: [], skipped: [{ documentRef: options.documentRef ?? "document", reason: "no_statement_understanding" }] };
  const window = options.statementWindowDays ?? DEFAULT_OPTIONS.statementWindowDays;
  const skipped: SkippedRef[] = [];
  const rows: Row[] = [];
  const documentSkip = assessment && (assessment.decision === "rejected" || assessment.decision === "unsupported_document") ? `document_${assessment.decision}` : null;

  for (const record of statement.transactions as TransactionRecord[]) {
    if (documentSkip) { skipped.push({ documentRef: record.id, reason: documentSkip }); continue; }
    const dateField = record.date.value !== null ? record.date : record.postingDate;
    const base = fieldGate([record.amount, dateField]);
    const ta = transactionAssessment(assessment, record.id);
    const gate = assessment ? mergeGates({ skip: base.skip, capped: false, reasons: [] }, assessmentGate(ta?.decision, amountDecisionOf(ta?.fields), undefined)) : base;
    if (gate.skip) { skipped.push({ documentRef: record.id, reason: gate.skip }); continue; }
    const currency = currencyOf(document, record);
    if (currency === null) { skipped.push({ documentRef: record.id, reason: "currency_unknown" }); continue; }
    const dates = [record.date.value, record.postingDate.value].filter((value): value is string => value !== null);
    rows.push({
      ref: record.id, amount: record.amount.value as number, currency, dates, description: record.description.value, gate, edges: [],
      weakDescriptionSeen: false, foreignCurrencySeen: false,
    });
  }

  // Candidate entries per row.
  rows.forEach((row) => {
    const forms = amountForms(row.ref, row.amount, row.currency, options.printedConversions);
    ledger.forEach((tx, index) => {
      if (!accountOk(tx, options)) return;
      const gap = Math.min(...row.dates.map((date) => Math.abs(dayNumber(tx.date) - dayNumber(date))));
      if (gap > window) return;
      let edge: Edge | null = null;
      for (const form of forms) {
        const adapted = adapt(tx, form.currency);
        if (!adapted || adapted.amountMinor !== form.amount) continue;
        edge = { tx: index, gap, overlap: similarityPercent(row.description, tx.description), via: form.printed || adapted.viaForeign };
        break;
      }
      if (!edge) {
        if (tx.currency !== row.currency && Math.abs(tx.amountMinor) === Math.abs(row.amount)) row.foreignCurrencySeen = true;
        return;
      }
      if (edge.overlap !== null && edge.overlap < WEAK) { row.weakDescriptionSeen = true; return; }
      row.edges.push(edge);
    });
  });

  // Connected groups of rows and entries.
  const parent = rows.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a: number, b: number) => { parent[find(a)] = find(b); };
  const firstRowOfTx = new Map<number, number>();
  rows.forEach((row, r) => row.edges.forEach((edge) => {
    const seen = firstRowOfTx.get(edge.tx);
    if (seen === undefined) firstRowOfTx.set(edge.tx, r); else union(seen, r);
  }));
  const groups = new Map<number, number[]>();
  rows.forEach((_, r) => { const root = find(r); groups.set(root, [...(groups.get(root) ?? []), r]); });

  const suggestions: MatchSuggestion[] = [];
  const candidateOf = (row: Row, edge: Edge, extra: string[] = []): CandidateScore => {
    const tx = ledger[edge.tx];
    return {
      transactionIds: [tx.id], amount_equal: true, date_gap_days: dayNumber(tx.date) - dayNumber(row.dates[0]), currency_equal: !edge.via,
      description_overlap: edge.overlap, pending: tx.pending === true, via_foreign_amount: edge.via,
      parts: 1, score: 50 + (edge.overlap ?? 0) / 4 - 5 * edge.gap, reasons: [...extra],
    };
  };
  const push = (row: Row, kind: MatchKind, level: MatchLevel, chosen: Edge[], reasons: string[], candidateReasons: string[] = []) => {
    let final = level;
    const out = [...reasons, ...row.gate.reasons];
    if (row.gate.capped) final = atMostProbable(final);
    if (level !== "none" && level !== "ambiguous" && chosen.some((edge) => ledger[edge.tx].pending)) { final = atMostProbable(final); out.push("pending_match_capped"); }
    if (level !== "none" && level !== "ambiguous" && chosen.some((edge) => edge.via)) { final = atMostProbable(final); out.push("matched_through_printed_foreign_amount"); }
    for (const edge of chosen) if (replaced.get(ledger[edge.tx].id)?.length) out.push("pending_superseded_by_posted");
    suggestions.push({ documentRef: row.ref, kind, level: final, candidates: sortCandidates(chosen.map((edge) => candidateOf(row, edge, candidateReasons))), reasons: [...new Set(out)], autoActionAuthorized: false });
  };

  for (const members of groups.values()) {
    const groupRows = members.map((r) => rows[r]);
    const txIndexes = [...new Set(groupRows.flatMap((row) => row.edges.map((edge) => edge.tx)))].sort((a, b) => a - b);
    if (txIndexes.length === 0) {
      for (const row of groupRows) {
        const reason = row.foreignCurrencySeen ? "currency_differs_no_printed_conversion"
          : row.weakDescriptionSeen ? "same_amount_different_description_in_ledger" : "no_ledger_transaction_with_equal_amount_in_window";
        push(row, "missing_in_ledger", "none", [], [reason]);
      }
      continue;
    }
    const edgeOf = (row: Row, tx: number) => row.edges.find((edge) => edge.tx === tx);
    if (groupRows.length === 1 && txIndexes.length >= 2 && identicalEntries(txIndexes.map((i) => ledger[i]))) {
      push(groupRows[0], "possible_duplicate", "ambiguous", groupRows[0].edges, ["identical_ledger_entries_for_one_row"]);
      continue;
    }
    if (groupRows.length === txIndexes.length) {
      const bijection = (test: (edge: Edge) => boolean): Map<Row, Edge> | null => {
        const chosen = new Map<Row, Edge>();
        const used = new Set<number>();
        for (const row of groupRows) {
          const fits = row.edges.filter(test);
          if (fits.length !== 1 || used.has(fits[0].tx)) return null;
          used.add(fits[0].tx);
          chosen.set(row, fits[0]);
        }
        // Every entry must also have exactly one fitting row.
        for (const tx of txIndexes) if (groupRows.filter((row) => row.edges.some((edge) => edge.tx === tx && test(edge))).length !== 1) return null;
        return chosen;
      };
      const strong = bijection((edge) => edge.overlap !== null && edge.overlap >= STRONG);
      if (strong) { for (const [row, edge] of strong) push(row, "already_recorded", "exact", [edge], ["descriptions_separate_rows"]); continue; }
      const byDate = bijection((edge) => edge.gap === 0);
      if (byDate) { for (const [row, edge] of byDate) push(row, "already_recorded", "probable", [edge], ["dates_separate_rows_descriptions_do_not"]); continue; }
      if (groupRows.length === 1) { const edge = edgeOf(groupRows[0], txIndexes[0]) as Edge; push(groupRows[0], "already_recorded", "probable", [edge], ["description_not_corroborated"]); continue; }
    }
    for (const row of groupRows) {
      push(row, "statement_row", "ambiguous", row.edges, [groupRows.length === txIndexes.length ? "rows_not_separable" : "row_and_entry_counts_differ"]);
    }
  }

  // Credits that mirror an earlier purchase.
  for (const row of rows) {
    if (row.amount <= 0 || row.dates.length === 0) continue;
    const link = refundSuggestion(row.ref, row.amount, row.currency, row.dates[0], row.description, ledger, options);
    if (link) suggestions.push(link);
  }
  return { suggestions, skipped };
}

/** Same account, date, amount and currency, and descriptions that name one business (or are equal). */
function identicalEntries(txs: readonly LedgerTransaction[]): boolean {
  const first = txs[0];
  return txs.every((tx) => tx.date === first.date && tx.amountMinor === first.amountMinor && tx.currency === first.currency
    && (tx.accountId ?? "") === (first.accountId ?? "") && !tx.pending === !first.pending
    && (tx.description === first.description || (merchantSimilarity(tx.description, first.description) ?? 0) >= 0.8));
}
