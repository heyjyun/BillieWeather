// The write side of a website download: the SQL that merges downloaded rows into this device's copies
// under the rules of docs/architecture/sync-contract.md. Everything here is planned as statements for the
// ONE transaction FinanceStore#applyWebData commits; the rules are evaluated by SQLite when that
// transaction runs, never from the values read while planning, so an edit the person commits between the
// read and the write is kept (PWA-192).
//
//   - Website facts (amount, date, statement, text) always arrive. The person's overlay (category, kind,
//     excluded, tax review, locked text) stays on a copy they changed (`locally_modified`).
//   - A device-only relation that the new website facts make impossible is removed and reported instead of
//     aborting the download through the refund triggers (PWA-191): see `refundLinkSuspension`.
//   - A copy deleted on the website is removed here, unless it carries work done on this device: then it
//     goes to the trash as a device entry, with a notice (PWA-193): see `removalStatements`.
//   - A row this database refuses (a CHECK, NOT NULL or UNIQUE rule) is skipped and reported; it never
//     aborts the others. The caller then does not record the server version as downloaded.
//   - The number of statements does not grow with the number of rows beyond one per chunk (PWA-197).
import { detectDuplicates, isTransactionKind, legacyKind, UNCATEGORIZED } from "@billie/finance-core";
import type { Category } from "@billie/shared-types";
import { parseKnowledge } from "./knowledge";
import { MANUAL_CONTAINER_SHA } from "./ledger";
import { FinanceStore, StoreError, type SqlDriver, type SqlStatement, type WebCategory, type WebData, type WebSyncResult } from "./store";

type Row = Record<string, unknown>;

/** What a download could not apply, or changed beyond copying the website's values. */
export type WebSyncIssueCode =
  /** The website sent a status this build does not know (PWA-201). Retried at every sync. */
  | "row_refused"
  /** The website sent a value this database cannot store. Retried at every sync. */
  | "row_invalid"
  /** SQLite refused the row when it was written. Retried at every sync. */
  | "row_not_applied"
  /** A refund link made on this device no longer fits the website's amount or kind; the link was removed. */
  | "refund_link_removed"
  /** A transfer pair made on this device lost the leg the website deleted; the other leg is an ordinary entry again. */
  | "transfer_unpaired"
  /** The website deleted a row that carries work done on this device; it is in the trash as a device entry. */
  | "kept_in_trash"
  /** A website merchant, project or tag (or its new name) clashes with another name on this device. */
  | "dimension_name_conflict"
  /** The website deleted a merchant, project or tag that this device still uses; it stays as a device row. */
  | "dimension_kept";

export interface WebSyncIssue {
  code: WebSyncIssueCode;
  /** The website's id of the row (a transaction, or a merchant/project/tag). */
  remoteId?: number | null;
  /** This device's row id. */
  localId?: number | null;
  /** The row's text or name, for the notice. */
  detail?: string | null;
  /** When the download that found it ran. */
  at?: string;
}

/** `current`: what the latest download could not apply (replaced by every download). `events`: one-time changes
 * a download made to work done on this device, kept until the person dismisses them (newest last, at most EVENT_LIMIT). */
export interface WebSyncReport { at: string | null; current: WebSyncIssue[]; events: WebSyncIssue[]; currentTotal: number }

export const WEB_SYNC_REPORT_KEY = "web_sync_report";
/** Notes written by the download's own transaction; folded into the report afterwards (also after a crash). */
export const WEB_SYNC_NOTES_KEY = "web_sync_pending_notes";
const EVENT_CODES: ReadonlySet<string> = new Set(["refund_link_removed", "transfer_unpaired", "kept_in_trash", "dimension_kept"]);
/** Codes that mean "the website has data this device does not": the server version is not recorded as downloaded. */
export const UNAPPLIED_CODES: ReadonlySet<string> = new Set(["row_refused", "row_invalid", "row_not_applied"]);
const EVENT_LIMIT = 200;
const CURRENT_LIMIT = 200;
/** Notes kept per download; the total is still counted. */
const NOTE_LIMIT = 500;

const ID_CHUNK = 5_000;
const UPDATE_CHUNK = 200;

const chunks = <T>(rows: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let start = 0; start < rows.length; start += size) out.push(rows.slice(start, start + size));
  return out;
};

/** Scratch tables of one download. They live in the connection's temp schema, inside the transaction. */
export function scratchTables(): { create: SqlStatement[]; drop: SqlStatement[] } {
  const tables: Array<[string, string]> = [
    ["web_sync_notes", "code TEXT NOT NULL, local_id INTEGER, remote_id INTEGER, detail TEXT"],
    ["web_sync_links", "id INTEGER PRIMARY KEY, refund_id INTEGER NOT NULL, bad INTEGER NOT NULL DEFAULT 0"],
    ["web_sync_gone", "id INTEGER PRIMARY KEY"],
    ["web_sync_kept", "id INTEGER PRIMARY KEY"],
    ["web_sync_unpaired", "id INTEGER PRIMARY KEY"],
    ["web_sync_expected", "remote_id INTEGER PRIMARY KEY"],
    ["web_sync_expected_updates", "id INTEGER PRIMARY KEY, amount_cents INTEGER NOT NULL, booked_on TEXT NOT NULL"],
  ];
  return {
    // A leftover from a connection that died mid-way cannot exist (temp DDL rolls back with the transaction),
    // but IF NOT EXISTS plus DELETE keeps a reused pooled connection safe in any case.
    create: tables.flatMap(([name, columns]) => [{ sql: `CREATE TEMP TABLE IF NOT EXISTS ${name} (${columns})` }, { sql: `DELETE FROM ${name}` }]),
    drop: tables.map(([name]) => ({ sql: `DROP TABLE IF EXISTS ${name}` })),
  };
}

