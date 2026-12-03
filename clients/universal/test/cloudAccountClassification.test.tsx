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
