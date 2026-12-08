// OCR Stage H7: adaptive learning from user corrections. Types only; see docs/architecture/ocr/ADAPTIVE_LEARNING.md.

export interface LearningScope {
  userId: string;
  accountId?: string;
}

/** What a correction is about. Amounts, dates of single transactions and free text are deliberately not kinds. */
export type CorrectionKind = "date_order" | "book_currency" | "decimal_mark" | "sign_frame" | "doc_type" | "merchant_alias" | "row_rejected";

export const CORRECTION_KINDS: readonly CorrectionKind[] = ["date_order", "book_currency", "decimal_mark", "sign_frame", "doc_type", "merchant_alias", "row_rejected"];

export interface CorrectionEvent {
  id: string;
  userId: string;
  accountId?: string;
  /** layoutSignature() of the document the correction was made on. */
  signature: string;
  kind: CorrectionKind;
  value: string;
  previous: string | null;
  source: "user_confirmed" | "user_corrected";
  /** ISO timestamp supplied by the caller. Informational: ordering uses the position in `events`. */
  at: string;
}

export interface AdaptiveState {
  version: 1;
  userId: string;
  /** Append-only, in the order recorded. */
  events: CorrectionEvent[];
  /** Ids of events that were rolled back. They stay in the list (audit) but count for nothing. */
  revoked: string[];
}

export interface LearnedHint {
  kind: CorrectionKind;
  value: string;
  scope: "account" | "user";
  support: number;
  contradictions: number;
  /** The events that justify the hint (explainability). */
  eventIds: string[];
}

export type LearningErrorCode = "user_mismatch" | "duplicate_event" | "unknown_event" | "invalid_event" | "invalid_state" | "unsupported_version";

export class LearningError extends Error {
  constructor(readonly code: LearningErrorCode, message: string) {
    super(message);
    this.name = "LearningError";
  }
}

export interface StorageAdapter {
  load(userId: string): AdaptiveState | null;
  save(userId: string, state: AdaptiveState): void;
  delete(userId: string): void;
}