/** Notes known while planning (rows refused before any SQL ran). */
export function noteStatements(issues: readonly WebSyncIssue[]): SqlStatement[] {
  return chunks(issues, 200).map((batch) => ({
    sql: `INSERT INTO web_sync_notes (code, local_id, remote_id, detail) VALUES ${batch.map(() => "(?,?,?,?)").join(",")}`,
    params: batch.flatMap((issue) => [issue.code, issue.localId ?? null, issue.remoteId ?? null, issue.detail ?? null]),
  }));
}

/**
 * Confirmed refund links that touch a website copy are set aside while the website's amounts and kinds are
 * written, and checked once against the final values.
 *
 * Why not check before writing: the refund triggers (migrations 0008/0009) test every UPDATE against the
 * rows as they are at that moment. A download that changes both an expense and its refund is valid at the
 * end and invalid half-way, and one that lowers an expense below its refunds is invalid at the end: either
 * aborted the whole download, and every later one (PWA-191). The triggers only look at `confirmed` links,
 * so a link parked as `suggested` inside this transaction lets the website's facts in; `after` then removes
 * the links that no longer hold (with a notice) and confirms the others again. Nobody else can see the
 * parked state: it exists only inside the transaction.
 *
 * When the refunds of one expense together exceed its new amount, the links are kept in order as far as the
 * amount goes (links that were never parked first, then the oldest) and the rest are removed: a refund keeps
 * its link whenever the expense can still carry it.
 */
export function refundLinkSuspension(): { before: SqlStatement[]; after: SqlStatement[] } {
  return {
    before: [
      { sql: `INSERT OR IGNORE INTO web_sync_links (id, refund_id) SELECT l.id, l.from_transaction_id FROM transaction_links l
          WHERE l.link_type = 'refund_of' AND l.status = 'confirmed' AND EXISTS (
            SELECT 1 FROM transactions t WHERE t.remote_id IS NOT NULL AND t.id IN (l.from_transaction_id, l.to_transaction_id))` },
      { sql: "UPDATE transaction_links SET status = 'suggested' WHERE id IN (SELECT id FROM web_sync_links)" },
    ],
    after: [
      // A link whose refund the website made something else was already removed by trigger
      // transactions_refund_sync_link when the kind was written. It is reported all the same.
      { sql: `INSERT INTO web_sync_notes (code, local_id, remote_id, detail)
          SELECT 'refund_link_removed', r.id, r.remote_id, r.description FROM web_sync_links s JOIN transactions r ON r.id = s.refund_id
          WHERE s.id NOT IN (SELECT id FROM transaction_links)` },
      // Links that cannot hold whatever the others do: the expense or the refund is no longer one.
      { sql: `UPDATE web_sync_links SET bad = 1 WHERE id IN (
          SELECT l.id FROM transaction_links l JOIN transactions r ON r.id = l.from_transaction_id JOIN transactions e ON e.id = l.to_transaction_id
          WHERE l.id IN (SELECT id FROM web_sync_links) AND (e.kind <> 'expense' OR e.amount_cents >= 0 OR r.kind <> 'refund' OR r.amount_cents <= 0))` },
      // Then each expense's refunds as far as its amount goes. A refund in the trash counts at its amount too: the
      // triggers ignore it while it is there, but restoring it is refused when its link no longer fits (refund_too_large),
      // so a kept refund would otherwise stay in the trash for good.
      { sql: `UPDATE web_sync_links SET bad = 1 WHERE id IN (
          SELECT id FROM (
            SELECT l.id, s.id IS NOT NULL AS parked, -e.amount_cents AS room,
              SUM(r.amount_cents) OVER (PARTITION BY l.to_transaction_id ORDER BY s.id IS NOT NULL, l.id ROWS UNBOUNDED PRECEDING) AS used
            FROM transaction_links l JOIN transactions r ON r.id = l.from_transaction_id JOIN transactions e ON e.id = l.to_transaction_id
            LEFT JOIN web_sync_links s ON s.id = l.id
            WHERE l.link_type = 'refund_of' AND ((s.id IS NULL AND l.status = 'confirmed') OR s.bad = 0)
              AND l.to_transaction_id IN (SELECT p.to_transaction_id FROM transaction_links p WHERE p.id IN (SELECT id FROM web_sync_links)))
          WHERE parked AND used > room)` },
      { sql: `INSERT INTO web_sync_notes (code, local_id, remote_id, detail)
          SELECT 'refund_link_removed', r.id, r.remote_id, r.description FROM web_sync_links s JOIN transactions r ON r.id = s.refund_id WHERE s.bad = 1` },
      { sql: "DELETE FROM transaction_links WHERE id IN (SELECT id FROM web_sync_links WHERE bad = 1)" },
      { sql: "UPDATE transaction_links SET status = 'confirmed' WHERE id IN (SELECT id FROM web_sync_links WHERE bad = 0)" },
    ],
  };
}

export interface WebRowUpdate {
  id: number;
  remoteStatementId: number;
  bookedOn: string;
  description: string;
  amountCents: number;
  category: string;
  taxReview: number;
  excluded: number;
  /** null: the website sent no kind this build knows; the stored kind stays. */
  kind: string | null;
}

