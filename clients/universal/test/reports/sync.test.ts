// Reports 2.0 desktop sync (src/reports/sync.ts) against the real 0035 migration (sql.js) and a mocked
// fetch, matching the server contract in app/services/finance/reports/sync.rb.
import initSqlJs, { type Database } from "sql.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_ORIGIN } from "../../src/services/account";
import { createReportsSync } from "../../src/reports/sync";
import { sqljsDriver } from "../../src/services/sqljsDriver";
import { migrate } from "../helpers";

const ENDPOINT = `${API_ORIGIN}/api/client/v1/reports/sync`;

async function setup() {
  const SQL = await initSqlJs();
  const db: Database = new SQL.Database();
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  const sql = sqljsDriver(db);
  let clock = 0;
  const now = () => new Date(Date.UTC(2026, 11, 4, 0, 0, clock++)).toISOString();
  let ids = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
  return { db, sql, now, uuid };
}

function definitionDoc(uuid: string, title: string) {
  return { schema: "billie-report/1", id: uuid, title, period: { preset: "last_12_months" }, comparison: "none", currency: "base", filters: [], blocks: [] };
}

interface RowOverrides {
  uuid: string;
  title?: string;
  revision?: number;
  remote_revision?: number | null;
  synced_at?: string | null;
  deleted_at?: string | null;
  updated_at?: string;
}

async function insertRow(sql: ReturnType<typeof sqljsDriver>, row: RowOverrides) {
  const title = row.title ?? "Monthly";
  const updatedAt = row.updated_at ?? "2026-12-01T00:00:00.000Z";
  await sql.execute(
    `INSERT INTO report_definitions (uuid, kind, status, title, schema_version, template_key, template_version, origin, definition,
       revision, remote_revision, synced_at, deleted_at, created_at, updated_at)
     VALUES (?, 'report', 'saved', ?, 'billie-report/1', NULL, NULL, 'manual', ?, ?, ?, ?, ?, ?, ?)`,
    [row.uuid, title, JSON.stringify(definitionDoc(row.uuid, title)), row.revision ?? 0, row.remote_revision ?? null,
      row.synced_at ?? null, row.deleted_at ?? null, updatedAt, updatedAt]);
}

interface StoredRow {
  uuid: string; title: string; revision: number; remote_revision: number | null; synced_at: string | null; deleted_at: string | null; updated_at: string; definition: string;
}

async function readRow(sql: ReturnType<typeof sqljsDriver>, uuid: string): Promise<StoredRow | undefined> {
  const [row] = await sql.select<StoredRow>(
    "SELECT uuid, title, revision, remote_revision, synced_at, deleted_at, updated_at, definition FROM report_definitions WHERE uuid = ?", [uuid]);
  return row;
}

async function allRows(sql: ReturnType<typeof sqljsDriver>): Promise<StoredRow[]> {
  return sql.select<StoredRow>("SELECT uuid, title, revision, remote_revision, synced_at, deleted_at, updated_at, definition FROM report_definitions ORDER BY id");
}

function serverDefinition(overrides: Partial<{
  uuid: string; kind: string; status: string; title: string; origin: string; templateKey: string | null; templateVersion: number | null;
  revision: number | null; updatedAt: string; deletedAt: string | null;
}> & { uuid: string }) {
  const title = overrides.title ?? "Cloud Title";
  return {
    uuid: overrides.uuid,
    kind: overrides.kind ?? "report",
    status: overrides.status ?? "saved",
    title,
    origin: overrides.origin ?? "manual",
    templateKey: overrides.templateKey ?? null,
    templateVersion: overrides.templateVersion ?? null,
    definition: definitionDoc(overrides.uuid, title),
    revision: overrides.revision ?? 0,
    updatedAt: overrides.updatedAt ?? "2026-12-03T00:00:00.000Z",
    deletedAt: overrides.deletedAt ?? null,
  };
}

