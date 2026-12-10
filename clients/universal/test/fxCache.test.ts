import { expect, it } from "vitest";
import { newStore } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FxCache, fxSnapshotId, type FxArchiveRecord } from "../src/services/fxCache";
import fixture from "../../../packages/finance-core/fixtures/fx.json";
import { convertFx, type FxSnapshot } from "@billie/finance-core";
import { createBackup, restoreInto } from "../src/services/backup";
import { valueEntries } from "../src/services/fxLedger";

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

// PWA-035: the archive used to keep only the newest 32 unpinned sheets, and nothing ever pinned one, so an entry
// older than about six weeks of daily refreshes could not be valued on this device any more.
async function dailySheets(days: number, start = "2026-09-01"): Promise<Array<{snapshot: FxSnapshot; synchronized_at: string}>> {
  const out: Array<{snapshot: FxSnapshot; synchronized_at: string}> = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.parse(start + "T00:00:00Z") + i * 86400000).toISOString().slice(0, 10);
    const snapshot: FxSnapshot = {base:"USD", effective_on:day, fetched_at:day + "T08:00:00Z", id:"", provider:"Frankfurter", published_at:null,
      rate_type:"daily_reference", rates:{USD:"1", EUR:(0.8 + i / 1000).toFixed(3)}, observed_on:{}};
    snapshot.id = await fxSnapshotId(snapshot);
    out.push({snapshot, synchronized_at: snapshot.fetched_at});
  }
  return out;
}

it("keeps one sheet for every day it has seen, so old entries stay valued after many refreshes (PWA-035)", async () => {
  const {db} = await newStore();
  try {
    const driver = sqljsDriver(db);
    const cache = new FxCache(driver);
    const sheets = await dailySheets(90);
    // One refresh a day, each carrying the newest 32 sheets, as the server sends them.
    for (let last = 0; last < sheets.length; last++) await cache.saveBatch(sheets.slice(Math.max(0, last - 31), last + 1));
    expect(db.exec("SELECT count(*) FROM fx_snapshots")[0].values[0][0]).toBe(90);
    const oldest = await cache.asOf("2026-09-01");
    expect(oldest?.effective_on).toBe("2026-09-01");
    const entry = {id: 1, occurredOn: "2026-09-01", amountMinor: -1000, currency: "EUR", kind: "expense", excluded: false, deleted: false} as never;
    const {valued, missing} = await valueEntries(driver, [entry], "USD");
    expect([...missing]).toEqual([]);
    expect(valued[0].amountMinor).toBe(-1250);
  } finally { db.close(); }
});

it("still compacts superseded revisions of a day once they leave the newest 32, preferring Frankfurter then the latest", async () => {
  const {db} = await newStore();
  try {
    const cache = new FxCache(sqljsDriver(db));
    const [day] = await dailySheets(1, "2026-08-01");
    const revisions: Array<{snapshot: FxSnapshot; synchronized_at: string}> = [];
    for (let i = 0; i < 5; i++) {
      const snapshot = {...day.snapshot, provider: i === 1 ? "Frankfurter" : "ECB " + i, rates: {USD:"1", EUR:"0.9" + i}};
      snapshot.id = await fxSnapshotId(snapshot);
      revisions.push({snapshot, synchronized_at: `2026-08-01T0${i}:00:00Z`});
    }
    await cache.saveBatch(revisions);
    await cache.saveBatch(await dailySheets(40));
    const kept = db.exec("SELECT json_extract(snapshot,'$.provider') FROM fx_snapshots WHERE effective_on='2026-08-01'")[0].values;
    expect(kept).toEqual([["Frankfurter"]]);
    expect((await cache.asOf("2026-08-15"))?.rates.EUR).toBe("0.91");
    expect(db.exec("SELECT count(*) FROM fx_snapshots")[0].values[0][0]).toBe(41);
  } finally { db.close(); }
});