/**
 * Website values for copies that already exist. The overlay rule is decided per row by SQLite when the
 * statement runs. OR IGNORE: a row this database refuses is skipped (and found by `verification`), the
 * others in the chunk are written.
 */
export function updateStatements(rows: readonly WebRowUpdate[], stamp: string): SqlStatement[] {
  return chunks(rows, UPDATE_CHUNK).flatMap((batch) => [
    { sql: "INSERT OR REPLACE INTO web_sync_expected_updates (id, amount_cents, booked_on) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?)",
      params: [JSON.stringify(batch.map((row) => [row.id, row.amountCents, row.bookedOn]))] },
    { sql: `WITH incoming(id, remote_statement, booked_on, description, amount_cents, category, tax_review, excluded, kind) AS (VALUES ${batch.map(() => "(?,?,?,?,?,?,?,?,?)").join(",")})
        UPDATE OR IGNORE transactions SET
          statement_id = (SELECT s.id FROM statements s WHERE s.remote_id = i.remote_statement),
          booked_on = i.booked_on,
          description = CASE WHEN transactions.locally_modified = 1 AND COALESCE(transactions.user_locked_fields, '') LIKE '%"description"%' THEN transactions.description ELSE i.description END,
          amount_cents = i.amount_cents,
          category = CASE WHEN transactions.locally_modified = 1 THEN transactions.category ELSE i.category END,
          tax_review = CASE WHEN transactions.locally_modified = 1 THEN transactions.tax_review ELSE i.tax_review END,
          excluded = CASE WHEN transactions.locally_modified = 1 THEN transactions.excluded ELSE i.excluded END,
          kind = CASE WHEN transactions.locally_modified = 1 OR i.kind IS NULL THEN transactions.kind ELSE i.kind END,
          updated_at = ?
        FROM incoming i WHERE transactions.id = i.id AND transactions.remote_id IS NOT NULL`,
      params: [...batch.flatMap((row) => [row.id, row.remoteStatementId, row.bookedOn, row.description, row.amountCents, row.category, row.taxReview, row.excluded, row.kind]), stamp] },
  ]);
}

/** Remembers which website rows this download inserts, so `verification` can report the ones SQLite refused. */
export function expectInserted(remoteIds: readonly number[]): SqlStatement[] {
  return chunks(remoteIds, ID_CHUNK).map((batch) => ({ sql: "INSERT OR IGNORE INTO web_sync_expected (remote_id) SELECT value FROM json_each(?)", params: [JSON.stringify(batch)] }));
}

/** Reports rows the INSERT OR IGNORE / UPDATE OR IGNORE statements skipped. Runs after them, before the removals.
 * An updated row carries this download's `stamp`; one SQLite refused does not (whichever of its values broke a rule). */
export function verification(stamp: string): SqlStatement[] {
  return [
    { sql: `INSERT INTO web_sync_notes (code, local_id, remote_id, detail)
        SELECT 'row_not_applied', NULL, e.remote_id, NULL FROM web_sync_expected e WHERE NOT EXISTS (SELECT 1 FROM transactions t WHERE t.remote_id = e.remote_id)` },
    { sql: `INSERT INTO web_sync_notes (code, local_id, remote_id, detail)
        SELECT 'row_not_applied', t.id, t.remote_id, t.description FROM web_sync_expected_updates e JOIN transactions t ON t.id = e.id
        WHERE t.remote_id IS NOT NULL AND (t.updated_at IS NOT ? OR t.amount_cents <> e.amount_cents OR t.booked_on <> e.booked_on)`, params: [stamp] },
  ];
}

/** Work done on this device that a website deletion must not destroy (evaluated when the transaction runs). */
const DEVICE_WORK = `(t.locally_modified = 1 OR t.note IS NOT NULL OR t.deleted_at IS NOT NULL OR t.recurring_rule_id IS NOT NULL
  OR EXISTS (SELECT 1 FROM transaction_links l WHERE l.status <> 'rejected' AND t.id IN (l.from_transaction_id, l.to_transaction_id))
  OR EXISTS (SELECT 1 FROM recurring_match_members m WHERE t.id IN (m.transaction_id, m.primary_transaction_id)))`;

/**
 * Copies the website no longer has (`ids`: this device's row ids).
 *
 * A copy without device work is deleted, with its tags and links. A copy that carries device work (an edit,
 * a note, a link, a recurring match, or it is already in the trash) becomes a device entry in the trash:
 * `remote_id` is cleared so no later download touches it, and it moves to the hidden manual statement so
 * its website statement can go. Restoring it from the trash makes it an ordinary device entry.
 *
 * A transfer or card-payment pair with exactly one leg leaving cannot stay a pair: the link is removed and
 * both legs become income or expense by sign (their category leaves the Transfers tree), so the surviving
 * leg counts again. A pair whose two legs both leave stays a pair, in the trash.
 */