/** Queues JSON responses for successive fetch calls, in order, and records every call made. */
function queueFetch(responses: unknown[]) {
  const queue = [...responses];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    void init;
    const next = queue.shift();
    if (next === undefined) throw new Error("unexpected fetch call: " + String(url));
    return Response.json(next);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("reports sync — push", () => {
  it("pushes a never-synced row and records the server revision", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "Monthly" });
    const fetch = queueFetch([{ applied: [{ uuid: "a1", revision: 0 }], conflicts: [], rejected: [], serverTime: "2026-12-04T00:00:00.000Z" }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).push();

    expect(result).toEqual({ applied: 1, conflicts: 0, rejected: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(ENDPOINT);
    expect(init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store", redirect: "error" });
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer token");
    expect(JSON.parse(String(init?.body))).toEqual({
      changes: [{ uuid: "a1", kind: "report", status: "saved", title: "Monthly", origin: "manual", templateKey: null, templateVersion: null,
        definition: definitionDoc("a1", "Monthly"), baseRevision: null }],
    });
    const row = await readRow(sql, "a1");
    expect(row?.remote_revision).toBe(0);
    expect(row?.synced_at).not.toBeNull();
  });

  it("pushes a dirty edit on an already-synced row, carrying its remote_revision as baseRevision", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "Monthly v2", remote_revision: 2, synced_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z" });
    const fetch = queueFetch([{ applied: [{ uuid: "a1", revision: 3 }], conflicts: [], rejected: [], serverTime: "s1" }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).push();

    expect(result.applied).toBe(1);
    const sent = JSON.parse(String(fetch.mock.calls[0][1]?.body)).changes[0];
    expect(sent.baseRevision).toBe(2);
    const row = await readRow(sql, "a1");
    expect(row?.remote_revision).toBe(3);
  });

  it("never pushes a clean (already-synced, unmodified) row", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", remote_revision: 1, synced_at: "2026-12-02T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" });
    const fetch = queueFetch([]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).push();

    expect(result).toEqual({ applied: 0, conflicts: 0, rejected: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("on a push conflict, overwrites the original with the server copy and keeps the local edit as a new row", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "My Edit", remote_revision: 1, synced_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z" });
    const server = serverDefinition({ uuid: "a1", title: "Someone Else's Edit", revision: 2, updatedAt: "2026-12-03T00:00:00.000Z" });
    queueFetch([{ applied: [], conflicts: [{ uuid: "a1", server }], rejected: [], serverTime: "s1" }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).push();

    expect(result.conflicts).toBe(1);
    const original = await readRow(sql, "a1");
    expect(original?.title).toBe("Someone Else's Edit");
    expect(original?.remote_revision).toBe(2);
    expect(original?.synced_at).not.toBeNull();
    expect(original?.deleted_at).toBeNull();

    const rows = await allRows(sql);
    expect(rows).toHaveLength(2);
    const copy = rows.find((r) => r.uuid !== "a1")!;
    expect(copy.title).toBe("My Edit (local copy)");
    expect(copy.remote_revision).toBeNull();
    expect(copy.synced_at).toBeNull();
    expect(JSON.parse(copy.definition).id).toBe(copy.uuid); // the copy's embedded id follows its own uuid, not the original's
  });

  it("pushes a tombstone and records the server revision without resurrecting it", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", remote_revision: 1, synced_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z", deleted_at: "2026-12-02T00:00:00.000Z" });
    const fetch = queueFetch([{ applied: [{ uuid: "a1", revision: 2, deleted: true }], conflicts: [], rejected: [], serverTime: "s1" }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).push();

    expect(result.applied).toBe(1);
    const sent = JSON.parse(String(fetch.mock.calls[0][1]?.body)).changes[0];
    expect(sent.deleted).toBe(true);
    const row = await readRow(sql, "a1");
    expect(row?.remote_revision).toBe(2);
    expect(row?.deleted_at).not.toBeNull();
  });

  it("adopts the server's tombstone when a push is rejected as already-deleted", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "Still editing locally", remote_revision: 1, synced_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z" });
    const server = serverDefinition({ uuid: "a1", revision: 5, deletedAt: "2026-12-02T12:00:00.000Z" });
    queueFetch([{ applied: [], conflicts: [], rejected: [{ uuid: "a1", error: "deleted", server }], serverTime: "s1" }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).push();

    expect(result.rejected).toEqual([{ uuid: "a1", error: "deleted" }]);
    const row = await readRow(sql, "a1");
    expect(row?.deleted_at).toBe("2026-12-02T12:00:00.000Z");
    expect(row?.remote_revision).toBe(5);
    expect(row?.synced_at).not.toBeNull();
  });

  it("batches more than 200 dirty rows into separate pushes", async () => {
    const { sql, now, uuid } = await setup();
    for (let i = 0; i < 201; i++) {
      await insertRow(sql, { uuid: `row-${i}`, updated_at: `2026-12-01T00:00:${String(i % 60).padStart(2, "0")}.000Z` });
    }
    const fetch = queueFetch([
      { applied: Array.from({ length: 200 }, (_, i) => ({ uuid: `row-${i}`, revision: 0 })), conflicts: [], rejected: [], serverTime: "s1" },
      { applied: [{ uuid: "row-200", revision: 0 }], conflicts: [], rejected: [], serverTime: "s2" },
    ]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).push();

    expect(result.applied).toBe(201);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).changes).toHaveLength(200);
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).changes).toHaveLength(1);
  });
});

