import { vi } from "vitest";
import { newStore } from "./helpers";
import { readClassificationCache, synchronizeClassification } from "../src/services/accountClassificationCache";

const owner = "id:d74d620d-eaeb-4456-9671-720c94b651a9";
const revision = "a".repeat(64);
const row = { id: 9, name: "Trip", revision };
afterEach(() => vi.unstubAllGlobals());

it("stores an explicit offline edit and retries only the owner’s selected shared resource after reconnect", async () => {
  const { store } = await newStore();
  await store.setOwner(owner);
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ tags: [row] }), { headers: { ETag: '"before"' } }))
    .mockResolvedValueOnce(new Response("{}", { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ tags: [{ ...row, name: "Travel" }] })));
  vi.stubGlobal("fetch", fetcher);
  await synchronizeClassification(store, owner, "account_tags", "token");
  const change = { action: "rename", id: row.id, revision, name: "Travel" } as const;
  expect((await synchronizeClassification(store, owner, "account_tags", null, { change })).pending).toEqual(change);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(synchronizeClassification(store, "other", "account_tags", "wrong-token", { pendingOnly: true })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
  const saved = await synchronizeClassification(store, owner, "account_tags", "token", { pendingOnly: true });
  expect(saved.pending).toBeUndefined();
  expect(saved.rows[0].name).toBe("Travel");
  expect(fetcher.mock.calls[1][0]).toMatch(/\/api\/client\/v1\/account_tags\/9$/);
  expect(fetcher.mock.calls[1][1]).toMatchObject({ method: "PATCH", credentials: "omit", redirect: "error", headers: { Authorization: "Bearer token" } });
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ revision, name: "Travel" });
});
// Every website reply in this file is a mocked fetch.
const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
it.each([
  ["rename", { action: "rename", id: 9, revision, name: "Travel" }, 409, [{ ...row, name: "Travel", revision: "b".repeat(64) }]],
  ["hidden", { action: "hidden", id: 9, revision, hidden: true }, 409, [{ ...row, hidden: true, revision: "b".repeat(64) }]],
  ["move", { action: "move", id: 9, revision, target: 4 }, 409, [{ id: 4, name: "Parent", revision }, { ...row, parent_id: 4, revision: "b".repeat(64) }]],
  ["merge", { action: "merge", id: 9, revision, target: 4, target_revision: revision }, 404, [{ id: 4, name: "Kept", revision: "c".repeat(64) }]],
  ["remove", { action: "remove", id: 9, revision }, 404, []],
] as const)("a %s whose reply was lost is not shown as a conflict when it is sent again (N-H3)", async (_name, change, status, rowsAfter) => {
  const { store } = await newStore();
  await store.setOwner(owner);
  const fetcher = vi.fn()
    .mockRejectedValueOnce(new TypeError("reply lost after the website applied the change"))
    .mockResolvedValueOnce(new Response("{}", { status }))
    .mockResolvedValueOnce(json({ categories: rowsAfter }, { headers: { ETag: '"after"' } }));
  vi.stubGlobal("fetch", fetcher);
  const first = await synchronizeClassification(store, owner, "account_categories", "token", { change });
  expect(first).toMatchObject({ pending: change, conflict: false });
  const second = await synchronizeClassification(store, owner, "account_categories", "token", { pendingOnly: true });
  expect(second.pending).toBeUndefined();
  expect(second.conflict).toBe(false);
  expect(second.rows).toEqual(rowsAfter);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
});
it("a refusal is still a conflict when another device changed the row to something else", async () => {
  const { store } = await newStore();
  await store.setOwner(owner);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("{}", { status: 409 }))
    .mockResolvedValueOnce(json({ tags: [{ ...row, name: "Holiday", revision: "b".repeat(64) }] })));
  const result = await synchronizeClassification(store, owner, "account_tags", "token", { change: { action: "rename", id: 9, revision, name: "Travel" } });
  expect(result).toMatchObject({ conflict: true, reason: "http_409", rows: [{ name: "Holiday" }], pending: { name: "Travel" } });
});
it.each([400, 403, 413])("a change the website refuses with %i is set aside with its reason instead of being sent for ever", async (status) => {
  const { store } = await newStore();
  await store.setOwner(owner);
  const fetcher = vi.fn().mockResolvedValueOnce(new Response("{}", { status })).mockResolvedValueOnce(json({ tags: [row] }));
  vi.stubGlobal("fetch", fetcher);
  const change = { action: "create", uuid: "03a276bf-3ae3-4482-a971-41204ec532c1", name: "x" } as const;
  expect(await synchronizeClassification(store, owner, "account_tags", "token", { change })).toMatchObject({ conflict: true, reason: "http_" + status, pending: change });
  await synchronizeClassification(store, owner, "account_tags", "token", { pendingOnly: true });
  expect(fetcher).toHaveBeenCalledTimes(2);
  // The single slot is free again once the person discards it.
  expect((await synchronizeClassification(store, owner, "account_tags", null, { discard: true })).pending).toBeUndefined();
});
it.each([401, 429, 503])("a %i says nothing about the change: it stays pending, uncounted, and is sent again", async (status) => {
  const { store } = await newStore();
  await store.setOwner(owner);
  const fetcher = vi.fn().mockResolvedValueOnce(new Response("{}", { status })).mockResolvedValueOnce(new Response("{}", { status: 200 })).mockResolvedValueOnce(json({ tags: [] }));
  vi.stubGlobal("fetch", fetcher);
  const change = { action: "remove", id: 9, revision } as const;
  expect(await synchronizeClassification(store, owner, "account_tags", "token", { change })).toMatchObject({ pending: change, conflict: false });
  expect((await synchronizeClassification(store, owner, "account_tags", "token", { pendingOnly: true })).pending).toBeUndefined();
});
it("keeps newer server labels and pending intent separate until a person resolves a conflict", async () => {
  const { store } = await newStore();
  await store.setOwner(owner);
  const fetcher = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 409 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ institutions: [{ ...row, name: "Newer" }] })));
  vi.stubGlobal("fetch", fetcher);
  await synchronizeClassification(store, owner, "user_institutions", "token", { change: { action: "remove", id: 9, revision } });
  const pending = await readClassificationCache(store, owner, "user_institutions");
  expect(pending).toMatchObject({ conflict: true, rows: [{ name: "Newer" }], pending: { action: "remove" } });
  await synchronizeClassification(store, owner, "user_institutions", "token", { pendingOnly: true });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