export function removalStatements(ids: readonly number[], stamp: string, currency: string): SqlStatement[] {
  if (ids.length === 0) return [];
  const pairs = "l.link_type IN ('transfer', 'card_payment') AND l.status = 'confirmed'";
  const demote = `kind = CASE WHEN amount_cents > 0 THEN 'income' ELSE 'expense' END,
    category = CASE WHEN EXISTS (SELECT 1 FROM categories c WHERE c.name = transactions.category AND c.kind = 'transfer') THEN ? ELSE category END,
    locally_modified = 1, updated_at = ?`;
  return [
    ...chunks(ids, ID_CHUNK).map((batch) => ({ sql: "INSERT OR IGNORE INTO web_sync_gone (id) SELECT value FROM json_each(?)", params: [JSON.stringify(batch)] })),
    // A row the person detached meanwhile (remote_id cleared) is no longer a website copy: leave it alone.
    { sql: "DELETE FROM web_sync_gone WHERE id NOT IN (SELECT id FROM transactions WHERE remote_id IS NOT NULL)" },
    { sql: `INSERT INTO web_sync_kept (id) SELECT t.id FROM transactions t WHERE t.id IN (SELECT id FROM web_sync_gone) AND ${DEVICE_WORK}` },
    { sql: `INSERT INTO web_sync_unpaired (id) SELECT p.id FROM transactions p
        WHERE p.id NOT IN (SELECT id FROM web_sync_gone) AND p.deleted_at IS NULL AND EXISTS (
          SELECT 1 FROM transaction_links l WHERE ${pairs} AND (
            (l.from_transaction_id = p.id AND l.to_transaction_id IN (SELECT id FROM web_sync_gone)) OR
            (l.to_transaction_id = p.id AND l.from_transaction_id IN (SELECT id FROM web_sync_gone))))` },
    { sql: "INSERT INTO web_sync_notes (code, local_id, remote_id, detail) SELECT 'transfer_unpaired', p.id, p.remote_id, p.description FROM transactions p WHERE p.id IN (SELECT id FROM web_sync_unpaired)" },
    // The leaving legs of those pairs, then the surviving ones: neither stays a transfer without its partner.
    { sql: `UPDATE transactions SET ${demote} WHERE id IN (SELECT id FROM web_sync_gone) AND kind IN ('transfer', 'card_payment') AND EXISTS (
        SELECT 1 FROM transaction_links l WHERE ${pairs} AND (
          (l.from_transaction_id = transactions.id AND l.to_transaction_id IN (SELECT id FROM web_sync_unpaired)) OR
          (l.to_transaction_id = transactions.id AND l.from_transaction_id IN (SELECT id FROM web_sync_unpaired))))`, params: [UNCATEGORIZED, stamp] },
    { sql: `DELETE FROM transaction_links WHERE link_type IN ('transfer', 'card_payment') AND status = 'confirmed' AND (
        (from_transaction_id IN (SELECT id FROM web_sync_unpaired) AND to_transaction_id IN (SELECT id FROM web_sync_gone)) OR
        (to_transaction_id IN (SELECT id FROM web_sync_unpaired) AND from_transaction_id IN (SELECT id FROM web_sync_gone)))` },
    { sql: `UPDATE transactions SET ${demote} WHERE id IN (SELECT id FROM web_sync_unpaired) AND kind IN ('transfer', 'card_payment')`, params: [UNCATEGORIZED, stamp] },
    // Kept copies: to the trash, as device entries, in the hidden manual statement (created if this book has none).
    { sql: `INSERT INTO statements (filename, currency, sha256, transaction_count, imported_at, source, source_format, source_sha256)
        SELECT '', ?, ?, 0, ?, 'local', 'manual', ? WHERE EXISTS (SELECT 1 FROM web_sync_kept) ON CONFLICT (sha256) DO NOTHING`,
      params: [currency, MANUAL_CONTAINER_SHA, stamp, MANUAL_CONTAINER_SHA] },
    { sql: "INSERT INTO web_sync_notes (code, local_id, remote_id, detail) SELECT 'kept_in_trash', t.id, t.remote_id, t.description FROM transactions t WHERE t.id IN (SELECT id FROM web_sync_kept)" },
    { sql: `UPDATE transactions SET deleted_at = COALESCE(deleted_at, ?), remote_id = NULL, locally_modified = 1, updated_at = ?,
          statement_id = (SELECT id FROM statements WHERE sha256 = ?)
        WHERE id IN (SELECT id FROM web_sync_kept)`, params: [stamp, stamp, MANUAL_CONTAINER_SHA] },
    { sql: "DELETE FROM web_sync_gone WHERE id IN (SELECT id FROM web_sync_kept)" },
    { sql: "DELETE FROM transaction_links WHERE from_transaction_id IN (SELECT id FROM web_sync_gone) OR to_transaction_id IN (SELECT id FROM web_sync_gone)" },
    { sql: "DELETE FROM transaction_tags WHERE transaction_id IN (SELECT id FROM web_sync_gone)" },
    { sql: "DELETE FROM transactions WHERE id IN (SELECT id FROM web_sync_gone)" },
  ];
}