describe("reports sync — pull", () => {
  it("inserts a row that is new to this device", async () => {
    const { sql, now, uuid } = await setup();
    const server = serverDefinition({ uuid: "b1", title: "From Cloud", revision: 0, updatedAt: "2026-12-04T00:00:00.000Z" });
    queueFetch([{ definitions: [server], serverTime: "2026-12-04T00:00:01.000Z", more: false }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).pull();

    expect(result).toEqual({ applied: 1, conflicts: 0 });
    const row = await readRow(sql, "b1");
    expect(row?.title).toBe("From Cloud");
    expect(row?.remote_revision).toBe(0);
    expect(row?.synced_at).not.toBeNull();
    expect(row?.deleted_at).toBeNull();
    const [cursor] = await sql.select<{ value: string }>("SELECT value FROM settings WHERE key = 'reports_sync_cursor'");
    expect(cursor.value).toBe("2026-12-04T00:00:01.000Z");
  });

  it("overwrites a clean local row with a server edit, with no conflict", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "Old Title", revision: 3, remote_revision: 1, synced_at: "2026-12-02T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" });
    const server = serverDefinition({ uuid: "a1", title: "New Title", revision: 2, updatedAt: "2026-12-03T00:00:00.000Z" });
    queueFetch([{ definitions: [server], serverTime: "s1", more: false }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).pull();

    expect(result).toEqual({ applied: 1, conflicts: 0 });
    const row = await readRow(sql, "a1");
    expect(row?.title).toBe("New Title");
    expect(row?.remote_revision).toBe(2);
    expect(row?.revision).toBe(4); // local optimistic-concurrency counter bumped so a stale editor is refused
    const rows = await allRows(sql);
    expect(rows).toHaveLength(1); // no copy: there was nothing dirty to preserve
  });

  it("on a pull conflict, keeps a dirty local edit as a new row and converges the original to the server's copy", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "My Local Edit", remote_revision: 1, synced_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z" });
    const server = serverDefinition({ uuid: "a1", title: "Cloud Edit", revision: 2, updatedAt: "2026-12-03T00:00:00.000Z" });
    queueFetch([{ definitions: [server], serverTime: "s1", more: false }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).pull();

    expect(result).toEqual({ applied: 0, conflicts: 1 });
    const original = await readRow(sql, "a1");
    expect(original?.title).toBe("Cloud Edit");
    expect(original?.remote_revision).toBe(2);

    const rows = await allRows(sql);
    expect(rows).toHaveLength(2);
    const copy = rows.find((r) => r.uuid !== "a1")!;
    expect(copy.title).toBe("My Local Edit (local copy)");
    expect(copy.remote_revision).toBeNull();
    expect(copy.synced_at).toBeNull();
  });

  it("soft-deletes locally when the server tombstones a row this device has not touched since", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", remote_revision: 1, synced_at: "2026-12-02T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" });
    const server = serverDefinition({ uuid: "a1", revision: 2, updatedAt: "2026-12-03T00:00:00.000Z", deletedAt: "2026-12-03T00:00:00.000Z" });
    queueFetch([{ definitions: [server], serverTime: "s1", more: false }]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).pull();

    expect(result).toEqual({ applied: 1, conflicts: 0 });
    const row = await readRow(sql, "a1");
    expect(row?.deleted_at).toBe("2026-12-03T00:00:00.000Z");
  });

  it("inserts a brand-new tombstone for a row this device never had", async () => {
    const { sql, now, uuid } = await setup();
    const server = serverDefinition({ uuid: "b1", revision: 0, updatedAt: "2026-12-03T00:00:00.000Z", deletedAt: "2026-12-03T00:00:00.000Z" });
    queueFetch([{ definitions: [server], serverTime: "s1", more: false }]);

    await createReportsSync(sql, () => "token", { now, uuid }).pull();

    const row = await readRow(sql, "b1");
    expect(row?.deleted_at).toBe("2026-12-03T00:00:00.000Z");
    expect(row?.remote_revision).toBe(0);
  });

  it("follows pagination (more: true) to completion before moving the cursor", async () => {
    const { sql, now, uuid } = await setup();
    const page1 = serverDefinition({ uuid: "p1", title: "Page 1", revision: 0, updatedAt: "2026-12-01T00:00:00.000Z" });
    const page2 = serverDefinition({ uuid: "p2", title: "Page 2", revision: 0, updatedAt: "2026-12-02T00:00:00.000Z" });
    const fetch = queueFetch([
      { definitions: [page1], serverTime: "ignored-mid-page-cursor", more: true },
      { definitions: [page2], serverTime: "2026-12-02T00:00:01.000Z", more: false },
    ]);

    const result = await createReportsSync(sql, () => "token", { now, uuid }).pull();

    expect(result).toEqual({ applied: 2, conflicts: 0 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toBe(ENDPOINT); // first page: no cursor yet (full history)
    expect(fetch.mock.calls[1][0]).toBe(`${ENDPOINT}?since=${encodeURIComponent("2026-12-01T00:00:00.000Z")}`); // continues from the last row, not serverTime
    expect(await readRow(sql, "p1")).toBeTruthy();
    expect(await readRow(sql, "p2")).toBeTruthy();
    const [cursor] = await sql.select<{ value: string }>("SELECT value FROM settings WHERE key = 'reports_sync_cursor'");
    expect(cursor.value).toBe("2026-12-02T00:00:01.000Z"); // only the final page's serverTime is persisted
  });

  it("resumes from the persisted cursor on a later pull", async () => {
    const { sql, now, uuid } = await setup();
    await sql.execute("INSERT INTO settings (key, value) VALUES ('reports_sync_cursor', ?)", ["2026-11-01T00:00:00.000Z"]);
    const fetch = queueFetch([{ definitions: [], serverTime: "2026-12-05T00:00:00.000Z", more: false }]);

    await createReportsSync(sql, () => "token", { now, uuid }).pull();

    expect(fetch.mock.calls[0][0]).toBe(`${ENDPOINT}?since=${encodeURIComponent("2026-11-01T00:00:00.000Z")}`);
  });
});

