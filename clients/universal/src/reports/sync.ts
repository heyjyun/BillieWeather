// Reports 2.0 desktop ↔ cloud sync of saved report definitions and personal templates
// (docs/architecture/reports-2.md §Persistence and sync; server: app/services/finance/reports/sync.rb,
// app/controllers/client_api/v1/reports_controller.rb). Snapshots and export history never leave the
// device; only `report_definitions` rows (local SQLite migration 0035) sync.
//
// Contract with the server:
// - `revision` (cloud lock_version) is the optimistic-concurrency token. `remote_revision` is the last
//   server revision this device has seen for a row (null = never synced). A push whose `baseRevision`
//   is stale comes back as a CONFLICT and is never silently applied on either side: the local row is
//   overwritten with the server's copy (so this device converges with the cloud), and the edit that lost
//   is kept as a brand-new row (new uuid, "(local copy)" title) which is itself unsynced and goes up as
//   a new report next time.
// - Deletes are tombstones (`deleted_at`) and sync like any other change. Editing a tombstone without
//   `restore: true` comes back `rejected` with `error: "deleted"`; this device just adopts the tombstone.
// - Pull pages oldest-first by `updated_at`; the cursor (`reports_sync_cursor` in `settings`) only moves
//   forward once a full pull pass (every page) has applied cleanly.
//
// Note on the local `revision` column: it is a LOCAL edit counter used by localStore.ts's own optimistic
// concurrency (a save must carry the revision it was loaded at); it is unrelated to the server's
// `revision`. Whenever sync overwrites a row's content, it bumps this counter too, so a save in flight
// against the old content is correctly refused as stale by localStore.ts, exactly like any other race.
import { API_ORIGIN } from "../services/account";
import { randomId } from "../services/ids";
import type { SqlDriver } from "../services/store";

const PATH = "/api/client/v1/reports/sync";
const CURSOR_KEY = "reports_sync_cursor";
const MAX_CHANGES = 200;

const LOCAL_COLUMNS = "uuid, kind, status, title, origin, template_key, template_version, definition, revision, remote_revision, synced_at, deleted_at, updated_at";

interface LocalRow {
  uuid: string;
  kind: string;
  status: string;
  title: string;
  origin: string;
  template_key: string | null;
  template_version: number | null;
  definition: string;
  revision: number;
  remote_revision: number | null;
  synced_at: string | null;
  deleted_at: string | null;
  updated_at: string;
}

interface ServerDefinition {
  uuid: string;
  kind: string;
  status: string;
  title: string;
  origin: string;
  templateKey: string | null;
  templateVersion: number | null;
  definition: unknown;
  revision: number | null;
  updatedAt: string;
  deletedAt: string | null;
}

interface PushResponse {
  applied: Array<{ uuid: string; revision: number | null; deleted?: boolean }>;
  conflicts: Array<{ uuid: string; server: ServerDefinition }>;
  rejected: Array<{ uuid: string; error: string; server?: ServerDefinition }>;
  serverTime: string;
}

interface PullResponse {
  definitions: ServerDefinition[];
  serverTime: string;
  more: boolean;
}

export interface ReportsSyncOptions {
  /** ISO timestamp source (tests pin it). */
  now?: () => string;
  /** uuid source for conflict copies (tests pin it). */
  uuid?: () => string;
  /** Server origin (tests point this at a mock). */
  origin?: string;
  /** Backoff schedule (ms) after a failed round: one retry per entry, in order, then give up. Default
   * backs off a flaky connection instead of hammering it; tests override to an empty/instant schedule. */
  retryDelaysMs?: number[];
  /** Replaces the real timer for a scheduled retry (tests pin it to resolve immediately). */
  wait?: (ms: number) => Promise<void>;
}

export interface ReportsSyncResult {
  push: { applied: number; conflicts: number; rejected: Array<{ uuid: string; error: string }> };
  pull: { applied: number; conflicts: number };
}

