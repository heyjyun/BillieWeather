// The data-lifecycle manifest of a local database (docs/architecture/data-lifecycle.md).
//
// One SQLite file is one book and belongs to one account (`settings.owner_account_id`). This file says, for
// every table a migration creates and for every key of the `settings` key-value table, what backup, restore,
// "delete all data", the ownership check (hasContent) and opening a copy do with it. The code paths are built
// from it (backup.ts, store.ts hasContent / deleteAllData, useFinance openSnapshot) or compared with it
// (test/dataManifest.test.ts), so a new table or settings key cannot be added without deciding all of this:
// the test fails, with the name, until it is classified here.

/** What a table holds. */
export type TableClass =
  /** The person's book data: backed up, restored, deleted by "delete all data", and makes a slot occupied. */
  | "book"
  /** Undo/Redo history: describes edits of this device's copy; never copied, cleared with the data. */
  | "history"
  /** Rows of one import while it commits (migration 0004): empty at rest; deleted and detected, never copied. */
  | "staging";

export interface TableRule {
  class: TableClass;
  /** Copied into backup files and restored from them. */
  backup: boolean;
  /** How "delete all data" empties it: with the financial tables, with the undo history, or key by key (settings). */
  deletion: "financial" | "history" | "by_key";
  /**
   * Whether a row here makes the database "hold content" (so another account can never claim the slot).
   * `user_rows`: only rows the person made count (the rest are built-in defaults seeded on first open).
   */
  content: "any" | "user_rows" | "never";
  /** For `user_rows`: SQL that is true for a row the person made. */
  userRows?: string;
  /** Why a `false` / `never` above is right. */
  reason?: string;
}

const book: TableRule = { class: "book", backup: true, deletion: "financial", content: "any" };
const history: TableRule = { class: "history", backup: false, deletion: "history", content: "never", reason: "undo history of this device's copy; a copy starts with none, and it is never content on its own" };

/**
 * Every table, in RESTORE order: parents before the rows whose foreign keys point at them.
 * `BACKUP_TABLES` (backup.ts) is this list filtered by `backup`.
 */
export const LOCAL_TABLES: Readonly<Record<string, TableRule>> = {
  settings: { class: "book", backup: true, deletion: "by_key", content: "never", reason: "key by key: see SETTING_RULES" },
  user_institutions: book,
  account_categories: { ...book, content: "user_rows", userRows: "built_in_key IS NULL" },
  accounts: book,
  merchants: book,
  projects: book,
  tags: book,
  account_tags: book,
  crypto_holdings: book,
  credit_facility_profiles: book,
  local_fixed_assets: book,
  local_asset_valuations: book,
  local_asset_loans: book,
  local_loan_terms: book,
  recurring_rules: book,
  account_currency_ledgers: book,
  payment_instruments: book,
  credit_facility_instruments: book,
  account_display_preferences: book,
  statements: book,
  transactions: book,
  settlements: book,
  settlement_allocations: book,
  recurring_match_members: book,
  tag_rules: book,
  tag_rule_suppressions: book,
  tag_rule_pending: book,
  transaction_tags: book,
  transaction_links: book,
  custom_categories: book,
  category_meta: book,
  categories: { ...book, content: "user_rows", userRows: "system_key IS NULL" },
  merchant_rules: book,
  budgets: book,
  budget_plans: book,
  import_templates: book,
  organize_runs: book,
  audit_events: book,
  fx_snapshots: book,
  fx_currency_balances: book,
  fx_transaction_evidence: book,
  local_journal_entries: book,
  local_business_book: book,
  // Report Studio (migration 0035).
  report_definitions: book,
  report_snapshots: book,
  report_exports: book,
  import_staging_rows: { class: "staging", backup: false, deletion: "financial", content: "any", reason: "rows of an import in flight; a backup is read in one transaction and never sees a committed half" },
  history_groups: history,
  history_changes: history,
  history_state: { ...history, reason: "one fixed row (the undo cursor); reset by clearing history_groups" },
};

/** Tables SQLite or the test harness own; never part of the manifest. */
export const INTERNAL_TABLES: ReadonlySet<string> = new Set(["sqlite_sequence", "test_migrations", "_sqlx_migrations"]);

export const tablesWhere = (test: (rule: TableRule, name: string) => boolean): string[] =>
  Object.entries(LOCAL_TABLES).filter(([name, rule]) => test(rule, name)).map(([name]) => name);

