import { validateFxSnapshot, type FxSnapshot } from "@billie/finance-core";
import type { SqlDriver, SqlStatement } from "./store";

export async function fxSnapshotId(sheet: FxSnapshot): Promise<string> {
  const pairs = (object: Record<string,string>) => Object.keys(object).sort().map(key => [key, object[key]]);
  const fields = [sheet.provider, sheet.base, sheet.effective_on, pairs(sheet.rates), pairs(sheet.observed_on)];
  if (sheet.quote_dates) fields.push(pairs(sheet.quote_dates));
  const content = JSON.stringify(fields);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function verify(sheet: FxSnapshot) {
  validateFxSnapshot(sheet);
  if (sheet.id !== await fxSnapshotId(sheet)) throw new Error("corrupt_fx_snapshot");
}

export interface FxArchiveRecord { snapshot: FxSnapshot; synchronized_at: string; selection_revision?: number }

/** One page of the website's rate history: `history_before` is the cursor of the next (older) page, null at the end. */
export interface FxHistoryPage { history?: FxArchiveRecord[]; history_before?: string | null }
export interface FxSelectionPage { selections?: FxArchiveRecord[]; selection_after?: number }

const SELECTION_CURSOR = "fx.selection_after";
const SELECTION_KEY = "fx.selection:";
const validSelection = "CASE WHEN json_valid(value) THEN value END";
const preferredFirst = `(id = (SELECT json_extract(${validSelection}, '$.id') FROM settings
  WHERE key = '${SELECTION_KEY}' || fx_snapshots.effective_on)) DESC`;

// Retention (PWA-035). The newest 32 unpinned revisions are kept as they are (the website's current batch, with
// same-day corrections). Below that, one sheet per day stays for good: the one a valuation of that day would use
// (the published choice, then the preferred provider and latest revision), so a dated report can still value an old entry. Only superseded
// revisions of a day are removed. Pinned sheets are never removed.
const COMPACT = {sql: `DELETE FROM fx_snapshots WHERE pinned=0
  AND id NOT IN (SELECT id FROM fx_snapshots WHERE pinned=0 ORDER BY effective_on DESC,synchronized_at DESC,id DESC LIMIT 32)
  AND id NOT IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY effective_on
    ORDER BY ${preferredFirst},(json_extract(snapshot,'$.provider')='Frankfurter') DESC,synchronized_at DESC,id DESC) AS best FROM fx_snapshots) WHERE best=1)`, params: []};

const pendingHistory = new WeakMap<SqlDriver, Promise<void>>();
const pendingSelections = new WeakMap<SqlDriver, Promise<void>>();

export class FxCache {
  constructor(private db: SqlDriver) {}

  async save(sheet: FxSnapshot, synchronizedAt: string, pinned = false): Promise<void> {
    await this.saveBatch([{snapshot: sheet, synchronized_at: synchronizedAt}], pinned);
  }

  async saveBatch(records: FxArchiveRecord[], pinned = false): Promise<void> {
    if (records.length) await this.db.transaction([...await this.inserts(records, pinned), COMPACT]);
  }

  private async inserts(records: FxArchiveRecord[], pinned: boolean): Promise<SqlStatement[]> {
    const batches = await Promise.all(records.map(async ({snapshot, synchronized_at, selection_revision}) => {
      await verify(snapshot);
      const statements: SqlStatement[] = [{sql: "INSERT INTO fx_snapshots(id,effective_on,synchronized_at,snapshot,pinned) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET pinned=MAX(fx_snapshots.pinned,excluded.pinned)",
        params: [snapshot.id, snapshot.effective_on, new Date(synchronized_at).toISOString(), JSON.stringify(snapshot), pinned ? 1 : 0]}];
      if (typeof selection_revision === "number" && Number.isSafeInteger(selection_revision) && selection_revision > 0) {
        statements.push({
          sql: `INSERT INTO settings(key,value) VALUES (?,?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value
            WHERE COALESCE(CAST(json_extract(${validSelection}, '$.revision') AS INTEGER), 0) < ?`,
          params: [SELECTION_KEY + snapshot.effective_on, JSON.stringify({id: snapshot.id, revision: selection_revision}), selection_revision],
        });
      }
      return statements;
    }));
    return batches.flat();
  }

  /** Seed a history walk on first refresh, or restart it across a gap after a long offline period. */
  async saveRecent(records: FxArchiveRecord[]): Promise<void> {
    if (!records.length) return;
    const days = records.map(record => record.snapshot.effective_on).sort();
    const oldest = days[0], newest = days[days.length - 1];
    const inserts = await this.inserts(records, false);
    // Include the boundary day. The recent batch may contain only some of that day's revisions.
    const before = new Date(Date.parse(oldest + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
    await this.db.transaction([
      ...inserts, COMPACT,
      {sql: `INSERT OR REPLACE INTO settings(key,value) SELECT 'fx.history_before', ?
        WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key='fx.history_latest' AND value >= ?)`, params: [before, oldest]},
      {sql: `INSERT INTO settings(key,value) VALUES('fx.history_latest',?)
        ON CONFLICT(key) DO UPDATE SET value=MAX(settings.value,excluded.value)`, params: [newest]},
    ]);
  }

  /** Several mounted pages may refresh the same database together. Share one walk per database. */
  resumeHistory(fetchPage: (before: string) => Promise<FxHistoryPage>): Promise<void> {
    const pending = pendingHistory.get(this.db);
    if (pending) return pending;
    const walk = this.advanceHistory(fetchPage).finally(() => pendingHistory.delete(this.db));
    pendingHistory.set(this.db, walk);
    return walk;
  }

  private async advanceHistory(fetchPage: (before: string) => Promise<FxHistoryPage>): Promise<void> {
    const [row] = await this.db.select<{value: string}>("SELECT value FROM settings WHERE key='fx.history_before'");
    if (!row?.value) return;
    const next = await this.backfill(fetchPage, row.value);
    if (next !== null && next !== row.value) {
      // A recent batch may have discovered a newer gap while this page was in flight.
      await this.db.execute("UPDATE settings SET value=? WHERE key='fx.history_before' AND value=?", [next, row.value]);
    }
  }

  /**
   * Fills the archive backwards from the website's paged history (`GET fx?archive=1&before=DAY`, one sheet per
   * day, newest first), so entries older than this device's first refresh can be valued too. `before` is where
   * the previous call stopped (null: start below the oldest day held). Returns where to continue: a day, "" when
   * the website has nothing older, or the unchanged cursor when the server does not offer history. A sheet that
   * fails verification is left out and the walk goes on: one bad sheet cannot stop the rest. Progress is the
   * caller's to store after each call, so an interrupted backfill resumes instead of starting over.
   */
  async backfill(fetchPage: (before: string) => Promise<FxHistoryPage>, before: string | null, maxPages = 4): Promise<string | null> {
    let cursor = before;
    if (cursor === "") return "";
    if (cursor === null) {
      const [oldest] = await this.db.select<{day: string | null}>("SELECT min(effective_on) AS day FROM fx_snapshots");
      if (!oldest?.day) return null; // nothing held yet: the regular refresh comes first
      cursor = oldest.day;
    }
    for (let page = 0; page < maxPages; page++) {
      const reply = await fetchPage(cursor);
      if (!Array.isArray(reply.history)) return cursor; // an older server
      const valid: FxArchiveRecord[] = [];
      for (const record of reply.history) {
        try {
          await verify(record.snapshot);
          if (!Number.isNaN(Date.parse(record.synchronized_at)) && record.snapshot.effective_on < cursor) valid.push(record);
        } catch { /* left out; see above */ }
      }
      await this.saveBatch(valid);
      const next = reply.history_before;
      // The cursor only ever moves to an earlier day: retry a repeating or malformed answer on the next refresh.
      if (next === null) return "";
      if (typeof next !== "string" || !/^\d{4}-\d\d-\d\d$/.test(next) || next >= cursor) return cursor;
      cursor = next;
    }
    return cursor;
  }

  /** Download published changes even for dates that are older than the recent archive. */
  resumeSelections(through: number, fetchPage: (after: number) => Promise<FxSelectionPage>): Promise<void> {
    const pending = pendingSelections.get(this.db);
    if (pending) return pending;
    const walk = this.advanceSelections(through, fetchPage).finally(() => pendingSelections.delete(this.db));
    pendingSelections.set(this.db, walk);
    return walk;
  }

  private async advanceSelections(through: number, fetchPage: (after: number) => Promise<FxSelectionPage>): Promise<void> {
    const [row] = await this.db.select<{value: string}>("SELECT value FROM settings WHERE key = ?", [SELECTION_CURSOR]);
    const stored = Number(row?.value);
    let after = Number.isSafeInteger(stored) && stored >= 0 ? stored : 0;
    for (let page = 0; page < 4 && after < through; page += 1) {
      const reply = await fetchPage(after);
      if (!Array.isArray(reply.selections) || !reply.selections.length) return;
      let next = after;
      for (const item of reply.selections) {
        const revision = item.selection_revision;
        if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision <= next) return;
        next = revision;
      }
      if (reply.selection_after !== next) return;
      // An interrupted download may replay this page. Its rows, selections and cursor
      // are committed together and a newer archive response cannot be undone by it.
      await this.db.transaction([
        ...await this.inserts(reply.selections, false), COMPACT,
        {sql: `INSERT INTO settings(key,value) VALUES (?,?)
          ON CONFLICT(key) DO UPDATE SET value=MAX(CAST(settings.value AS INTEGER), CAST(excluded.value AS INTEGER))`,
          params: [SELECTION_CURSOR, String(next)]},
      ]);
      after = next;
    }
  }

  async asOf(day: string, id?: string): Promise<FxSnapshot | null> {
    const rows = await this.db.select<{snapshot: string}>(
      `SELECT snapshot FROM fx_snapshots WHERE effective_on <= $1 AND ($2 IS NULL OR id=$2)
        ORDER BY effective_on DESC,${preferredFirst},(json_extract(snapshot,'$.provider')='Frankfurter') DESC,synchronized_at DESC,id DESC LIMIT 32`,
      [day, id ?? null],
    );
    for (const row of rows) {
      try {
        const sheet: FxSnapshot = JSON.parse(row.snapshot);
        await verify(sheet);
        return sheet;
      } catch { /* A damaged revision cannot displace the last valid sheet. */ }
    }
    return null;
  }
}
