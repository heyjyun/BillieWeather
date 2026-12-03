import { readSharedClassification, SharedChangeError, writeSharedClassification, type ClassificationKind, type SharedChange, type SharedRow } from "./cloudAccountClassification";
import type { FinanceStore } from "./store";

export type SharedCache = { rows: SharedRow[]; etag?: string; pending?: SharedChange; conflict?: boolean };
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
    if (options.discard) await save({ ...cached, pending: undefined, conflict: false });
    if (options.change) {
      if (cached.pending) throw new Error("pending_change");
      await save({ ...cached, pending: options.change, conflict: false });
    }
    if (!token || (options.pendingOnly && (!cached.pending || cached.conflict))) return cached;
    if (cached.pending && !cached.conflict) {
      try {
        await writeSharedClassification(token, kind, cached.pending);
        await save({ ...cached, pending: undefined, conflict: false, etag: undefined });
      } catch (error) {
        if (!(error instanceof SharedChangeError) || ![404, 409, 422].includes(error.status)) return cached;
        if (error.status === 404 && cached.pending.action === "remove") await save({ ...cached, pending: undefined, etag: undefined });
        else await save({ ...cached, conflict: true, etag: undefined });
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
