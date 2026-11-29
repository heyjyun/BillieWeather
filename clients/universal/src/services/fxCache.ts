import { validateFxSnapshot, type FxSnapshot } from "@billie/finance-core";
import type { SqlDriver } from "./store";

export class FxCache {
  constructor(private db: SqlDriver) {}

  async save(sheet: FxSnapshot, synchronizedAt: string, pinned = false): Promise<void> {
    validateFxSnapshot(sheet);
    const time = new Date(synchronizedAt).toISOString();
    await this.db.execute(
      "INSERT INTO fx_snapshots(id,effective_on,synchronized_at,snapshot,pinned) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET pinned = MAX(fx_snapshots.pinned,excluded.pinned)",
      [sheet.id, sheet.effective_on, time, JSON.stringify(sheet), pinned ? 1 : 0],
    );
    await this.db.execute("DELETE FROM fx_snapshots WHERE pinned=0 AND id NOT IN (SELECT id FROM fx_snapshots WHERE pinned=0 ORDER BY effective_on DESC,synchronized_at DESC,id DESC LIMIT 32)");
  }

  async asOf(day: string, id?: string): Promise<FxSnapshot | null> {
    const rows = await this.db.select<{snapshot: string}>(
      "SELECT snapshot FROM fx_snapshots WHERE effective_on <= $1 AND ($2 IS NULL OR id=$2) ORDER BY effective_on DESC,synchronized_at DESC,id DESC LIMIT 1",
      [day, id ?? null],
    );
    if (!rows.length) return null;
    const sheet: FxSnapshot = JSON.parse(rows[0].snapshot);
    validateFxSnapshot(sheet);
    return sheet;
  }
}
