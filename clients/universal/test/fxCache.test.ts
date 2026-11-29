import { expect, it } from "vitest";
import { newStore } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FxCache, fxSnapshotId } from "../src/services/fxCache";
import fixture from "../../../packages/finance-core/fixtures/fx.json";
import { convertFx, type FxSnapshot } from "@billie/finance-core";

it("carries exact transaction-specific rates into a third currency and rejects a malformed confirmed rate", () => {
  const sheet: FxSnapshot = {...fixture, id:"0".repeat(64), observed_on:{}, published_at:null, rate_type:"daily_reference"};
  const quote = {from:"CNY", to:"EUR", on:sheet.effective_on, rate:"0.12496", source:"Recorded settlement"};
  const result = convertFx("100", "CNY", "USD", sheet.effective_on, sheet, {settlement:quote});
  expect(result).toMatchObject({converted_amount:"15.62", rate_type:"settlement_and_reference",
    transaction_rate:quote, reference_leg:{snapshot_id:sheet.id}});
  expect(convertFx("100", "CNY", "EUR", sheet.effective_on, null, {confirmed:{...quote, rate:"0"}}))
    .toMatchObject({converted_amount:null, warnings:["invalid_transaction_rate"]});
});

it("validates per-currency effective dates and measures the oldest contributing leg", async () => {
  const sheet: FxSnapshot = {base:"USD", effective_on:"2024-05-10", fetched_at:"2024-05-11T08:00:00Z",
    id:"0".repeat(64), provider:"Frankfurter", published_at:null, rate_type:"daily_reference",
    rates:{USD:"1", CAD:"1.2", AED:"3.67"}, quote_dates:{CAD:"2024-05-09", AED:"2024-05-09"}, observed_on:{CAD:"2024-05-03"}};
  sheet.id = await fxSnapshotId(sheet);
  // Canonical ID computed from the same per-leg evidence by the Rails snapshot.
  expect(sheet.id).toBe("52c3bd5e1dafd443f1ba9dcbc0189dfdc1458fff6ba3286aa593bb1675d2209d");
  const {db} = await newStore();
  try {
    const cache = new FxCache(sqljsDriver(db));
    await cache.save(sheet, sheet.fetched_at);
    const cached = await cache.asOf(sheet.effective_on);
    expect(convertFx("1", "CAD", "AED", sheet.effective_on, cached)).toMatchObject({effective_on:"2024-05-09",
      snapshot_effective_on:"2024-05-10", observed_on:"2024-05-03", freshness:"stale", warnings:expect.arrayContaining(["observation_date_unavailable"])});
    await expect(cache.save({...sheet, quote_dates:{...sheet.quote_dates, CAD:"2024-05-08", AED:"2024-05-09"}}, sheet.fetched_at)).rejects.toThrow("corrupt_fx_snapshot");
  } finally { db.close(); }
});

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
