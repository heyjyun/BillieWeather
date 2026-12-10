// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import initSqlJs from "sql.js";
import { migrate } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceProvider, useFinance } from "../src/hooks/useFinance";
import { I18nProvider } from "../src/i18n";

const files = new Map<string, ReturnType<typeof sqljsDriver>>();
let snapshotOwner: string | null = "id:alice";
/** Extra statements run in the copied snapshot file / in a slot file when it is first opened. */
let snapshotExtra: string[] = [];
const seeds = new Map<string, string[]>();
vi.mock("../src/hooks/useAccount", () => {
  const getToken = () => null;
  const expire = async () => undefined;
  return { useAccount: () => ({ account: null, getToken, expire }) };
});
vi.mock("../src/services/platform", async () => {
  const SQL = await initSqlJs();
  const make = () => { const db = new SQL.Database(); migrate(db); return sqljsDriver(db); };
  return {
    isTauri: () => false,
    deviceName: async () => "Synthetic Mac", deviceIdentity: async () => null,
    openDatabase: async (file: string) => {
      if (!files.has(file)) {
        const driver = make();
        for (const sql of seeds.get(file) ?? ["INSERT INTO settings (key, value) VALUES ('database_name', 'Bob'), ('owner_account_id', 'id:bob')"]) await driver.execute(sql);
        files.set(file, driver);
      }
      return { driver: files.get(file)!, persistent: true };
    },
    restoreSnapshot: async (_name: string, slot: number) => {
      const file = `billieweather-${slot}.db`;
      if (files.has(file)) throw new Error("occupied");
      const driver = make();
      await driver.execute("INSERT INTO settings (key, value) VALUES ('database_name', 'Snapshot'), ('report_id', 'old-device-copy'), ('web_sync_skip', '[\"zxq-removed\"]')");
      if (snapshotOwner) await driver.execute("INSERT INTO settings (key, value) VALUES ('owner_account_id', ?)", [snapshotOwner]);
      for (const sql of snapshotExtra) await driver.execute(sql);
      await driver.execute("INSERT INTO categories (name, kind, created_at, updated_at) VALUES ('Private category', 'expense', '2026-11-01', '2026-11-01')");
      files.set(file, driver);
    },
  };
});

const deletedCopies: number[] = [];
let failCopyDeletion = false;
vi.mock("../src/services/snapshots", () => ({
  deleteSnapshots: async (slot: number) => { if (failCopyDeletion) throw new Error("copies in use"); deletedCopies.push(slot); return 2; },
}));

let finance: ReturnType<typeof useFinance>;
function Probe() {
  finance = useFinance();
  return <p>Ready</p>;
}
beforeEach(() => { localStorage.clear(); files.clear(); seeds.clear(); snapshotOwner = "id:alice"; snapshotExtra = []; deletedCopies.length = 0; failCopyDeletion = false; });
afterEach(() => cleanup());

it("never adopts another account's automatic snapshot", async () => {
  render(<I18nProvider><FinanceProvider ownerKey="id:bob"><Probe /></FinanceProvider></I18nProvider>);
  await screen.findByText("Ready");
  await act(async () => { await expect(finance.openSnapshot("billieweather.db.pre-v7-123.bak")).rejects.toThrow("another account"); });
  expect(finance.databaseIds).toEqual(["1"]);
  expect(await finance.store.owner()).toBe("id:bob");
  // The emptied copy is nobody's: nothing of the other account is left and the slot can be used again.
  const left = files.get("billieweather-2.db")!;
  expect(await left.select("SELECT value FROM settings WHERE key = 'owner_account_id'")).toEqual([]);
  expect(await left.select("SELECT name FROM custom_categories")).toEqual([]);
  expect((await finance.claimSlotForRestore())?.id).toBe("2");
});

it("gives an authorized snapshot copy a new metadata identity", async () => {
  snapshotOwner = "id:bob";
  render(<I18nProvider><FinanceProvider ownerKey="id:bob"><Probe /></FinanceProvider></I18nProvider>);
  await screen.findByText("Ready");
  await act(async () => { expect(await finance.openSnapshot("billieweather.db.pre-v7-123.bak")).toBe("2"); });
  const restored = await finance.openStore("2");
  expect(await restored.owner()).toBe("id:bob");
  expect(await restored.peekReportId()).toBeNull();
  expect(await restored.customCategories()).toEqual(["Private category"]);
  // Cloud statements removed from the book stay removed in the copy (book data, not device state).
  expect([...await restored.skippedHashes()]).toEqual(["zxq-removed"]);
});