/** One `SELECT 1 …` per table whose rows make a database "hold content". */
export const contentQueries = (): string[] => tablesWhere((rule) => rule.content !== "never")
  .map((name) => `SELECT 1 FROM ${name}${LOCAL_TABLES[name].content === "user_rows" ? ` WHERE ${LOCAL_TABLES[name].userRows ?? "1"}` : ""}`);

// ------------------------------------------------------------------------------------------- settings

/** What a `settings` row is. */
export type SettingClass =
  /** Book data or a book preference: travels with backups and copies. */
  | "book"
  /** A record of something the person removed. Travels with backups and copies, and outlives "delete all data". */
  | "removal_record"
  /** Which account owns this file. Never copied from a backup; verified when a copy is opened. */
  | "owner"
  /** Identity or sync position of THIS device's copy: a copy gets its own. */
  | "device"
  /** A command waiting to be sent to the website: stays on the device that made it (a copy would send it twice). */
  | "pending_cloud_write"
  /** A mirror of website data, downloaded again when needed. May hold pending writes (see pendingCloudWrites.ts). */
  | "cloud_cache"
  /** Set and cleared inside one transaction; never at rest. */
  | "transient";

export interface SettingRule {
  /** An exact key, or a prefix ending in `*`. */
  key: string;
  class: SettingClass;
  /** A row with this key makes the database "hold content". */
  content: boolean;
  /** Kept by "delete all data" (the full wipe of a removed database, `forgetName`, keeps only the owner). */
  survivesDelete?: boolean;
  note: string;
}

export const SETTING_RULES: readonly SettingRule[] = [
  { key: "owner_account_id", class: "owner", content: false, survivesDelete: true, note: "the account this database belongs to" },
  { key: "database_name", class: "book", content: true, survivesDelete: true, note: "the name the person gave the database" },
  { key: "currency", class: "book", content: true, note: "the book currency" },
  { key: "book_uuid", class: "book", content: true, note: "random identity of the book (audit log, report preferences)" },
  { key: "month_start_day", class: "book", content: true, note: "budget month start" },
  { key: "web_sync_enabled", class: "book", content: false, survivesDelete: true, note: "whether website statements are downloaded into this book (a preference; '1' by default behaviour)" },
  { key: "web_sync_skip", class: "removal_record", content: true, survivesDelete: true, note: "file hashes of the cloud statements the person removed from this book" },
  { key: "category_seed", class: "book", content: false, note: "which category defaults this book started from (set on first open)" },
  { key: "loan_repayment:*", class: "book", content: true, note: "loan repayment plans, receipts and evidence (recurring/loanLedger.ts)" },
  { key: "budget_template:*", class: "book", content: true, note: "personal budget templates" },
  { key: "account_capture:*", class: "book", content: true, note: "which accounts a reviewed capture created (replay protection)" },
  { key: "assistant.state.*", class: "book", content: false, note: "answer style and feedback given to Billie; also on the website, so a synced copy alone is not content (an unsent one is: assistant.pending.*)" },
  { key: "fx.preferences", class: "book", content: false, note: "currency display preferences downloaded with the rates" },
  { key: "fx.history_before", class: "book", content: false, note: "next date for the rate history download" },
  { key: "fx.history_latest", class: "book", content: false, note: "newest day received in a recent rate batch" },
  { key: "fx.selection_after", class: "book", content: false, note: "cursor for published FX changes already saved in the archive" },
  { key: "fx.selection:*", class: "book", content: false, note: "published FX revision for a date, copied with the offline rate sheets" },
  { key: "fx.archive_version", class: "book", content: false, note: "version of the rates held in fx_snapshots (travels with that table)" },
  { key: "fx.last_success", class: "book", content: false, note: "when the rates in fx_snapshots were last refreshed" },
  { key: "local_transaction_view_revision", class: "device", content: false, note: "invalidates cached transaction rows when their SQLite sources change" },
  { key: "local_journal_generation", class: "device", content: false, note: "distinguishes a restored or re-enabled journal from one being erased" },
  { key: "local_journal_checkpoint", class: "device", content: false, note: "revision and pending source keys of the last journal reconciliation" },
  { key: "report_id", class: "device", content: false, note: "this copy's identity on the website's 'Local databases' cards" },
  { key: "last_synced_at", class: "device", content: false, note: "when this copy last finished Sync Now" },
  { key: "web_sync_version", class: "device", content: false, note: "website download position of this copy" },
  { key: "web_sync_checked_at", class: "device", content: false, note: "when this copy last checked the website" },
  { key: "web_sync_report", class: "device", content: false, note: "what the website downloads into this copy reported (webSyncApply.ts)" },
  { key: "web_sync_pending_notes", class: "device", content: false, note: "notes of a download of this copy, not yet folded into web_sync_report" },
  { key: "reports_sync_cursor", class: "device", content: false, note: "saved-report sync position of this copy (reports/sync.ts)" },
  { key: "cloud_loan_allocation:*", class: "pending_cloud_write", content: true, note: "unsent shared-book loan actions (loanAllocationQueue.ts)" },
  { key: "assistant.pending.*", class: "pending_cloud_write", content: true, note: "assistant preferences waiting to be sent; the value itself is in assistant.state.*" },
  { key: "assistant.remote.*", class: "cloud_cache", content: false, note: "the website's last known assistant preferences" },
  { key: "website_tag_rule_book", class: "cloud_cache", content: false, note: "website tag rules mirror" },
  { key: "website_account_categories", class: "cloud_cache", content: false, note: "website account groups mirror; pending edits inside it count as content" },
  { key: "website_account_tags", class: "cloud_cache", content: false, note: "website account tags mirror; pending edits inside it count as content" },
  { key: "website_user_institutions", class: "cloud_cache", content: false, note: "website institutions mirror; pending edits inside it count as content" },
  { key: "website_market_prices", class: "cloud_cache", content: false, note: "downloaded crypto prices" },
  { key: "baie_knowledge", class: "cloud_cache", content: false, note: "downloaded categorization knowledge, bound to the owner" },
  { key: "tax_snapshot:*", class: "cloud_cache", content: false, note: "last Tax snapshot per year for offline use, bound to the owner" },
  { key: "audit_purge", class: "transient", content: false, note: "set while 'delete all data' empties the append-only log" },
  { key: "loan_repayment:sentinel", class: "book", content: false, note: "fixed guard row the loan transactions test against; not a plan" },
];