/** Hands the notes of this transaction to the report (read back by `foldNotes` after the commit). */
export function saveNotes(stamp: string): SqlStatement {
  return {
    sql: `INSERT INTO settings (key, value)
        SELECT ?, json_object('at', ?, 'total', (SELECT COUNT(*) FROM web_sync_notes), 'unapplied', (SELECT COUNT(*) FROM web_sync_notes WHERE code IN ('row_refused', 'row_invalid', 'row_not_applied')), 'notes',
          (SELECT json_group_array(json_object('code', code, 'localId', local_id, 'remoteId', remote_id, 'detail', detail)) FROM (SELECT * FROM web_sync_notes ORDER BY rowid LIMIT ${NOTE_LIMIT})))
        WHERE true ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    params: [WEB_SYNC_NOTES_KEY, stamp],
  };
}

const EMPTY_REPORT: WebSyncReport = { at: null, current: [], events: [], currentTotal: 0 };

function parseReport(raw: unknown): WebSyncReport {
  try {
    const value = JSON.parse(String(raw)) as Partial<WebSyncReport>;
    return { at: typeof value.at === "string" ? value.at : null, current: Array.isArray(value.current) ? value.current : [], events: Array.isArray(value.events) ? value.events : [],
      currentTotal: typeof value.currentTotal === "number" ? value.currentTotal : 0 };
  } catch {
    return { ...EMPTY_REPORT };
  }
}

/**
 * Folds the notes a download's transaction left into the report and returns how many rows the download
 * could not apply. Safe to call at any time: without pending notes it changes nothing. `extra`: issues found
 * outside that transaction (the dimension pass).
 */
export async function foldNotes(db: SqlDriver, extra: readonly WebSyncIssue[] = []): Promise<{ report: WebSyncReport; unapplied: number }> {
  const rows = await db.select<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key IN (?, ?)", [WEB_SYNC_NOTES_KEY, WEB_SYNC_REPORT_KEY]);
  const pendingRaw = rows.find((row) => row.key === WEB_SYNC_NOTES_KEY)?.value;
  const report = parseReport(rows.find((row) => row.key === WEB_SYNC_REPORT_KEY)?.value ?? "{}");
  if (pendingRaw === undefined && extra.length === 0) return { report, unapplied: 0 };
  let pending: { at?: string; unapplied?: number; notes?: WebSyncIssue[] } = {};
  try { pending = JSON.parse(String(pendingRaw ?? "{}")) as typeof pending; } catch { pending = {}; }
  const at = pending.at ?? new Date().toISOString();
  const notes = [...(Array.isArray(pending.notes) ? pending.notes : []), ...extra].map((note) => ({ ...note, at }));
  const fresh = notes.filter((note) => !EVENT_CODES.has(note.code));
  // The notes list is capped; the count of rows that were not applied is exact.
  const unapplied = Number(pending.unapplied ?? 0);
  const freshTotal = fresh.length + Math.max(0, unapplied - fresh.filter((note) => UNAPPLIED_CODES.has(note.code)).length);
  // A download's own notes replace the previous download's; issues found after it (the dimension pass) are added.
  const replaces = pendingRaw !== undefined;
  const next: WebSyncReport = {
    at,
    current: (replaces ? fresh : [...report.current, ...fresh]).slice(0, CURRENT_LIMIT),
    currentTotal: replaces ? freshTotal : report.currentTotal + freshTotal,
    events: [...report.events, ...notes.filter((note) => EVENT_CODES.has(note.code))].slice(-EVENT_LIMIT),
  };
  await db.transaction([
    { sql: "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params: [WEB_SYNC_REPORT_KEY, JSON.stringify(next)] },
    // Only the notes that were read: a newer download's notes stay for the next fold.
    { sql: "DELETE FROM settings WHERE key = ? AND value = ?", params: [WEB_SYNC_NOTES_KEY, pendingRaw ?? ""] },
  ]);
  return { report: next, unapplied };
}

/** The report as stored (pending notes folded in first). */
export async function readReport(db: SqlDriver): Promise<WebSyncReport> {
  return (await foldNotes(db)).report;
}

/** The person has read the one-time notices. */
export async function dismissEvents(db: SqlDriver): Promise<void> {
  const { report } = await foldNotes(db);
  await db.execute("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [WEB_SYNC_REPORT_KEY, JSON.stringify({ ...report, events: [] })]);
}

// ------------------------------------------------------------------------------------ the download

/** What FinanceStore keeps to itself that the merge needs (category seeding, the category spelling rule). */
type StoreInternals = {
  categoryImportStatements(input: { tree?: readonly WebCategory[]; names: Iterable<string> }): Promise<{ statements: SqlStatement[]; known: Set<string> }>;
};
type StoreStatics = { knownCategory(name: string, known: ReadonlySet<string>): Category };

const lockedFields = (raw: unknown): string[] => {
  try {
    const value = JSON.parse(String(raw ?? "[]")) as unknown;
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
};

const ISO_DATE = /^\d{4}-\d\d-\d\d$/;
/** The column rules of migration 0017 that a website value could break (lengths; the enums are checked by webSync.webLifecycle). */
const fitsDecimal = (value: string | null | undefined) => value == null || (value.length >= 1 && value.length <= 40);

/** Why this database cannot store a downloaded row, or null. Checked before any SQL is planned. */
export function webRowProblem(transaction: WebData["transactions"][number]): string | null {
  if (!Number.isSafeInteger(transaction.remoteId) || transaction.remoteId <= 0) return "id";
  if (!Number.isSafeInteger(transaction.amountCents)) return "amount";
  if (typeof transaction.bookedOn !== "string" || !ISO_DATE.test(transaction.bookedOn)) return "date";
  if (typeof transaction.description !== "string") return "description";
  if (typeof transaction.category !== "string") return "category";
  const l = transaction.lifecycle;
  if (l && !(fitsDecimal(l.originalAmount) && fitsDecimal(l.settledAmount))) return "amount_text";
  return null;
}

/**
 * Merges a download from the website into this device's database (FinanceStore#applyWebData):
 * - a statement already imported on this device (same file hash) is not added twice;
 * - website edits update the copies, except the overlay of a copy changed on this device;
 * - statements and transactions deleted on the website are removed here too, except copies that carry
 *   work done on this device, which go to the trash as device entries;
 * - remembered rules from the website are added unless this device has its own rule.
 * Statements imported on this device are never touched. One transaction: all of it, or nothing.
 */
export async function applyWebDownload(store: FinanceStore, web: WebData): Promise<WebSyncResult> {
  const db = store.sql;
  const internals = store as unknown as StoreInternals;
  const knownCategory = (FinanceStore as unknown as StoreStatics).knownCategory;
  const deviceCurrency = await store.currency();
  if (deviceCurrency && web.currency && deviceCurrency !== web.currency && web.statements.length > 0) {
    throw new StoreError("currency_mismatch", `Website data is in ${web.currency}; this device uses ${deviceCurrency}.`, { currency: deviceCurrency, web: web.currency });
  }
  // Notes a previous download left (the app stopped before folding them) belong to the report first.
  await foldNotes(db);
  const result: WebSyncResult = { statementsAdded: 0, statementsRemoved: 0, transactionsAdded: 0, transactionsUpdated: 0, transactionsRemoved: 0, skippedDuplicates: 0, duplicateTransactionsSkipped: 0, refused: 0 };
  const stamp = new Date().toISOString();
  const issues: WebSyncIssue[] = [];

  // The whole download is ONE transaction: categories, the account, statements, rows, removals and rules
  // arrive together, or the book is left exactly as it was (audit A-05).
  const scratch = scratchTables();
  const statements: SqlStatement[] = [...scratch.create];
  const usable = web.transactions.filter((transaction) => !transaction.refused && webRowProblem(transaction) === null);
  const categories = await internals.categoryImportStatements({ tree: web.tree, names: [...(web.categories ?? []), ...usable.map((transaction) => transaction.category), ...web.rules.map((rule) => rule.category)] });
  statements.push(...categories.statements);
  const custom = categories.known;

  // Statements.
  const localRows = await db.select<Row>("SELECT id, sha256, source, remote_id FROM statements");
  const localHashes = new Set(localRows.filter((row) => row.source !== "web").map((row) => String(row.sha256)));
  const skipped = await store.skippedHashes();
  const copies = new Map(localRows.filter((row) => row.source === "web").map((row) => [Number(row.remote_id), Number(row.id)]));
  /** Website statement id -> this device's id, or null for one added by this transaction. */
  const statementIdFor = new Map<number, number | null>();
  // A file deleted and uploaded again on the website keeps its hash, which two statements may not share:
  // copies that are about to leave give theirs up first.
  const kept = new Set(web.statements.filter((statement) => !skipped.has(statement.sha256) && !localHashes.has(statement.sha256)).map((statement) => statement.remoteId));
  const leaving = [...copies].filter(([remoteId]) => !kept.has(remoteId)).map(([, localId]) => localId);
  const leavingSet = new Set(leaving);
  for (const batch of chunks(leaving, ID_CHUNK)) statements.push({ sql: "UPDATE statements SET sha256 = 'leaving:' || id WHERE id IN (SELECT value FROM json_each(?))", params: [JSON.stringify(batch)] });
  for (const statement of web.statements) {
    if (skipped.has(statement.sha256)) continue; // the person removed it from this device
    if (localHashes.has(statement.sha256)) {
      result.skippedDuplicates += 1;
      continue;
    }
    const existing = copies.get(statement.remoteId);
    const values = [statement.filename, statement.currency, statement.sha256, statement.transactionCount, statement.closingBalanceCents, statement.closingBalanceOn];
    statements.push(existing
      ? { sql: "UPDATE statements SET filename = $1, currency = $2, sha256 = $3, transaction_count = $4, closing_balance_cents = $5, closing_balance_on = $6 WHERE id = $7", params: [...values, existing] }
      : { sql: "INSERT INTO statements (filename, currency, sha256, transaction_count, closing_balance_cents, closing_balance_on, imported_at, source, remote_id) VALUES ($1, $2, $3, $4, $5, $6, $7, 'web', $8)",
        params: [...values, statement.importedAt || stamp, statement.remoteId] });
    statementIdFor.set(statement.remoteId, existing ?? null);
    if (!existing) result.statementsAdded += 1;
  }

  // Transactions belonging to the website copies (kept in the "no account" account until web accounts travel too).
  const currency = web.currency ?? deviceCurrency ?? "USD";
  const webAccount = web.transactions.length > 0 ? await store.ledger.accountStatementsForImport({ key: null, currency }) : null;
  if (webAccount) statements.push(...webAccount.statements);
  const existingTx = new Map((await db.select<Row>(
    "SELECT id, remote_id, statement_id, booked_on, description, amount_cents, category, tax_review, excluded, kind, locally_modified, user_locked_fields FROM transactions WHERE remote_id IS NOT NULL",
  )).map((row) => [Number(row.remote_id), row]));
  const incoming = web.transactions.filter((transaction) => statementIdFor.has(transaction.remoteStatementId));
  // A row this build or this database cannot take is reported and left as it is stored (never deleted as absent).
  const problems = new Map<number, WebSyncIssue>();
  for (const transaction of incoming) {
    const problem = transaction.refused ? null : webRowProblem(transaction);
    if (transaction.refused) problems.set(transaction.remoteId, { code: "row_refused", remoteId: transaction.remoteId, detail: typeof transaction.description === "string" ? transaction.description : null });
    else if (problem) problems.set(transaction.remoteId, { code: "row_invalid", remoteId: Number.isSafeInteger(transaction.remoteId) ? transaction.remoteId : null, detail: problem });
  }
  issues.push(...problems.values());
  // New website rows that are already stored from a file imported on this device (another file of the
  // same statement, an overlapping export) are not added a second time (audit A-04). The decision is
  // finance-core's detectDuplicates, the rule every import path and Rails share: only automatic
  // duplicates are left out; possible duplicates and genuine identical purchases are kept.
  const fresh = incoming.filter((transaction) => !problems.has(transaction.remoteId) && !existingTx.has(transaction.remoteId));
  const storedHere = fresh.length > 0
    // A bank row in the trash is still the stored copy (PWA-030, store.dedupeIndex): live rows first.
    ? await db.select<Row>(`SELECT t.id, t.booked_on, t.amount_cents, COALESCE(t.original_description, t.description) AS description, t.account_key, t.bank_reference,
        t.deleted_at IS NOT NULL AS trashed FROM transactions t WHERE t.remote_id IS NULL AND t.entry_origin <> 'manual'
        AND (t.deleted_at IS NULL OR EXISTS (SELECT 1 FROM statements s WHERE s.id = t.statement_id AND COALESCE(s.source_format, '') <> 'manual'))
        ORDER BY t.deleted_at IS NOT NULL, t.id`)
    : [];
  const verdicts = detectDuplicates(
    storedHere.map((row) => ({ id: Number(row.id), account: (row.account_key as string | null) ?? null, date: String(row.booked_on), amountMinor: Number(row.amount_cents), description: String(row.description), reference: (row.bank_reference as string | null) ?? null, trashed: Number(row.trashed) === 1 })),
    fresh.map((transaction) => ({ account: null, date: transaction.bookedOn, amountMinor: transaction.amountCents, description: transaction.originalDescription ?? transaction.description, reference: null })),
  );
  const alreadyStored = new Set(fresh.filter((_, index) => verdicts[index].result === "duplicate").map((transaction) => transaction.remoteId));
  const seen = new Set<number>();
  const inserts: unknown[][] = [];
  const updates: WebRowUpdate[] = [];
  const evidence: unknown[][] = [];
  const lifecycles: unknown[][] = [];
  const retired: unknown[][] = [];
  for (const transaction of incoming) {
    seen.add(transaction.remoteId);
    if (problems.has(transaction.remoteId)) { result.refused += 1; continue; } // seen, so a stored copy is not deleted as absent; nothing is guessed
    const row = existingTx.get(transaction.remoteId);
    if (!row && alreadyStored.has(transaction.remoteId)) {
      result.duplicateTransactionsSkipped += 1;
      continue;
    }
    const l = transaction.lifecycle;
    if (l?.settledIntoRemoteId !== undefined) retired.push([transaction.remoteId, l.settledIntoRemoteId]);
    if (l) lifecycles.push([transaction.remoteId, l.originalAmount, l.originalCurrency, l.bankPostingStatus, l.settlementStatus, l.reconciliationStatus, l.settledAmount, l.settledCurrency, l.settledOn]);
    if (transaction.sourceCurrency !== undefined) {
      evidence.push([transaction.remoteId, transaction.sourceCurrency,
        transaction.fx?.settlement ? JSON.stringify(transaction.fx.settlement) : null,
        transaction.fx?.confirmed ? JSON.stringify(transaction.fx.confirmed) : null,
        l?.allocations ? JSON.stringify(l.allocations) : null]);
    }
    const category = knownCategory(transaction.category, custom);
    const webKind = transaction.kind && isTransactionKind(transaction.kind) ? transaction.kind : null;
    if (!row) {
      inserts.push([transaction.remoteStatementId, transaction.bookedOn, transaction.description, transaction.amountCents, category, transaction.taxReview ? 1 : 0, transaction.excluded ? 1 : 0, stamp, transaction.remoteId,
        webKind ?? legacyKind({ amountMinor: transaction.amountCents, category }), webAccount?.key ?? null, "web_copy", transaction.originalDescription ?? transaction.description]);
      continue;
    }
    // Planning only decides WHETHER the row needs a statement; what is kept is decided again by the statement itself.
    const keepLocal = Number(row.locally_modified) === 1;
    const next = {
      statement_id: statementIdFor.get(transaction.remoteStatementId) ?? null, booked_on: transaction.bookedOn,
      description: keepLocal && lockedFields(row.user_locked_fields).includes("description") ? String(row.description) : transaction.description, amount_cents: transaction.amountCents,
      category: keepLocal ? String(row.category) : category,
      tax_review: keepLocal ? Number(row.tax_review) : transaction.taxReview ? 1 : 0,
      excluded: keepLocal ? Number(row.excluded) : transaction.excluded ? 1 : 0,
      kind: keepLocal || !webKind ? String(row.kind) : webKind,
    };
    if (!(Object.keys(next) as Array<keyof typeof next>).some((key) => String(row[key]) !== String(next[key]))) continue;
    updates.push({ id: Number(row.id), remoteStatementId: transaction.remoteStatementId, bookedOn: transaction.bookedOn, description: transaction.description, amountCents: transaction.amountCents,
      category, taxReview: transaction.taxReview ? 1 : 0, excluded: transaction.excluded ? 1 : 0, kind: webKind });
    result.transactionsUpdated += 1;
  }
  statements.push(...noteStatements(issues));
  for (const batch of chunks(inserts, 100)) {
    // account_id (the 10th value after statement_id) is the account's key, resolved inside the batch that may create it.
    const values = batch.map((_, i) => `((SELECT id FROM statements WHERE remote_id = $${i * 13 + 1}), ${Array.from({ length: 12 }, (_, j) => j === 9 ? `(SELECT id FROM accounts WHERE account_key = $${i * 13 + j + 2})` : `$${i * 13 + j + 2}`).join(", ")})`);
    statements.push({
      sql: `INSERT OR IGNORE INTO transactions (statement_id, booked_on, description, amount_cents, category, tax_review, excluded, updated_at, remote_id, kind, account_id, entry_origin, original_description) VALUES ${values.join(", ")}`,
      params: batch.flat(),
    });
    result.transactionsAdded += batch.length;
  }
  statements.push(...expectInserted(inserts.map((row) => Number(row[8]))));
  const suspension = updates.length > 0 ? refundLinkSuspension() : { before: [], after: [] };
  statements.push(...suspension.before, ...updateStatements(updates, stamp), ...verification(stamp));
  for (const batch of chunks(evidence, 100)) {
    // A legacy or partial server answer cannot erase an already confirmed quote.
    statements.push({
      sql: `WITH incoming(remote_id,currency,settlement,confirmed,allocations) AS (VALUES ${batch.map(() => "(?,?,?,?,?)").join(",")})
        INSERT INTO fx_transaction_evidence(transaction_id,currency,settlement,confirmed,settlement_allocations)
        SELECT t.id,i.currency,i.settlement,i.confirmed,i.allocations FROM incoming i JOIN transactions t ON t.remote_id=i.remote_id WHERE true
        ON CONFLICT(transaction_id) DO UPDATE SET currency=excluded.currency,
          settlement=coalesce(fx_transaction_evidence.settlement,excluded.settlement),
          confirmed=coalesce(fx_transaction_evidence.confirmed,excluded.confirmed),
          settlement_allocations=coalesce(excluded.settlement_allocations,fx_transaction_evidence.settlement_allocations)`,
      params: batch.flat(),
    });
  }
  // The bank's lifecycle facts are the website's (settlements are recorded there); older servers send none.
  for (const batch of chunks(lifecycles, 100)) {
    statements.push({
      sql: `WITH incoming(remote_id,original_amount,original_currency,bank_posting_status,settlement_status,reconciliation_status,settled_amount,settled_currency,settled_on)
        AS (VALUES ${batch.map(() => "(?,?,?,?,?,?,?,?,?)").join(",")})
        UPDATE OR IGNORE transactions SET original_amount=i.original_amount, original_currency=i.original_currency, bank_posting_status=i.bank_posting_status,
          settlement_status=i.settlement_status, reconciliation_status=i.reconciliation_status, settled_amount=i.settled_amount,
          settled_currency=i.settled_currency, settled_on=i.settled_on
        FROM incoming i WHERE transactions.remote_id=i.remote_id`,
      params: batch.flat(),
    });
  }
  const absent = [...existingTx].filter(([remoteId]) => !seen.has(remoteId)).map(([, row]) => row);
  statements.push(...removalStatements(absent.map((row) => Number(row.id)), stamp, currency));
  result.transactionsRemoved = absent.filter((row) => !leavingSet.has(Number(row.statement_id))).length; // the others are counted as their statement
  statements.push(...suspension.after);
  // Last, when rows that moved to another statement on the website have moved here too.
  for (const batch of chunks(leaving, ID_CHUNK)) statements.push({ sql: "DELETE FROM statements WHERE id IN (SELECT value FROM json_each(?))", params: [JSON.stringify(batch)] });
  result.statementsRemoved = leaving.length;

  // Keep the physical bank row live if its economic entry is not part of this device's download.
  // Both sides use the remote id only for lookup; the SQLite reference always names a local id.
  for (const batch of chunks(retired, 100)) {
    statements.push({ sql: `WITH incoming(source,target) AS (VALUES ${batch.map(() => "(?,?)").join(",")})
      UPDATE transactions SET settled_into_id=(SELECT t.id FROM transactions t WHERE t.remote_id=incoming.target AND t.deleted_at IS NULL)
      FROM incoming WHERE transactions.remote_id=incoming.source`, params: batch.flat() });
  }

  // Remembered rules: this device's own rules win.
  const rules = web.rules.filter((rule) => knownCategory(rule.category, custom) === rule.category);
  for (const batch of chunks(rules, 200)) {
    statements.push({
      sql: `INSERT INTO merchant_rules (merchant_key, income, category, updated_at) VALUES ${batch.map(() => "(?,?,?,?)").join(",")} ON CONFLICT (merchant_key, income) DO NOTHING`,
      params: batch.flatMap((rule) => [rule.merchantKey, rule.income ? 1 : 0, rule.category, stamp]),
    });
  }
  // Replace the cache atomically with the download. The SQL version check also covers concurrent syncs.
  const owner = await store.owner();
  const knowledge = parseKnowledge(web.knowledge, owner);
  if (knowledge) {
    statements.push({ sql: `INSERT INTO settings (key,value) SELECT 'baie_knowledge', $1
      WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'owner_account_id' AND value = $2)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value
      WHERE json_extract(settings.value, '$.version') <= json_extract(excluded.value, '$.version')
        AND coalesce(json_extract(settings.value, '$.global_version'), 0) <= coalesce(json_extract(excluded.value, '$.global_version'), 0)`,
      params: [JSON.stringify(knowledge), owner!] });
  } else {
    statements.push({ sql: "DELETE FROM settings WHERE key = 'baie_knowledge'" });
  }
  if (!deviceCurrency && web.currency && web.statements.length > 0) statements.push({ sql: "INSERT INTO settings (key, value) VALUES ('currency', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params: [web.currency] });
  statements.push(saveNotes(stamp), ...scratch.drop);
  await db.transaction(statements);
  // Rows SQLite refused while writing were counted as added or updated when planned.
  const { unapplied } = await foldNotes(db);
  result.refused = Math.max(result.refused, unapplied);
  return result;
}