// WS10 (docs/architecture/data-lifecycle.md): a copy is a new device copy of the book, like a restored backup.
it("an opened copy does not inherit unsent commands, website mirrors or sync positions", async () => {
  snapshotOwner = "id:bob";
  snapshotExtra = [`INSERT INTO settings (key, value) VALUES
    ('cloud_loan_allocation:id%3Abob:command:1', '{"command":{"client_key":"zxq"}}'), ('assistant.pending.response_style', '{"value":"table"}'),
    ('assistant.remote.response_style', '"concise"'), ('assistant.state.response_style', '"table"'), ('reports_sync_cursor', '2026-11-01T00:00:00Z'),
    ('website_account_tags', '{"data":{"pending":{"zxq":1}}}'), ('website_tag_rule_book', '{}'), ('baie_knowledge', '{}'), ('tax_snapshot:2026', '{}'),
    ('web_sync_version', 'v9'), ('last_synced_at', '2026-11-01'), ('budget_template:zxq', '{"name":"ZXQ"}'), ('month_start_day', '5')`];
  render(<I18nProvider><FinanceProvider ownerKey="id:bob"><Probe /></FinanceProvider></I18nProvider>);
  await screen.findByText("Ready");
  await act(async () => { expect(await finance.openSnapshot("billieweather.db.pre-v7-123.bak")).toBe("2"); });
  const keys = (await files.get("billieweather-2.db")!.select<{ key: string }>("SELECT key FROM settings ORDER BY key")).map((row) => row.key);
  // Book data, preferences and removal records stay; the copy is Bob's.
  expect(keys).toEqual(["assistant.state.response_style", "budget_template:zxq", "database_name", "month_start_day", "owner_account_id", "web_sync_skip"]);
});

it("does not hand a copy from before owners were recorded to an account whose slot it never was", async () => {
  snapshotOwner = null; // an old copy with data and no owner
  render(<I18nProvider><FinanceProvider ownerKey="id:bob"><Probe /></FinanceProvider></I18nProvider>);
  await screen.findByText("Ready");
  // Bob's only database is slot 1 (billieweather.db). A copy of slot 3 is not known to be his.
  await act(async () => { await expect(finance.openSnapshot("billieweather-3.db.pre-v7-123.bak")).rejects.toThrow("another account"); });
  expect(finance.databaseIds).toEqual(["1"]);
  expect(await files.get("billieweather-2.db")!.select("SELECT name FROM categories")).toEqual([]);
  expect(await files.get("billieweather-2.db")!.select("SELECT key FROM settings")).toEqual([]);
  // The same kind of copy of his own slot still opens.
  await act(async () => { expect(await finance.openSnapshot("billieweather.db.pre-v7-123.bak")).toBe("3"); });
  expect(await (await finance.openStore("3")).owner()).toBe("id:bob");
});

it("taking over another account's database that holds no content leaves nothing of that account in it", async () => {
  // Alice's default database: never used, but it mirrored her website data and preferences.
  seeds.set("billieweather.db", [`INSERT INTO settings (key, value) VALUES ('owner_account_id', 'id:alice'), ('website_account_tags', '{"data":{"tags":["ZXQ Alice private tag"]}}'),
    ('website_tag_rule_book', '{"rules":["zxq"]}'), ('assistant.state.response_style', '"table"'), ('assistant.remote.response_style', '"table"'), ('fx.preferences', '{"display":"EUR"}'),
    ('tax_snapshot:2026', '{"owner":"id:alice"}'), ('web_sync_version', 'alice-v3')`]);
  render(<I18nProvider><FinanceProvider ownerKey="id:bob"><Probe /></FinanceProvider></I18nProvider>);
  // The database has no name yet, so Bob is asked for one: it is his now.
  await screen.findByText("Name this device's database");
  const taken = files.get("billieweather.db")!;
  expect(await taken.select("SELECT value FROM settings WHERE key = 'owner_account_id'")).toEqual([{ value: "id:bob" }]);
  const left = (await taken.select<{ key: string; value: string }>("SELECT key, value FROM settings")).filter((row) => /alice|zxq|table|EUR/i.test(`${row.key} ${row.value}`));
  expect(left).toEqual([]);
});

it("deleting a database's data deletes its automatic copies first, or deletes nothing", async () => {
  seeds.set("billieweather.db", ["INSERT INTO settings (key, value) VALUES ('database_name', 'Bob'), ('owner_account_id', 'id:bob')",
    "INSERT INTO custom_categories (name, created_at) VALUES ('ZXQ private', '2026-11-01')"]);
  render(<I18nProvider><FinanceProvider ownerKey="id:bob"><Probe /></FinanceProvider></I18nProvider>);
  await screen.findByText("Ready");
  // The copies cannot be deleted (say, the folder is read-only): the data is not deleted either.
  failCopyDeletion = true;
  await act(async () => { await expect(finance.removeDatabase("1")).rejects.toThrow("copies in use"); });
  expect(await files.get("billieweather.db")!.select("SELECT name FROM custom_categories")).toEqual([{ name: "ZXQ private" }]);
  failCopyDeletion = false;
  await act(async () => { await finance.removeDatabase("1"); });
  expect(deletedCopies).toEqual([1]);
  expect(await files.get("billieweather.db")!.select("SELECT name FROM custom_categories")).toEqual([]);
});
