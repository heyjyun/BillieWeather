import { expect, it } from "vitest";
import { newStore } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FxCache, fxSnapshotId } from "../src/services/fxCache";
import fixture from "../../../packages/finance-core/fixtures/fx.json";
import { convertFx, type FxSnapshot } from "@billie/finance-core";

it("reopens offline evidence, keeps pinned revisions, and compacts duplicate and unpinned sheets", async () => {
  const {db} = await newStore();
  try {
    const cache = new FxCache(sqljsDriver(db));
    const sheet: FxSnapshot = {...fixture, id:"0".repeat(64), observed_on:{}, published_at:null, rate_type:"daily_reference"};
    sheet.id = await fxSnapshotId(sheet);
    await expect(cache.save({...sheet, provider:"tampered"}, sheet.fetched_at)).rejects.toThrow("corrupt_fx_snapshot");
    await cache.save(sheet, sheet.fetched_at, true);
    await cache.save(sheet, sheet.fetched_at);
    for (let i = 1; i <= 33; i++) {
      const revision = {...sheet, provider: "Fixture " + i};
      revision.id = await fxSnapshotId(revision);
      await cache.save(revision, revision.fetched_at);
    }
    expect(db.exec("SELECT count(*) FROM fx_snapshots")[0].values[0][0]).toBe(33);
    const offline = new FxCache(sqljsDriver(db));
    expect(await offline.asOf("2024-05-09")).toBeNull();
    const pinned = await offline.asOf("2024-05-20",sheet.id);
    const result = convertFx("100000","CNY","USD","2024-05-20",pinned);
    expect(result.converted_amount).toBe("13888.89");
    expect(result.warnings).toContain("stale_reference");
  } finally { db.close(); }
});