describe("reports sync — combined and scope", () => {
  it("sync() pushes then pulls, and getToken() returning null makes every method a no-network no-op", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "Local" });
    const fetch = queueFetch([
      { applied: [{ uuid: "a1", revision: 0 }], conflicts: [], rejected: [], serverTime: "s1" },
      { definitions: [], serverTime: "s2", more: false },
    ]);
    const sync = createReportsSync(sql, () => "token", { now, uuid });

    const result = await sync.sync();
    expect(result.push.applied).toBe(1);
    expect(result.pull).toEqual({ applied: 0, conflicts: 0 });
    expect(fetch).toHaveBeenCalledTimes(2);

    const signedOut = createReportsSync(sql, () => null, { now, uuid });
    expect(await signedOut.sync()).toEqual({ push: { applied: 0, conflicts: 0, rejected: [] }, pull: { applied: 0, conflicts: 0 } });
    expect(await signedOut.push()).toEqual({ applied: 0, conflicts: 0, rejected: [] });
    expect(await signedOut.pull()).toEqual({ applied: 0, conflicts: 0 });
    expect(fetch).toHaveBeenCalledTimes(2); // no additional network calls once signed out
  });

  it("every push and pull request targets exactly the reports sync endpoint", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1" });
    const fetch = queueFetch([
      { applied: [{ uuid: "a1", revision: 0 }], conflicts: [], rejected: [], serverTime: "s1" },
      { definitions: [serverDefinition({ uuid: "b1" })], serverTime: "s2", more: false },
    ]);

    await createReportsSync(sql, () => "token", { now, uuid }).sync();

    expect(fetch.mock.calls.length).toBeGreaterThan(0);
    for (const [url] of fetch.mock.calls) {
      expect(String(url)).toMatch(new RegExp(`^${ENDPOINT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\?since=.*)?$`));
    }
  });
});

