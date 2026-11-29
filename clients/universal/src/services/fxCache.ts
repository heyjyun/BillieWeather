import { validateFxSnapshot, type FxSnapshot } from "@billie/finance-core";
import type { SqlDriver } from "./store";

export async function fxSnapshotId(sheet: FxSnapshot): Promise<string> {
  const pairs = (object: Record<string,string>) => Object.keys(object).sort().map(key => [key, object[key]]);
  const content = JSON.stringify([sheet.provider, sheet.base, sheet.effective_on, pairs(sheet.rates), pairs(sheet.observed_on)]);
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
    await verify(sheet);
    const time = new Date(synchronizedAt).toISOString();
    await this.db.transaction([
      {sql: "INSERT INTO fx_snapshots(id,effective_on,synchronized_at,snapshot,pinned) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET pinned=MAX(fx_snapshots.pinned,excluded.pinned)",
       params: [sheet.id, sheet.effective_on, time, JSON.stringify(sheet), pinned ? 1 : 0]},
      {sql: "DELETE FROM fx_snapshots WHERE pinned=0 AND id NOT IN (SELECT id FROM fx_snapshots WHERE pinned=0 ORDER BY effective_on DESC,synchronized_at DESC,id DESC LIMIT 32)", params: []},
    ]);
  }

  async asOf(day: string, id?: string): Promise<FxSnapshot | null> {
    const rows = await this.db.select<{snapshot: string}>(
      "SELECT snapshot FROM fx_snapshots WHERE effective_on <= $1 AND ($2 IS NULL OR id=$2) ORDER BY effective_on DESC,synchronized_at DESC,id DESC LIMIT 1",
      [day, id ?? null],
    );
    if (!rows.length) return null;
    const sheet: FxSnapshot = JSON.parse(rows[0].snapshot);
    await verify(sheet);
    return sheet;
  }
}