export interface ReportsSync {
  /** Push dirty local rows only. Exposed separately from `sync()` so a caller (or a test) can run one leg
   * without the other — e.g. to see how `pull()` resolves a local edit that was never pushed. */
  push(): Promise<ReportsSyncResult["push"]>;
  /** Pull remote changes only, following pagination to completion. */
  pull(): Promise<ReportsSyncResult["pull"]>;
  /** `push()` then `pull()`, as one result. */
  sync(): Promise<ReportsSyncResult>;
  /** Stops any retry this instance has scheduled and makes the next one fail immediately instead of
   * backing off again; an attempt already in flight on the network still finishes on its own. Call this
   * when the caller is about to discard the instance (e.g. an auth change replaces the whole backend),
   * so a stale retry loop never keeps running, or races a new instance, against the same local rows. */
  cancel(): void;
  /** Notified after a `push`/`pull`/`sync` call actually changes a local row's visible content (a pulled
   * change, or a conflict resolved during push) — never merely because a call ran. UI that lists saved
   * reports can use this to refetch without polling. Returns an unsubscribe function. */
  onDataChanged(listener: () => void): () => void;
}

function schemaVersionOf(definition: unknown): string {
  const schema = (definition as { schema?: unknown } | null)?.schema;
  return typeof schema === "string" ? schema : "unknown";
}

/** `title` trimmed to the 160-char column limit with the copy suffix always kept. */
function copyTitle(title: string, suffix: string): string {
  const combined = title + suffix;
  return combined.length <= 160 ? combined : title.slice(0, Math.max(0, 160 - suffix.length)) + suffix;
}

