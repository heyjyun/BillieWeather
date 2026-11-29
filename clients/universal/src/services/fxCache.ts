import { validateFxSnapshot, type FxSnapshot } from "@billie/finance-core";
import type { SqlDriver } from "./store";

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

export class FxCache {
  constructor(private db: SqlDriver) {}

  async save(sheet: FxSnapshot, synchronizedAt: string, pinned = false): Promise<void> {
    await this.saveBatch([{snapshot: sheet, synchronized_at: synchronizedAt}], pinned);
  }

  async saveBatch(records: Array<{snapshot: FxSnapshot; synchronized_at: string}>, pinned = false): Promise<void> {
    if (!records.length) return;
    const inserts = await Promise.all(records.map(async ({snapshot, synchronized_at}) => {
      await verify(snapshot);
      return {sql: "INSERT INTO fx_snapshots(id,effective_on,synchronized_at,snapshot,pinned) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET pinned=MAX(fx_snapshots.pinned,excluded.pinned)",
        params: [snapshot.id, snapshot.effective_on, new Date(synchronized_at).toISOString(), JSON.stringify(snapshot), pinned ? 1 : 0]};
    }));
    await this.db.transaction([...inserts,
      {sql: "DELETE FROM fx_snapshots WHERE pinned=0 AND id NOT IN (SELECT id FROM fx_snapshots WHERE pinned=0 ORDER BY effective_on DESC,synchronized_at DESC,id DESC LIMIT 32)", params: []},
    ]);
  }

  async asOf(day: string, id?: string): Promise<FxSnapshot | null> {
    const rows = await this.db.select<{snapshot: string}>(
      "SELECT snapshot FROM fx_snapshots WHERE effective_on <= $1 AND ($2 IS NULL OR id=$2) ORDER BY effective_on DESC,(json_extract(snapshot,'$.provider')='Frankfurter') DESC,synchronized_at DESC,id DESC LIMIT 32",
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
