// The last Tax snapshot per tax year, kept for offline use in the signed-in account's own database (the
// `settings` table of the SQLite book that FinanceProvider opens for this owner only, like the BAIE
// knowledge cache in store.ts). Another account never opens this database; each entry also names its
// owner and is ignored for anyone else. Resetting the book's data clears it with the other settings.
import type { SqlDriver } from "../store";
import { parseSnapshot, type TaxSnapshot } from "./snapshot";

const PREFIX = "tax_snapshot:";
const keyFor = (year: number) => `${PREFIX}${year}`;
const LAST = `${PREFIX}last_year`;

export interface CachedTaxSnapshot { snapshot: TaxSnapshot; savedAt: string }

export class TaxCache {
  constructor(private db: SqlDriver, private owner: string) {}

  async save(snapshot: TaxSnapshot, savedAt = new Date().toISOString()): Promise<void> {
    const value = JSON.stringify({ owner: this.owner, saved_at: savedAt, snapshot });
    await this.db.transaction([
      { sql: "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params: [keyFor(snapshot.year), value] },
      { sql: "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params: [LAST, JSON.stringify({ owner: this.owner, year: snapshot.year })] },
    ]);
  }

  /** The cached snapshot for a year (or the year last viewed), or null when there is none for this owner. */
  async load(year: number | null): Promise<CachedTaxSnapshot | null> {
    let wanted = year;
    if (wanted === null) {
      const [last] = await this.db.select<{ value: string }>("SELECT value FROM settings WHERE key = $1", [LAST]);
      try {
        const parsed = last ? JSON.parse(last.value) as { owner?: unknown; year?: unknown } : null;
        wanted = parsed && parsed.owner === this.owner && Number.isSafeInteger(parsed.year) ? parsed.year as number : null;
      } catch { wanted = null; }
      if (wanted === null) return null;
    }
    const [row] = await this.db.select<{ value: string }>("SELECT value FROM settings WHERE key = $1", [keyFor(wanted)]);
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value) as { owner?: unknown; saved_at?: unknown; snapshot?: unknown };
      const snapshot = parseSnapshot(parsed.snapshot);
      if (parsed.owner !== this.owner || typeof parsed.saved_at !== "string" || !snapshot || snapshot.year !== wanted) return null;
      return { snapshot, savedAt: parsed.saved_at };
    } catch {
      return null; // A damaged entry is treated as no cache, never shown half-read.
    }
  }

  async clear(): Promise<void> {
    await this.db.execute("DELETE FROM settings WHERE key LIKE $1", [`${PREFIX}%`]);
  }
}