async function request<T>(origin: string, getToken: () => string | null, suffix: string, method: string, body?: object): Promise<T> {
  const token = getToken();
  if (!token) throw new Error("signed_out");
  const response = await fetch(origin + PATH + suffix, {
    method,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + token,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error("reports_sync_failed");
  return (await response.json()) as T;
}

async function getCursor(sql: SqlDriver): Promise<string | null> {
  const [row] = await sql.select<{ value: string }>("SELECT value FROM settings WHERE key = ?", [CURSOR_KEY]);
  return row ? String(row.value) : null;
}

async function setCursor(sql: SqlDriver, value: string): Promise<void> {
  await sql.execute("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [CURSOR_KEY, value]);
}

function buildChange(row: LocalRow): Record<string, unknown> {
  const change: Record<string, unknown> = {
    uuid: row.uuid,
    kind: row.kind,
    status: row.status,
    title: row.title,
    origin: row.origin,
    templateKey: row.template_key,
    templateVersion: row.template_version,
    definition: JSON.parse(row.definition),
    baseRevision: row.remote_revision,
  };
  if (row.deleted_at) change.deleted = true;
  return change;
}

/** Writes (or inserts) the row for `server.uuid` to match the server's copy exactly. `bumpRevision` advances
 * the local optimistic-concurrency counter so an in-flight local save against the old content is refused. */
async function upsertFromServer(sql: SqlDriver, now: () => string, server: ServerDefinition, bumpRevision: boolean): Promise<void> {
  const parsed = (server.definition && typeof server.definition === "object") ? { ...(server.definition as Record<string, unknown>) } : {};
  parsed.id = server.uuid;
  const document = JSON.stringify(parsed);
  const schemaVersion = schemaVersionOf(parsed);
  const at = now();
  const [existing] = await sql.select<{ revision: number }>("SELECT revision FROM report_definitions WHERE uuid = ?", [server.uuid]);
  if (existing) {
    const nextRevision = bumpRevision ? Number(existing.revision) + 1 : Number(existing.revision);
    await sql.execute(
      `UPDATE report_definitions SET kind = ?, status = ?, title = ?, schema_version = ?, template_key = ?, template_version = ?, origin = ?,
         definition = ?, revision = ?, remote_revision = ?, synced_at = ?, deleted_at = ?, updated_at = ? WHERE uuid = ?`,
      [server.kind, server.status, server.title, schemaVersion, server.templateKey, server.templateVersion, server.origin, document,
        nextRevision, server.revision, at, server.deletedAt, server.updatedAt, server.uuid]);
  } else {
    await sql.execute(
      `INSERT INTO report_definitions (uuid, kind, status, title, schema_version, template_key, template_version, origin, definition,
         revision, remote_revision, synced_at, deleted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [server.uuid, server.kind, server.status, server.title, schemaVersion, server.templateKey, server.templateVersion, server.origin, document,
        server.revision, server.revision, at, server.deletedAt, server.updatedAt, server.updatedAt]);
  }
}

/** Preserves a local edit that lost a conflict as an independent, still-unsynced row. */
async function insertLocalCopy(sql: SqlDriver, now: () => string, uuidFn: () => string, local: LocalRow): Promise<string> {
  const newUuid = uuidFn();
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(local.definition) as Record<string, unknown>; } catch { parsed = {}; }
  parsed.id = newUuid;
  const document = JSON.stringify(parsed);
  const schemaVersion = schemaVersionOf(parsed);
  const title = copyTitle(local.title, " (local copy)");
  const at = now();
  await sql.execute(
    `INSERT INTO report_definitions (uuid, kind, status, title, schema_version, template_key, template_version, origin, definition,
       revision, remote_revision, synced_at, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?)`,
    [newUuid, local.kind, local.status, title, schemaVersion, local.template_key, local.template_version, local.origin, document, at, at]);
  return newUuid;
}

/** A conflict (push or pull): the server's copy wins for `local.uuid`; whatever this device had that lost
 * is kept as a new, still-unsynced row — unless the losing local change was itself a delete, in which case
 * there is no edit worth preserving and the row simply converges to the server's (newer) live content. */
async function resolveConflict(sql: SqlDriver, now: () => string, uuidFn: () => string, local: LocalRow, server: ServerDefinition): Promise<void> {
  await upsertFromServer(sql, now, server, true);
  if (!local.deleted_at) await insertLocalCopy(sql, now, uuidFn, local);
}

async function pushImpl(sql: SqlDriver, now: () => string, uuidFn: () => string, origin: string, getToken: () => string | null, result: ReportsSyncResult): Promise<void> {
  const dirty = await sql.select<LocalRow>(`SELECT ${LOCAL_COLUMNS} FROM report_definitions WHERE synced_at IS NULL OR updated_at > synced_at ORDER BY updated_at ASC`);
  for (let offset = 0; offset < dirty.length; offset += MAX_CHANGES) {
    const batch = dirty.slice(offset, offset + MAX_CHANGES);
    const byUuid = new Map(batch.map((row) => [row.uuid, row]));
    const response = await request<PushResponse>(origin, getToken, "", "POST", { changes: batch.map(buildChange) });
    const at = now();
    for (const applied of response.applied) {
      await sql.execute("UPDATE report_definitions SET remote_revision = ?, synced_at = ? WHERE uuid = ?", [applied.revision, at, applied.uuid]);
      result.push.applied++;
    }
    for (const conflict of response.conflicts) {
      const local = byUuid.get(conflict.uuid);
      if (local) await resolveConflict(sql, now, uuidFn, local, conflict.server);
      result.push.conflicts++;
    }
    for (const rejected of response.rejected) {
      // The change we sent never asked to resurrect a tombstone (this device has no restore feature yet),
      // so a "deleted" rejection always means the server already carries a tombstone this device hasn't
      // seen: adopt it so both sides agree, rather than leaving the row stuck dirty forever.
      if (rejected.error === "deleted" && rejected.server) {
        await sql.execute("UPDATE report_definitions SET deleted_at = ?, remote_revision = ?, synced_at = ? WHERE uuid = ?",
          [rejected.server.deletedAt ?? at, rejected.server.revision, at, rejected.uuid]);
      }
      result.push.rejected.push({ uuid: rejected.uuid, error: rejected.error });
    }
  }
}

async function pullPage(sql: SqlDriver, now: () => string, uuidFn: () => string, origin: string, getToken: () => string | null, since: string | null, result: ReportsSyncResult): Promise<PullResponse> {
  const suffix = since ? "?since=" + encodeURIComponent(since) : "";
  const response = await request<PullResponse>(origin, getToken, suffix, "GET");
  for (const server of response.definitions) {
    const [local] = await sql.select<LocalRow>(`SELECT ${LOCAL_COLUMNS} FROM report_definitions WHERE uuid = ?`, [server.uuid]);
    if (!local) {
      await upsertFromServer(sql, now, server, false);
      result.pull.applied++;
      continue;
    }
    const dirty = local.synced_at === null || local.updated_at > local.synced_at;
    const sameBasis = local.remote_revision === server.revision;
    if (!dirty || sameBasis) {
      await upsertFromServer(sql, now, server, true);
      result.pull.applied++;
    } else {
      await resolveConflict(sql, now, uuidFn, local, server);
      result.pull.conflicts++;
    }
  }
  return response;
}

async function pullImpl(sql: SqlDriver, now: () => string, uuidFn: () => string, origin: string, getToken: () => string | null, result: ReportsSyncResult): Promise<void> {
  let since = await getCursor(sql);
  for (;;) {
    const response = await pullPage(sql, now, uuidFn, origin, getToken, since, result);
    if (!response.more) {
      await setCursor(sql, response.serverTime);
      return;
    }
    const last = response.definitions[response.definitions.length - 1];
    since = last ? last.updatedAt : response.serverTime;
  }
}

function emptyResult(): ReportsSyncResult {
  return { push: { applied: 0, conflicts: 0, rejected: [] }, pull: { applied: 0, conflicts: 0 } };
}

/** Best-effort cloud sync of saved report definitions/personal templates for one local database.
 * `getToken` returning null (signed out / no cloud) makes every method a no-op: this never requires
 * network access. A real network failure while signed in is retried (with backoff) a bounded number of
 * times by this function itself; a caller that wants desktop Reports to stay fully offline-capable must
 * still catch the error after that, since it is not swallowed here. Every method (push/pull/sync) shares
 * one execution queue, so overlapping calls — a save and a reconnect firing resync() moments apart, say —
 * never run their reads/writes over the same local rows concurrently; each queued call still runs in
 * full, in the order it arrived. */
export function createReportsSync(sql: SqlDriver, getToken: () => string | null, options: ReportsSyncOptions = {}): ReportsSync {
  const now = options.now ?? (() => new Date().toISOString());
  const uuidFn = options.uuid ?? randomId;
  const origin = options.origin ?? API_ORIGIN;
  const retryDelaysMs = options.retryDelaysMs ?? [1000, 4000, 10000];
  const listeners = new Set<() => void>();
  let cancelled = false;
  const pendingWaits = new Set<() => void>();
  const defaultWait = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() { clearTimeout(timer); pendingWaits.delete(finish); resolve(); }
    pendingWaits.add(finish);
  });
  const wait = options.wait ?? defaultWait;

  /** Retries `attempt` (a full push+pull round, idempotent: a retried push resends only rows the first
   * try never marked synced) on failure, backing off per `retryDelaysMs` before giving up. */
  async function withRetry<T>(attempt: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await attempt();
      } catch (error) {
        if (cancelled || i >= retryDelaysMs.length) throw error;
        await wait(retryDelaysMs[i]);
        if (cancelled) throw error;
      }
    }
  }

  // One shared queue for push/pull/sync: a call never starts until every call ahead of it (whichever
  // method it came from) has finished, so two of this instance's methods never race on the same rows.
  let queue: Promise<unknown> = Promise.resolve();
  function serialized<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  function notifyIfChanged(result: ReportsSyncResult): void {
    if (result.pull.applied > 0 || result.pull.conflicts > 0 || result.push.conflicts > 0) {
      for (const listener of listeners) listener();
    }
  }

  return {
    push() {
      return serialized(() => withRetry(async () => {
        const result = emptyResult();
        if (getToken()) await pushImpl(sql, now, uuidFn, origin, getToken, result);
        notifyIfChanged(result);
        return result.push;
      }));
    },
    pull() {
      return serialized(() => withRetry(async () => {
        const result = emptyResult();
        if (getToken()) await pullImpl(sql, now, uuidFn, origin, getToken, result);
        notifyIfChanged(result);
        return result.pull;
      }));
    },
    sync() {
      return serialized(() => withRetry(async () => {
        const result = emptyResult();
        if (getToken()) {
          await pushImpl(sql, now, uuidFn, origin, getToken, result);
          await pullImpl(sql, now, uuidFn, origin, getToken, result);
        }
        notifyIfChanged(result);
        return result;
      }));
    },
    cancel() {
      cancelled = true;
      for (const finish of [...pendingWaits]) finish();
    },
    onDataChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