it("backfills older days from the website's paged history, resumes from its cursor and survives a bad sheet", async () => {
  const {db} = await newStore();
  try {
    const cache = new FxCache(sqljsDriver(db));
    const all = await dailySheets(100); // 2026-09-01 .. 2026-12-09 on the website
    await cache.saveBatch(all.slice(-32)); // this device's first refresh
    const asked: string[] = [];
    let offline = false;
    const fetchPage = async (before: string) => {
      if (offline) throw new Error("offline");
      asked.push(before);
      const older = all.filter(record => record.snapshot.effective_on < before).reverse();
      const page = older.slice(0, 20).map((record, index) => index === 3 ? {...record, snapshot: {...record.snapshot, provider: "tampered"}} : record);
      return {history: page, history_before: older.length > 20 ? page[page.length - 1].snapshot.effective_on : null};
    };
    expect(await cache.backfill(fetchPage, null, 2)).toBe("2026-09-29");
    expect(asked).toEqual(["2026-11-08", "2026-10-19"]);
    offline = true;
    await expect(cache.backfill(fetchPage, "2026-09-29")).rejects.toThrow("offline");
    offline = false;
    expect(await cache.backfill(fetchPage, "2026-09-29")).toBe("");
    expect(asked).toEqual(["2026-11-08", "2026-10-19", "2026-09-29", "2026-09-09"]);
    expect(await cache.backfill(fetchPage, "")).toBe("");
    expect(asked.length).toBe(4);
    // Four tampered sheets (one per page) were left out; everything else is held, down to the first day.
    expect(db.exec("SELECT count(*), min(effective_on) FROM fx_snapshots")[0].values[0]).toEqual([96, "2026-09-01"]);
    // An older server answers without `history`: nothing changes and the cursor is kept for later.
    expect(await new FxCache(sqljsDriver(db)).backfill(async () => ({}), "2026-08-01")).toBe("2026-08-01");
  } finally { db.close(); }
});

it("fills the days between two nonoverlapping recent batches even after the first walk finished", async () => {
  const { db } = await newStore();
  try {
    const cache = new FxCache(sqljsDriver(db));
    const sheets = await dailySheets(100);
    const page = async (before: string) => ({
      history: sheets.filter(item => item.snapshot.effective_on < before),
      history_before: null,
    });
    await cache.saveRecent(sheets.slice(0, 32));
    await cache.resumeHistory(page);
    await cache.saveRecent(sheets.slice(-32));
    const missingDay = sheets[50].snapshot.effective_on;
    expect((await cache.asOf(missingDay))?.effective_on).not.toBe(missingDay);
    await cache.resumeHistory(page);
    expect((await cache.asOf(missingDay))?.effective_on).toBe(missingDay);
    expect(db.exec("SELECT count(*) FROM fx_snapshots")[0].values[0][0]).toBe(100);
  } finally { db.close(); }
});

it("applies an old day's published revision to an upgraded cache and resumes after backup restore", async () => {
  const initial = await newStore();
  const restored = await newStore();
  try {
    const day = "2026-07-01";
    const [original] = await dailySheets(1, day);
    const partial = { ...original.snapshot, id: "", provider: "European Central Bank", rates: { USD: "1", GBP: "0.7" } };
    partial.id = await fxSnapshotId(partial);
    const firstChoice: FxArchiveRecord = { snapshot: partial, synchronized_at: original.synchronized_at, selection_revision: 1 };
    const secondChoice: FxArchiveRecord = { ...original, selection_revision: 2 };
    let cache = new FxCache(initial.store.sql);
    await cache.save(original.snapshot, original.synchronized_at, true);
    await cache.saveRecent(await dailySheets(40, "2026-08-01"));
    await cache.resumeHistory(async () => ({ history: [], history_before: null }));
    expect((await cache.asOf(day))?.id).toBe(original.snapshot.id);

    await expect(cache.resumeSelections(2, async after => {
      if (after === 0) return { selections: [firstChoice], selection_after: 1 };
      throw new Error("offline after the first page");
    })).rejects.toThrow("offline after the first page");
    expect((await cache.asOf(day))?.id).toBe(partial.id);
    expect((await cache.asOf(day, original.snapshot.id))?.id).toBe(original.snapshot.id);

    await restoreInto(restored.store.sql, await createBackup(initial.store.sql));
    cache = new FxCache(restored.store.sql);
    expect((await cache.asOf(day))?.id).toBe(partial.id);
    const asked: number[] = [];
    await cache.resumeSelections(2, async after => {
      asked.push(after);
      return { selections: [secondChoice], selection_after: 2 };
    });
    expect(asked).toEqual([1]);
    await cache.saveBatch([firstChoice]); // A late history response cannot undo the latest choice.
    expect((await cache.asOf(day))?.id).toBe(original.snapshot.id);
  } finally {
    initial.db.close();
    restored.db.close();
  }
});
