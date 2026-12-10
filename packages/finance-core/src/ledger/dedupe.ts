// Row-level duplicate detection over plain rows: the one implementation every local import path
// uses (universal/relations.ts markDuplicates for CSV/XLSX/OFX/OCR drafts, pdf.ts markPdfDuplicates
// for text PDFs) and the contract shared with Rails (app/services/finance/duplicate_detector.rb).
// Cases: packages/finance-core/fixtures/dedupe-cases.json.
import { merchantKey } from "../categorizer";

export interface DedupeRow {
  account: string | null;
  date: string;
  amountMinor: number;
  description: string;
  reference?: string | null;
}

export interface StoredDedupeRow extends DedupeRow {
  id: number | string;
  /**
   * A bank row the person moved to the trash (PWA-030, the same rule as Rails' Finance::DuplicateDetector). It is
   * still the stored copy of that statement line: an overlapping statement that repeats it is a duplicate
   * ("previously_deleted") and does not return to the totals; the person restores it from the trash instead. Live
   * rows explain incoming rows first, and a trashed row is never a possible duplicate (review).
   */
  trashed?: boolean;
  /** A typed entry is evidence for review only. */
  reviewOnly?: boolean;
}

export type DedupeVerdict =
  | { result: "new" }
  | { result: "duplicate"; of: StoredDedupeRow["id"]; reason: "bank_reference" }
  /** `matches`: how many stored rows of the same account have this exact date, amount and description. */
  | { result: "duplicate"; of: StoredDedupeRow["id"]; reason: "overlap"; matches: number }
  /** The stored copy is in the trash. `matches`: as for "overlap", live and trashed rows together. */
  | { result: "duplicate"; of: StoredDedupeRow["id"]; reason: "previously_deleted"; matches: number }
  | { result: "review"; of: StoredDedupeRow["id"]; reason: "near_match" | "unknown_account" | "manual_match" };

export const descriptionKey = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * For each incoming row (in file order): an automatic duplicate (same account and bank reference,
 * or an exact date+amount+description match with occurrence counting), a possible duplicate a
 * person must decide (same merchant written differently, or a match only against a row whose
 * account is unknown), or new.
 */
export function detectDuplicates(existing: readonly StoredDedupeRow[], incoming: readonly DedupeRow[]): DedupeVerdict[] {
  const byReference = new Map<string, StoredDedupeRow[]>();
  const byKey = new Map<string, StoredDedupeRow[]>();
  const byDateAmount = new Map<string, StoredDedupeRow[]>();
  const push = (map: Map<string, StoredDedupeRow[]>, key: string, row: StoredDedupeRow) => {
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  };
  // Live rows first: a trashed copy explains an incoming row only after every live one has.
  const ordered = [...existing.filter((row) => !row.trashed), ...existing.filter((row) => row.trashed)];
  for (const row of ordered) {
    if (row.reference && !row.reviewOnly) push(byReference, row.reference, row);
    push(byKey, `${row.date}|${row.amountMinor}|${descriptionKey(row.description)}`, row);
    push(byDateAmount, `${row.date}|${row.amountMinor}`, row);
  }
  const occurrences = new Map<string, number>();
  return incoming.map((row): DedupeVerdict => {
    if (row.reference) {
      const match = (byReference.get(row.reference) ?? []).find((candidate) => candidate.account === row.account);
      if (match) return match.trashed ? { result: "duplicate", of: match.id, reason: "previously_deleted", matches: 1 } : { result: "duplicate", of: match.id, reason: "bank_reference" };
    }
    const key = `${row.date}|${row.amountMinor}|${descriptionKey(row.description)}`;
    const scoped = `${row.account ?? ""}|${key}`;
    const seen = (occurrences.get(scoped) ?? 0) + 1;
    occurrences.set(scoped, seen);
    const stored = byKey.get(key) ?? [];
    const same = stored.filter((candidate) => !candidate.reviewOnly && candidate.account === row.account);
    if (seen <= same.length) {
      const match = same[seen - 1];
      return { result: "duplicate", of: match.id, reason: match.trashed ? "previously_deleted" : "overlap", matches: same.length };
    }
    const excess = seen - same.length;
    const candidates = stored.filter((candidate) => !candidate.trashed);
    const typed = candidates.filter((candidate) => candidate.reviewOnly && candidate.account === row.account);
    if (excess <= typed.length) return { result: "review", of: typed[excess - 1].id, reason: "manual_match" };
    const unknown = candidates.filter((candidate) => candidate.account !== row.account && (candidate.account === null || row.account === null));
    if (excess - typed.length <= unknown.length) return { result: "review", of: unknown[excess - typed.length - 1].id, reason: "unknown_account" };
    const merchant = merchantKey(row.description);
    if (merchant !== null) {
      const near = (byDateAmount.get(`${row.date}|${row.amountMinor}`) ?? []).find((candidate) =>
        !candidate.trashed && candidate.account === row.account && descriptionKey(candidate.description) !== descriptionKey(row.description) && merchantKey(candidate.description) === merchant);
      if (near) return { result: "review", of: near.id, reason: "near_match" };
    }
    return { result: "new" };
  });
}