const exact = new Map(SETTING_RULES.filter((rule) => !rule.key.endsWith("*")).map((rule) => [rule.key, rule]));
const prefixes = SETTING_RULES.filter((rule) => rule.key.endsWith("*")).map((rule) => ({ prefix: rule.key.slice(0, -1), rule }))
  .sort((a, b) => b.prefix.length - a.prefix.length);

/** The rule for a settings key, or null when the key is not classified (the manifest test refuses that). */
export function settingRule(key: string): SettingRule | null {
  return exact.get(key) ?? prefixes.find(({ prefix }) => key.startsWith(prefix))?.rule ?? null;
}

/** Travels with a backup or an opened copy. An unclassified key travels: losing book data is the worse mistake. */
export const TRAVELLING_CLASSES: ReadonlySet<SettingClass> = new Set<SettingClass>(["book", "removal_record"]);
export const settingTravels = (key: string): boolean => {
  const rule = settingRule(key);
  return !rule || TRAVELLING_CLASSES.has(rule.class);
};

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** SQL over a `key` column that is true for the keys matched by `rules`. */
function keysSql(rules: readonly SettingRule[], column: string): string {
  const names = rules.filter((rule) => !rule.key.endsWith("*")).map((rule) => quote(rule.key));
  const globs = rules.filter((rule) => rule.key.endsWith("*")).map((rule) => `${column} GLOB ${quote(rule.key.replace(/[[\]?]/g, "[$&]"))}`);
  const parts = [...(names.length ? [`${column} IN (${names.join(", ")})`] : []), ...globs];
  return parts.length ? `(${parts.join(" OR ")})` : "0";
}

/** An exact-key rule that a prefix rule of another kind also matches must win: it is excluded from the prefix side. */
function shadowed(kept: readonly SettingRule[], column: string): string {
  const other = SETTING_RULES.filter((rule) => !kept.includes(rule) && !rule.key.endsWith("*") && kept.some((k) => k.key.endsWith("*") && rule.key.startsWith(k.key.slice(0, -1))));
  return other.length ? ` AND ${column} NOT IN (${other.map((rule) => quote(rule.key)).join(", ")})` : "";
}

const selecting = (test: (rule: SettingRule) => boolean) => (column = "key"): string => {
  const kept = SETTING_RULES.filter(test);
  return `(${keysSql(kept, column)}${shadowed(kept, column)})`;
};

/** SQL: settings that do NOT travel with a backup or a copy (everything classified outside book / removal_record). */
export const stationarySettingsSql = selecting((rule) => !TRAVELLING_CLASSES.has(rule.class));
/** SQL: settings that make a database "hold content". */
export const contentSettingsSql = selecting((rule) => rule.content);
/** SQL: settings "delete all data" keeps. */
export const survivingSettingsSql = selecting((rule) => rule.survivesDelete === true);
