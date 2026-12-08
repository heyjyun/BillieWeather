// OCR Stage H8: document <-> ledger matching. Pure, deterministic, suggestions only (`autoActionAuthorized: false`).
import type { FinancialDocument } from "../ir";
import type { DocumentAssessment } from "../safety/types";
import { matchInvoiceDocument } from "./invoice";
import { matchReceiptDocument } from "./receipt";
import { matchStatementDocument } from "./statement";
import type { LedgerTransaction, MatchOptions, MatchOutcome, MatchSuggestion } from "./types";
import { compareRefs, supersedePending } from "./util";

export * from "./types";
export { supersedePending } from "./util";

/**
 * Suggests which ledger transactions a document corresponds to. Never attaches, creates, merges or deletes: the result
 * is data for a person to review. `assessment` is the H2 assessment of the same document (or null: only the fields'
 * own status is consulted).
 */
export function matchDocument(
  document: FinancialDocument, assessment: DocumentAssessment | null, ledger: readonly LedgerTransaction[], options: MatchOptions = {},
): MatchOutcome {
  const { ledger: posted, replaced } = supersedePending(ledger);
  let result: { suggestions: MatchSuggestion[]; skipped: Array<{ documentRef: string; reason: string }> };
  if (document.statement && (document.docType === "bank_statement" || document.docType === "card_statement" || !document.receipt)) {
    result = matchStatementDocument(document, assessment, posted, options, replaced);
  } else if (document.receipt && document.docType === "invoice") result = matchInvoiceDocument(document, assessment, posted, options, replaced);
  else if (document.receipt) result = matchReceiptDocument(document, assessment, posted, options, replaced);
  else result = { suggestions: [], skipped: [{ documentRef: options.documentRef ?? "document", reason: "unsupported_document_type" }] };
  const suggestions = [...result.suggestions].sort((a, b) => compareRefs(a.documentRef, b.documentRef) || a.kind.localeCompare(b.kind));
  const skipped = [...result.skipped].sort((a, b) => compareRefs(a.documentRef, b.documentRef));
  return { suggestions, skipped, autoActionAuthorized: false };
}