describe("reports sync — hardening: serialization, retry, cancel, change notifications", () => {
  it("never runs two of this instance's push/pull/sync rounds concurrently", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1" });
    await insertRow(sql, { uuid: "a2" });
    let concurrent = 0;
    let maxConcurrent = 0;
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 5));
      concurrent--;
      return init?.method === "POST"
        ? Response.json({ applied: [], conflicts: [], rejected: [], serverTime: "s" })
        : Response.json({ definitions: [], serverTime: "s", more: false });
    });
    vi.stubGlobal("fetch", fetch);
    const sync = createReportsSync(sql, () => "token", { now, uuid });

    await Promise.all([sync.sync(), sync.sync()]);

    expect(maxConcurrent).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(4); // two syncs, each one push + one pull, none overlapping
  });

  it("retries a failed round with the given backoff schedule, then succeeds", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1" });
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls++;
      if (calls < 3) throw new Error("network down");
      return Response.json({ applied: [{ uuid: "a1", revision: 0 }], conflicts: [], rejected: [], serverTime: "s1" });
    });
    vi.stubGlobal("fetch", fetch);
    const wait = vi.fn(async () => undefined);

    const result = await createReportsSync(sql, () => "token", { now, uuid, wait, retryDelaysMs: [10, 20, 30] }).push();

    expect(result.applied).toBe(1);
    expect(calls).toBe(3);
    expect(wait).toHaveBeenNthCalledWith(1, 10);
    expect(wait).toHaveBeenNthCalledWith(2, 20);
  });

  it("gives up once the retry schedule is exhausted and surfaces the error to the caller", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1" });
    const fetch = vi.fn(async () => { throw new Error("network down"); });
    vi.stubGlobal("fetch", fetch);
    const wait = vi.fn(async () => undefined);
    const sync = createReportsSync(sql, () => "token", { now, uuid, wait, retryDelaysMs: [10, 20] });

    await expect(sync.push()).rejects.toThrow("network down");

    expect(fetch).toHaveBeenCalledTimes(3); // the first attempt plus one per scheduled retry
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it("cancel() resolves a pending retry wait immediately instead of letting it run out", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1" });
    const fetch = vi.fn(async () => { throw new Error("network down"); });
    vi.stubGlobal("fetch", fetch);
    const sync = createReportsSync(sql, () => "token", { now, uuid, retryDelaysMs: [5000] });

    const pending = sync.push();
    await new Promise((resolve) => setTimeout(resolve, 20)); // let the first attempt fail and its backoff wait start
    const start = Date.now();
    sync.cancel();

    await expect(pending).rejects.toThrow("network down");
    expect(Date.now() - start).toBeLessThan(1000); // cancelled well before the 5s backoff would have elapsed
    expect(fetch).toHaveBeenCalledTimes(1); // the scheduled retry never actually ran
  });

  it("notifies onDataChanged subscribers only when a round actually applies or conflicts, and stops after unsubscribe", async () => {
    const { sql, now, uuid } = await setup();
    const sync = createReportsSync(sql, () => "token", { now, uuid });
    const listener = vi.fn();
    const unsubscribe = sync.onDataChanged(listener);

    queueFetch([{ definitions: [], serverTime: "s0", more: false }]);
    await sync.pull(); // nothing new: no notification
    expect(listener).not.toHaveBeenCalled();

    queueFetch([{ definitions: [serverDefinition({ uuid: "b1" })], serverTime: "s1", more: false }]);
    await sync.pull(); // picks up a server row this device never had
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    queueFetch([{ definitions: [serverDefinition({ uuid: "b2" })], serverTime: "s2", more: false }]);
    await sync.pull();
    expect(listener).toHaveBeenCalledTimes(1); // unsubscribed: no further notifications
  });
});

