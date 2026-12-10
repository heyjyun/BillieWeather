import { readSharedClassification, SharedChangeError, writeSharedClassification, type ClassificationKind, type SharedChange, type SharedRow } from "./cloudAccountClassification";
import type { FinanceStore } from "./store";

/** `conflict`: the website refused the pending change as sent; `reason` is `http_<status>`. The change stays
 * visible until the person discards it. */
export type SharedCache = { rows: SharedRow[]; etag?: string; pending?: SharedChange; conflict?: boolean; reason?: string };

/**
 * Whether the website's current rows already show what a refused change asked for. A revision-checked write
 * whose reply was lost is refused when it is sent again (the first delivery changed the revision, or removed
 * the row): that is not a conflict, the change is simply done. A create carries its own uuid and is replayed
 * by the website, so a refused create is never "already done".
 */
export function changeAlreadyApplied(change: SharedChange, rows: readonly SharedRow[]): boolean {
  if (change.action === "create" || change.action === "defaults") return false;
  const row = rows.find(item => item.id === change.id);
  switch (change.action) {
    case "rename": return row?.name === change.name;
    case "hidden": return row !== undefined && (row.hidden ?? false) === change.hidden;
    case "remove": return row === undefined;
    case "merge": return row === undefined && change.target !== null && rows.some(item => item.id === change.target);
    case "move": return row !== undefined && (row.parent_id ?? null) === change.target;
  }
}
const idle = (): SharedCache => ({ rows: [] });
type Book = Pick<FinanceStore, "owner" | "sql">;
const tails = new WeakMap<Book["sql"], Promise<unknown>>();

export async function readClassificationCache(store: Book, owner: string, kind: ClassificationKind): Promise<SharedCache> {
  if (await store.owner() !== owner) throw new Error("wrong_owner");
  const [entry] = await store.sql.select<{ value: string }>("SELECT value FROM settings WHERE key=?", ["website_" + kind]);
  if (!entry) return idle();
  const cached = JSON.parse(entry.value);
  return cached.owner === owner ? cached.data : idle();
}

/** Serialize explicit cloud edits and their local outbox, including simultaneous reconnect and UI requests. */
export function synchronizeClassification(store: Book, owner: string, kind: ClassificationKind, token: string | null,
  options: { change?: SharedChange; discard?: boolean; pendingOnly?: boolean } = {}): Promise<SharedCache> {
  const run = async (): Promise<SharedCache> => {
    let cached = await readClassificationCache(store, owner, kind);
    const save = async (data: SharedCache) => {
      await store.sql.execute("INSERT INTO settings (key,value) SELECT ?,? WHERE EXISTS (SELECT 1 FROM settings WHERE key='owner_account_id' AND value=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        ["website_" + kind, JSON.stringify({ owner, data }), owner]);
      cached = data;
    };
    if (options.discard) await save({ ...cached, pending: undefined, conflict: false, reason: undefined });
    if (options.change) {
      if (cached.pending) throw new Error("pending_change");
      await save({ ...cached, pending: options.change, conflict: false, reason: undefined });
    }
    if (!token || (options.pendingOnly && (!cached.pending || cached.conflict))) return cached;
    if (cached.pending && !cached.conflict) {
      try {
        await writeSharedClassification(token, kind, cached.pending);
        await save({ ...cached, pending: undefined, conflict: false, etag: undefined });
      } catch (error) {
        // The network, an expired login, a rate limit or a failing server say nothing about the change: it stays
        // pending and is sent again. Any other 4xx is the website's answer to this change.
        if (!(error instanceof SharedChangeError) || error.status < 400 || error.status >= 500 || [401, 408, 425, 429].includes(error.status)) return cached;
        // Read what the website has now before calling it a conflict (a lost reply looks exactly like one).
        let fresh: Awaited<ReturnType<typeof readSharedClassification>>;
        try {
          fresh = await readSharedClassification(token, kind);
        } catch {
          return cached;
        }
        if (!fresh) return cached;
        if (changeAlreadyApplied(cached.pending, fresh.rows)) await save({ ...cached, ...fresh, pending: undefined, conflict: false, reason: undefined });
        else await save({ ...cached, ...fresh, conflict: true, reason: "http_" + error.status });
        return cached;
      }
    }
    const changed = await readSharedClassification(token, kind, cached.etag);
    if (changed) await save({ ...cached, ...changed });
    return cached;
  };
  const result = (tails.get(store.sql) ?? Promise.resolve()).then(run, run);
  tails.set(store.sql, result.catch(() => undefined));
  return result;
}
