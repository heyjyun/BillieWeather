// Statement rows: page continuity and per-field status for the review screen.
//
// The import pipeline (../universal) already validates every row (dates, signed amounts, debit and
// credit columns, currency, running balances, duplicates) and records each doubt as an issue. This
// module adds the one check that needs page boundaries, and turns a row's issues into the same
// per-field `ok / needs_review / invalid` status the receipt and account-screenshot reviews use.
import { descriptionKey } from "../ledger/dedupe";
import { issue, statusFor, type CanonicalField, type CanonicalTransaction, type IssueCode } from "../universal/schema";
import { Check, type FieldCheck, type FieldStatus } from "./status";

/** How many rows at the bottom of a page and the top of the next one are compared. */
const PAGE_EDGE_ROWS = 3;

/**
 * A row printed again at the top of the next page (overlapping photos, a re-scanned page, a
 * statement that repeats the last line of the previous page) is the same line twice. Rows with a
 * running balance are already handled by `markRepeatedRows`; this covers statements without one,
 * and only across a page boundary, so two genuine identical purchases on one page are never touched.
 * A person decides: the row is marked for review, nothing is removed.
 */
export function markPageBoundaryRepeats(rows: CanonicalTransaction[]): number {
  const byPage = new Map<number, CanonicalTransaction[]>();
  for (const row of rows) {
    if (row.source.page === undefined || row.status === "rejected") continue;
    const list = byPage.get(row.source.page);
    if (list) list.push(row);
    else byPage.set(row.source.page, [row]);
  }
  const key = (row: CanonicalTransaction) => row.amountMinor === null || row.transactionDate === null ? null
    : `${row.account.key ?? ""}|${row.transactionDate}|${row.amountMinor}|${descriptionKey(row.originalDescription)}`;
  let marked = 0;
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  for (let index = 1; index < pages.length; index += 1) {
    if (pages[index] !== pages[index - 1] + 1) continue;
    const previous = byPage.get(pages[index - 1])!;
    const edge = new Map<string, CanonicalTransaction>();
    for (const row of previous.slice(-PAGE_EDGE_ROWS)) { const k = key(row); if (k) edge.set(k, row); }
    for (const row of byPage.get(pages[index])!.slice(0, PAGE_EDGE_ROWS)) {
      const k = key(row);
      const earlier = k ? edge.get(k) : undefined;
      if (!earlier) continue;
      // With balances on both rows, differing balances prove two genuine transactions.
      if (row.balanceMinor !== null && earlier.balanceMinor !== null && row.balanceMinor !== earlier.balanceMinor) continue;
      if (row.issues.some((item) => item.code === "repeated_row_in_file")) continue;
      row.issues.push(issue("repeated_row_in_file", "review", undefined, { page: earlier.source.page ?? 0, row: earlier.source.row }));
      row.status = statusFor(row.issues);
      marked += 1;
    }
  }
  return marked;
}

/** Issues that describe the row as a whole are shown on the amount, the figure a person checks first. */
const ROW_LEVEL: ReadonlySet<IssueCode> = new Set([
  "duplicate_overlap", "duplicate_bank_reference", "possible_duplicate", "repeated_row_in_file", "repeated_bank_reference_in_file", "summary_row", "ocr_unverified",
]);
/** Informational codes never change a field's status. */
const NOT_A_PROBLEM: ReadonlySet<IssueCode> = new Set(["edited_by_user", "continuation_merged", "card_payment", "refund_or_reversal", "possible_transfer", "amount_float_rounded"]);

export type StatementCheckField = Extract<CanonicalField, "transactionDate" | "postingDate" | "description" | "amount" | "direction" | "currency" | "balance">;
export const STATEMENT_CHECK_FIELDS: readonly StatementCheckField[] = ["transactionDate", "postingDate", "description", "amount", "direction", "currency", "balance"];

/** Per-field status of one statement row, from its issues. Severity `error` is invalid, `review` needs review. */
export function statementFieldChecks(row: Pick<CanonicalTransaction, "issues">): Record<StatementCheckField, FieldCheck<IssueCode>> & { status: FieldStatus } {
  const checks = Object.fromEntries(STATEMENT_CHECK_FIELDS.map((name) => [name, new Check<IssueCode>()])) as Record<StatementCheckField, Check<IssueCode>>;
  for (const item of row.issues) {
    if (item.severity === "info" || NOT_A_PROBLEM.has(item.code)) continue;
    const field = (item.field && (STATEMENT_CHECK_FIELDS as readonly string[]).includes(item.field) ? item.field : ROW_LEVEL.has(item.code) || !item.field ? "amount" : null) as StatementCheckField | null;
    if (!field) continue;
    if (item.severity === "error") checks[field].bad(item.code);
    else checks[field].look(item.code);
  }
  const done = Object.fromEntries(STATEMENT_CHECK_FIELDS.map((name) => [name, checks[name].done()])) as Record<StatementCheckField, FieldCheck<IssueCode>>;
  const status: FieldStatus = statusFor(row.issues) === "rejected" ? "invalid" : statusFor(row.issues) === "needs_review" ? "needs_review" : "ok";
  return { ...done, status };
}