describe("reports sync — edits and account changes while a request is in flight", () => {
  /** A fetch that runs `during` (a local edit, an account switch, …) while the request is "on the network". */
  function fetchDuring(during: () => unknown, responses: unknown[]) {
    const queue = [...responses];
    const fn = vi.fn(async () => {
      await during();
      return Response.json(queue.shift());
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  const editRow = (sql: ReturnType<typeof sqljsDriver>, uuid: string, title: string, at: string) =>
    sql.execute("UPDATE report_definitions SET title = ?, revision = revision + 1, updated_at = ? WHERE uuid = ?", [title, at, uuid]);

  it("never marks a newer local edit, made while its push was on the network, as synced — it goes up next time", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "v1" });
    fetchDuring(() => editRow(sql, "a1", "v2", "2026-12-03T12:00:00.000Z"),
      [{ applied: [{ uuid: "a1", revision: 0 }], conflicts: [], rejected: [], serverTime: "s1" }]);
    const sync = createReportsSync(sql, () => "token", { now, uuid });
    await sync.push();
    const row = await readRow(sql, "a1");
    expect(row?.title).toBe("v2");
    expect(row?.remote_revision).toBe(0); // the server's revision of v1 is the basis for sending v2
    expect(row?.synced_at === null || row!.updated_at > row!.synced_at).toBe(true); // still dirty

    const next = queueFetch([{ applied: [{ uuid: "a1", revision: 1 }], conflicts: [], rejected: [], serverTime: "s2" }]);
    await sync.push();
    const sent = JSON.parse(String(next.mock.calls[0][1]?.body)).changes[0];
    expect([sent.title, sent.baseRevision]).toEqual(["v2", 0]);
  });

  it("a delete made while the push was on the network also stays dirty", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "v1" });
    fetchDuring(() => sql.execute("UPDATE report_definitions SET deleted_at = ?, updated_at = ? WHERE uuid = 'a1'", ["2026-12-03T12:00:00.000Z", "2026-12-03T12:00:00.000Z"]),
      [{ applied: [{ uuid: "a1", revision: 0 }], conflicts: [], rejected: [], serverTime: "s1" }]);
    await createReportsSync(sql, () => "token", { now, uuid }).push();
    const row = await readRow(sql, "a1");
    expect(row?.deleted_at).not.toBeNull();
    expect(row?.synced_at === null || row!.updated_at > row!.synced_at).toBe(true);
  });

  it("a pull never overwrites a local edit the server hasn't seen (same basis, server unchanged)", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "edited here", remote_revision: 2, synced_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z" });
    queueFetch([{ definitions: [serverDefinition({ uuid: "a1", title: "older cloud copy", revision: 2 })], serverTime: "s1", more: false }]);
    const result = await createReportsSync(sql, () => "token", { now, uuid }).pull();
    expect(result).toEqual({ applied: 0, conflicts: 0 });
    expect((await allRows(sql)).map((row) => row.title)).toEqual(["edited here"]);
  });

  it("a conflict keeps the latest local content as the local copy, including an edit made during the request", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "v1", remote_revision: 1, synced_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z" });
    fetchDuring(() => editRow(sql, "a1", "v2 (during push)", "2026-12-03T12:00:00.000Z"),
      [{ applied: [], conflicts: [{ uuid: "a1", server: serverDefinition({ uuid: "a1", title: "cloud", revision: 5 }) }], rejected: [], serverTime: "s1" }]);
    await createReportsSync(sql, () => "token", { now, uuid }).push();
    expect((await allRows(sql)).map((row) => row.title)).toEqual(["cloud", "v2 (during push) (local copy)"]);
  });

  it("an account switch while a pull is in flight writes nothing from the previous account's answer", async () => {
    const { sql, now, uuid } = await setup();
    let token: string | null = "token-account-a";
    fetchDuring(() => { token = "token-account-b"; }, [{ definitions: [serverDefinition({ uuid: "from-a", title: "Account A's report" })], serverTime: "s1", more: false }]);
    const wait = vi.fn(async () => undefined);
    await expect(createReportsSync(sql, () => token, { now, uuid, wait }).pull()).rejects.toThrow("account_changed");
    expect(await allRows(sql)).toEqual([]);
    expect(await sql.select("SELECT value FROM settings WHERE key LIKE '%reports%'")).toEqual([]); // cursor untouched
    expect(wait).not.toHaveBeenCalled(); // not retried under the new account
  });

  it("an account switch while a push is in flight does not mark the rows synced", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1", title: "v1" });
    let token: string | null = "token-account-a";
    fetchDuring(() => { token = null; }, [{ applied: [{ uuid: "a1", revision: 0 }], conflicts: [], rejected: [], serverTime: "s1" }]);
    await expect(createReportsSync(sql, () => token, { now, uuid, wait: async () => undefined }).push()).rejects.toThrow("account_changed");
    const row = await readRow(sql, "a1");
    expect([row?.remote_revision, row?.synced_at]).toEqual([null, null]);
  });

  it("a cancelled instance (replaced after an auth change) discards the answer of a request it had in flight", async () => {
    const { sql, now, uuid } = await setup();
    let sync: ReturnType<typeof createReportsSync> | null = null;
    fetchDuring(() => sync!.cancel(), [{ definitions: [serverDefinition({ uuid: "late", title: "late answer" })], serverTime: "s1", more: false }]);
    sync = createReportsSync(sql, () => "token", { now, uuid });
    await expect(sync.pull()).rejects.toThrow("account_changed");
    expect(await allRows(sql)).toEqual([]);
  });

  it("a queued call from a replaced instance never starts once cancelled", async () => {
    const { sql, now, uuid } = await setup();
    await insertRow(sql, { uuid: "a1" });
    const fetch = queueFetch([]);
    const sync = createReportsSync(sql, () => "token", { now, uuid });
    sync.cancel();
    await sync.push(); // signed-out no-op
    expect(fetch).not.toHaveBeenCalled();
    expect((await readRow(sql, "a1"))?.synced_at).toBeNull();
  });
});
