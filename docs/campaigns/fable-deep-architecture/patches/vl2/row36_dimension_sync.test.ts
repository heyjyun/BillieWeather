// Verification lead vl2: adversarial cases for NIGHTLY_REVIEW §3 row 36 (4ba8a979, dimension sync).
// Copy to clients/universal/test/ in an export and run: npx vitest run test/row36_dimension_sync.test.ts
import { applyWebDimensions } from "../src/services/webSync";
import { newStore } from "./helpers";
import type { FinanceStore } from "../src/services/store";

const tag = (remoteId: number, name: string) => ({ remoteId, name, note: null, archived: false });
const rows = async (store: FinanceStore) =>
  store.sql.select<{ id: number; name: string; remote_id: number }>("SELECT id, name, remote_id FROM tags ORDER BY remote_id");
const apply = (store: FinanceStore, tags: ReturnType<typeof tag>[]) => applyWebDimensions(store, { merchants: [], projects: [], tags });

describe("vl2 row 36: dimension sync under hostile rename patterns", () => {
  it("a three-way rotation (A->B, B->C, C->A) converges in one sync and keeps local ids", async () => {
    const { store } = await newStore();
    await apply(store, [tag(1, "Alpha"), tag(2, "Beta"), tag(3, "Gamma")]);
    const before = await rows(store);
    await apply(store, [tag(1, "Beta"), tag(2, "Gamma"), tag(3, "Alpha")]);
    const after = await rows(store);
    expect(after.map(({ id, name }) => [id, name])).toEqual([[before[0].id, "Beta"], [before[1].id, "Gamma"], [before[2].id, "Alpha"]]);
  });

  it("a swap in letter case only (Alpha<->beta becomes beta<->Alpha) converges", async () => {
    const { store } = await newStore();
    await apply(store, [tag(1, "Alpha"), tag(2, "beta")]);
    await apply(store, [tag(1, "BETA"), tag(2, "alpha")]);
    expect((await rows(store)).map(({ name }) => name)).toEqual(["BETA", "alpha"]);
  });

  it("delete-and-recreate combined with a swap in the same download", async () => {
    const { store } = await newStore();
    await apply(store, [tag(1, "Alpha"), tag(2, "Beta"), tag(3, "Gamma")]);
    // 3 deleted, recreated as 4 "Gamma"; 1 and 2 swap.
    await apply(store, [tag(1, "Beta"), tag(2, "Alpha"), tag(4, "Gamma")]);
    expect((await rows(store)).map(({ name, remote_id }) => [name, remote_id])).toEqual([["Beta", 1], ["Alpha", 2], ["Gamma", 4]]);
  });

  it("a website rename onto a name an unlinked local tag holds is skipped, then lands once that tag is gone", async () => {
    const { store } = await newStore();
    await apply(store, [tag(1, "Alpha")]);
    await store.sql.execute("INSERT INTO tags (uuid, name, created_at, updated_at) VALUES ('local-only', 'Local', '2026-12-01', '2026-12-01')");
    const first = await apply(store, [tag(1, "local")]);
    expect(first.result.tag.skipped).toBe(1);
    expect((await rows(store)).map(({ name }) => name).sort()).toEqual(["Alpha", "Local"]);
    await store.sql.execute("DELETE FROM tags WHERE uuid = 'local-only'");
    await apply(store, [tag(1, "local")]);
    expect((await rows(store)).map(({ name }) => name)).toEqual(["local"]);
  });

  it("the same download repeated is idempotent (no updates, no skips)", async () => {
    const { store } = await newStore();
    const download = [tag(1, "Beta"), tag(2, "Alpha"), tag(4, "Gamma")];
    await apply(store, download);
    const again = await apply(store, download);
    expect(again.result.tag).toEqual({ added: 0, updated: 0, removed: 0 });
  });
});
