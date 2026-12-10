import type { WebData } from "../src/services/store";
import { applyWebDimensions, applyWebTransactionDimensions, fetchWebDimensions, fetchWebTransactionDimensions, syncFromWeb, type WebDimensionsData } from "../src/services/webSync";
import { API_ORIGIN } from "../src/services/account";
import { fixtureBytes, migrate, newStore } from "./helpers";
import { importFile } from "../src/services/importFile";
import initSqlJs from "sql.js";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceStore } from "../src/services/store";
import { createBackup, restoreInto } from "../src/services/backup";

const web = (overrides: Partial<WebData> = {}): WebData => ({
  currency: "USD",
  statements: [{ remoteId: 501, filename: "web-checking.csv", currency: "USD", sha256: "f".repeat(64), transactionCount: 3, closingBalanceCents: 120000, closingBalanceOn: "2026-03-31", importedAt: "2026-04-01T00:00:00Z" }],
  transactions: [
    { remoteId: 9001, remoteStatementId: 501, bookedOn: "2026-03-01", description: "WEB PAYROLL", amountCents: 100000, category: "Income", taxReview: false, excluded: false },
    { remoteId: 9002, remoteStatementId: 501, bookedOn: "2026-03-02", description: "WEB COFFEE BAR", amountCents: -450, category: "Food & dining", taxReview: false, excluded: false },
    { remoteId: 9003, remoteStatementId: 501, bookedOn: "2026-03-03", description: "WEB MYSTERY", amountCents: -999, category: "Uncategorized", taxReview: false, excluded: false },
  ],
  rules: [{ merchantKey: "zed bakers", income: false, category: "Business" }],
  ...overrides,
});

describe("merging website data into the local database", () => {
  it("adds website statements, transactions, rules and the currency; a repeat download changes nothing", async () => {
    const { store } = await newStore();
    expect(await store.applyWebData(web())).toEqual({ statementsAdded: 1, statementsRemoved: 0, transactionsAdded: 3, transactionsUpdated: 0, transactionsRemoved: 0, skippedDuplicates: 0, duplicateTransactionsSkipped: 0, refused: 0 });
    const [statement] = await store.statements();
    expect(statement).toMatchObject({ filename: "web-checking.csv", source: "web", closingBalanceCents: 120000 });
    expect((await store.transactions()).length).toBe(3);
    expect(await store.rules()).toEqual([{ merchantKey: "zed bakers", income: false, category: "Business" }]);
    expect(await store.currency()).toBe("USD");
    expect(await store.applyWebData(web())).toEqual({ statementsAdded: 0, statementsRemoved: 0, transactionsAdded: 0, transactionsUpdated: 0, transactionsRemoved: 0, skippedDuplicates: 0, duplicateTransactionsSkipped: 0, refused: 0 });
  });

  it("applies website edits and deletions, but keeps categories changed on this device", async () => {
    const { store } = await newStore();
    await store.applyWebData(web());
    const mystery = (await store.transactions()).find((t) => t.description === "WEB MYSTERY")!;
    await store.setCategory(mystery.id, "Shopping", false);

    const edited = web();
    edited.transactions[1] = { ...edited.transactions[1], category: "Business", description: "WEB COFFEE BAR #2" };
    edited.transactions[2] = { ...edited.transactions[2], category: "Health", amountCents: -1099 };
    edited.transactions.splice(0, 1); // deleted on the website
    expect(await store.applyWebData(edited)).toMatchObject({ transactionsUpdated: 2, transactionsRemoved: 1 });

    const byRemote = Object.fromEntries((await store.transactions()).map((t) => [t.description, t]));
    expect(byRemote["WEB COFFEE BAR #2"].category).toBe("Business");
    expect(byRemote["WEB MYSTERY"].category).toBe("Shopping"); // local choice kept
    expect(byRemote["WEB MYSTERY"].amountCents).toBe(-1099); // amount follows the website
    expect(byRemote["WEB PAYROLL"]).toBeUndefined();

    expect(await store.applyWebData(web({ statements: [], transactions: [] }))).toMatchObject({ statementsRemoved: 1 });
    expect(await store.transactions()).toEqual([]);
  });

  it("never duplicates a statement already imported on this device, and never touches local imports", async () => {
    const { store } = await newStore();
    const bytes = fixtureBytes("basic-amount.csv");
    await importFile(store, bytes, "basic-amount.csv", "USD");
    const sha = (await store.statements())[0].sha256;
    const result = await store.applyWebData(web({ statements: [{ ...web().statements[0], sha256: sha }] }));
    expect(result).toMatchObject({ skippedDuplicates: 1, statementsAdded: 0, transactionsAdded: 0 });
    expect((await store.transactions()).length).toBe(9);
    await store.applyWebData(web({ statements: [], transactions: [] }));
    expect((await store.transactions()).length).toBe(9);
  });

  it("refuses website data in another currency, and this device's rules win", async () => {
    const { store } = await newStore();
    await importFile(store, new TextEncoder().encode("Date,Description,Amount\n2026-01-01,ZED BAKERS 1,-5.00\n"), "z.csv", "USD");
    const first = (await store.transactions())[0];
    await store.setCategory(first.id, "Food & dining", true);
    await expect(store.applyWebData(web({ currency: "EUR", statements: [{ ...web().statements[0], currency: "EUR" }] }))).rejects.toMatchObject({ code: "currency_mismatch" });
    await store.applyWebData(web());
    expect(await store.rules()).toEqual([{ merchantKey: "zed bakers", income: false, category: "Food & dining" }]);
  });

  it("summarizes this device by origin, and keeps website copies as device data after the cloud is deleted", async () => {
    const { store } = await newStore();
    await importFile(store, fixtureBytes("basic-amount.csv"), "basic-amount.csv", "USD");
    await store.applyWebData(web());
    await store.markWebChecked("v9");
    expect(await store.localSummary()).toEqual({ localStatements: 1, webStatements: 1, localTransactions: 9, webTransactions: 3, rules: 1, currency: "USD" });

    await store.detachWebCopies();
    expect(await store.localSummary()).toMatchObject({ localStatements: 2, webStatements: 0, localTransactions: 12, webTransactions: 0 });
    expect((await store.webSyncSettings()).version).toBeNull();
    // An empty cloud no longer removes them.
    await store.applyWebData(web({ statements: [], transactions: [], rules: [] }));
    expect((await store.transactions()).length).toBe(12);
  });

  it("reports database size, dates, and a per-statement inventory", async () => {
    const { store } = await newStore();
    await importFile(store, fixtureBytes("basic-amount.csv"), "basic-amount.csv", "USD");
    await store.applyWebData(web());
    const info = await store.databaseInfo();
    expect(info.sizeBytes).toBeGreaterThan(4096);
    expect([info.periodStart, info.periodEnd]).toEqual(["2026-01-02", "2026-03-03"]);
    expect((await store.statementInventory()).map((s) => [s.filename, s.source, s.transactionCount, s.periodStart, s.periodEnd])).toEqual([
      ["web-checking.csv", "web", 3, "2026-03-01", "2026-03-03"],
      ["basic-amount.csv", "local", 9, "2026-01-02", "2026-02-11"],
    ]);
  });

  it("removing one statement keeps the rest, and a removed website copy is not downloaded again until allowed", async () => {
    const { store } = await newStore();
    await importFile(store, fixtureBytes("basic-amount.csv"), "basic-amount.csv", "USD");
    await store.applyWebData(web());
    const webCopy = (await store.statementInventory()).find((s) => s.source === "web")!;
    await store.removeStatement(webCopy.id);
    expect((await store.transactions()).length).toBe(9);
    expect(await store.skippedHashes()).toEqual(new Set(["f".repeat(64)]));

    // Even a changed website version does not bring it back.
    expect(await store.applyWebData(web())).toMatchObject({ statementsAdded: 0, transactionsAdded: 0 });
    expect((await store.statementInventory()).length).toBe(1);

    await store.allowDownload("f".repeat(64));
    expect(await store.applyWebData(web())).toMatchObject({ statementsAdded: 1, transactionsAdded: 3 });
  });

  it("removing a statement imported here deletes it; importing the file again brings it back", async () => {
    const { store } = await newStore();
    const bytes = fixtureBytes("basic-amount.csv");
    await importFile(store, bytes, "basic-amount.csv", "USD");
    await store.removeStatement((await store.statementInventory())[0].id);
    expect(await store.transactions()).toEqual([]);
    expect(await store.currency()).toBeNull(); // nothing left, so the currency is free again
    await importFile(store, bytes, "basic-amount.csv", "USD");
    expect((await store.transactions()).length).toBe(9);
    expect((await store.skippedHashes()).size).toBe(0);
  });

  it("migrating a version-1 database to version 2 keeps every row", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    migrate(db, 1);
    const v1 = new FinanceStore(sqljsDriver(db));
    // Write with the version-1 columns only.
    db.run("INSERT INTO statements (filename, currency, sha256, transaction_count, imported_at) VALUES ('old.csv','USD','abc',1,'2026-01-01')");
    db.run("INSERT INTO transactions (statement_id, booked_on, description, amount_cents, category, updated_at) VALUES (1,'2026-01-02','Old coffee',-300,'Food & dining','t')");
    db.run("INSERT INTO merchant_rules (merchant_key, income, category, updated_at) VALUES ('old coffee',0,'Food & dining','t')");
    migrate(db);
    expect(await v1.statements()).toMatchObject([{ filename: "old.csv", source: "local" }]);
    expect(await v1.transactions()).toMatchObject([{ description: "Old coffee", amountCents: -300 }]);
    expect((await v1.rules()).length).toBe(1);
  });
});

describe("syncFromWeb (network)", () => {
  function fakeServer(version: string) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      const path = url.replace(`${API_ORIGIN}/api/client/v1/finance`, "");
      if (path === "") return json({ currency: "USD", version, statement_count: 1, transaction_count: 1 });
      if (path === "/statements") return json({ statements: [{ id: 7, filename: "w.csv", currency: "USD", sha256: "e".repeat(64), transaction_count: 1, closing_balance: "10.50", closing_balance_on: "2026-01-31", imported_at: "2026-02-01T00:00:00Z" }] });
      if (path === "/rules") return json({ rules: [] });
      if (path.startsWith("/transactions")) return json({ transactions: [{ id: 70, statement_id: 7, booked_on: "2026-01-05", description: "WEB SHOP", amount: "-12.5", source_currency: "EUR",
        confirmed_fx: {from: "EUR", to: "USD", rate: "1.50", on: "2026-01-05", source: "User confirmation"},
        settlement_fx: {from: "EUR", to: "USD", rate: "1.25", on: "2026-01-05", source: "Bank settlement"}, category: "Shopping", tax_review: false, excluded: false }], next_after_id: null });
      return new Response("{}", { status: 404 });
    });
    return calls;
  }
  afterEach(() => vi.restoreAllMocks());

  it("downloads only when the website version changed, using GET requests with no body", async () => {
    const { store } = await newStore();
    const calls = fakeServer("v1");
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { statementsAdded: 1, transactionsAdded: 1 } });
    expect((await store.transactions())[0]).toMatchObject({ description: "WEB SHOP", amountCents: -1250, sourceCurrency: "EUR" });
    expect(await store.ledger.report("month", {}, null, "USD")).toMatchObject({missing: 0, expenseMinor: 1562});
    const downloaded = calls.length;
    expect(await syncFromWeb(store, "tok")).toEqual({ status: "upToDate" });
    expect(calls.length).toBe(downloaded + 1); // only the version check
    for (const { url, init } of calls) {
      expect(init.method).toBe("GET");
      expect(init.body).toBeUndefined();
      expect(url.startsWith(`${API_ORIGIN}/api/client/v1/finance`)).toBe(true);
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    }
    expect((await store.webSyncSettings()).version).toBe("v1");
  });

  it("retains settlement evidence across partial downloads and a backup restore", async () => {
    const {store, db} = await newStore();
    const target = await newStore();
    try {
      const data = web();
      const entry = data.transactions[1];
      entry.sourceCurrency = "EUR";
      entry.fx = {settlement: {from:"EUR", to:"USD", on:entry.bookedOn, rate:"1.5", source:"Settlement"}};
      await store.applyWebData(data);
      entry.fx = {};
      await store.applyWebData(data);
      const backup = await createBackup(sqljsDriver(db));
      expect(backup.manifest.rows.fx_transaction_evidence).toBe(1);
      await restoreInto(sqljsDriver(target.db), backup);
      expect(await target.store.ledger.report("month", {}, null, "USD")).toMatchObject({missing:0, expenseMinor:1674});
    } finally {
      db.close();
      target.db.close();
    }
  });

  it("does nothing at all when website download is turned off", async () => {
    const { store } = await newStore();
    const calls = fakeServer("v1");
    await store.setWebSyncEnabled(false);
    expect(await syncFromWeb(store, "tok")).toEqual({ status: "disabled" });
    expect(calls).toEqual([]);
    await store.deleteAllData();
    expect((await store.webSyncSettings()).enabled).toBe(false); // the preference survives deleting data
  });
});

describe("fetchWebDimensions", () => {
  afterEach(() => vi.restoreAllMocks());

  it("parses merchants, projects and tags from the categories response", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (!String(input).endsWith("/categories")) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify({
        categories: [], tree: [],
        merchants: [{id: 1, name: "Zed Bakers", note: null, archived: false}],
        projects: [{id: 5, name: "Kitchen remodel", archived: true}],
        tags: [{id: 9, name: "Reimbursable", note: "ask the office"}],
      }), { status: 200 });
    });
    expect(await fetchWebDimensions("tok")).toEqual({
      merchants: [{remoteId: 1, name: "Zed Bakers", note: null, archived: false}],
      projects: [{remoteId: 5, name: "Kitchen remodel", note: null, archived: true}],
      tags: [{remoteId: 9, name: "Reimbursable", note: "ask the office", archived: false}],
    });
  });

  it("answers empty lists for a server with no categories endpoint at all (older deploy)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 404 }));
    const response = await fetchWebDimensions("tok");
    expect(response).toEqual({merchants: [], projects: [], tags: [], unsupported: true});
    const {store} = await newStore();
    await applyWebDimensions(store, {merchants: [], projects: [], tags: [{remoteId:9,name:"Study",note:null,archived:false}]});
    await applyWebDimensions(store,response);
    expect(await store.ledger.dimensions("tag")).toMatchObject([{name:"Study"}]);
  });
});

it("never treats a failed or partial dimension response as an authoritative empty book", async () => {
  const serve = vi.spyOn(globalThis,"fetch");
  try {
    serve.mockResolvedValueOnce(new Response("{}", {status:503}));
    await expect(fetchWebDimensions("token")).rejects.toThrow();
    serve.mockResolvedValueOnce(new Response(JSON.stringify({merchants:[],tags:[]}),{status:200}));
    await expect(fetchWebDimensions("token")).rejects.toThrow();
  } finally { serve.mockRestore(); }
});

describe("applyWebDimensions", () => {
  const sample: WebDimensionsData = {
    merchants: [{ remoteId: 1, name: "Zed Bakers", note: null, archived: false }],
    projects: [{ remoteId: 5, name: "Kitchen remodel", note: null, archived: false }],
    tags: [{ remoteId: 9, name: "Reimbursable", note: "ask the office", archived: false }],
  };

  it("creates merchants, projects and tags with the website's own id; repeating the download changes nothing", async () => {
    const { store } = await newStore();
    const first = await applyWebDimensions(store, sample);
    expect(first.result).toEqual({
      merchant: { added: 1, updated: 0, removed: 0 }, project: { added: 1, updated: 0, removed: 0 }, tag: { added: 1, updated: 0, removed: 0 },
    });
    expect((await store.ledger.dimensions("merchant")).map((m) => m.name)).toEqual(["Zed Bakers"]);
    expect((await store.ledger.dimensions("project")).map((p) => p.name)).toEqual(["Kitchen remodel"]);
    const [tag] = await store.ledger.dimensions("tag");
    expect(tag).toMatchObject({ name: "Reimbursable", note: "ask the office", archived: false });

    const second = await applyWebDimensions(store, sample);
    expect(second.result).toEqual({
      merchant: { added: 0, updated: 0, removed: 0 }, project: { added: 0, updated: 0, removed: 0 }, tag: { added: 0, updated: 0, removed: 0 },
    });
  });

  it("matches a dimension created locally before any sync by name, and adopts the website's id instead of duplicating it", async () => {
    const { store } = await newStore();
    await store.ledger.createDimension("tag", "Reimbursable");
    const { result, localIdFor } = await applyWebDimensions(store, { merchants: [], projects: [], tags: sample.tags });
    expect(result.tag).toEqual({ added: 0, updated: 1, removed: 0 });
    const tags = await store.ledger.dimensions("tag");
    expect(tags).toHaveLength(1); // never duplicated
    expect(tags[0].note).toBe("ask the office"); // the website's note won
    expect(localIdFor.tag.get(9)).toBe(tags[0].id);
  });

  it("archives and unarchives to match the website, and removes a dimension deleted there, clearing its transactions' reference", async () => {
    const { store } = await newStore();
    await applyWebDimensions(store, sample);
    await store.sql.execute(
      "INSERT INTO statements (filename, currency, sha256, transaction_count, imported_at, source, remote_id) VALUES ($1, 'USD', $2, 1, '2026-01-01', 'web', 501)",
      ["w.csv", "a".repeat(64)],
    );
    await store.sql.execute(
      "INSERT INTO transactions (statement_id, booked_on, description, amount_cents, category, updated_at, remote_id, merchant_id) VALUES ((SELECT id FROM statements WHERE remote_id = 501), '2026-01-05', 'ZED BAKERS', -500, 'Shopping', '2026-01-05', 7001, (SELECT id FROM merchants WHERE remote_id = 1))",
    );
    const [before] = await store.sql.select<{ merchant_id: number | null }>("SELECT merchant_id FROM transactions WHERE remote_id = 7001");
    expect(before.merchant_id).not.toBeNull();

    const archived = await applyWebDimensions(store, { ...sample, projects: [{ ...sample.projects[0], archived: true }] });
    expect(archived.result.project).toEqual({ added: 0, updated: 1, removed: 0 });
    expect((await store.ledger.dimensions("project", { includeArchived: true }))[0].archived).toBe(true);

    await store.ledger.createDimension("merchant", "Local only"); // never matched to the website
    const removed = await applyWebDimensions(store, { merchants: [], projects: [], tags: [] });
    expect(removed.result).toEqual({
      merchant: { added: 0, updated: 0, removed: 1 }, project: { added: 0, updated: 0, removed: 1 }, tag: { added: 0, updated: 0, removed: 1 },
    });
    const remainingMerchants = await store.ledger.dimensions("merchant", { includeArchived: true });
    expect(remainingMerchants.map((m) => m.name)).toEqual(["Local only"]); // the device's own, unsynced merchant survives

    const [after] = await store.sql.select<{ merchant_id: number | null }>("SELECT merchant_id FROM transactions WHERE remote_id = 7001");
    expect(after.merchant_id).toBeNull(); // the reference is cleared, not the transaction
  });

  it("skips a rename that would collide with another of this device's rows, but still links it by id", async () => {
    const { store } = await newStore();
    await store.ledger.createDimension("merchant", "Zed Bakers");
    await store.ledger.createDimension("merchant", "Different Name");
    // The website now calls remote id 1 "Different Name" too — colliding with an existing local row.
    const { result } = await applyWebDimensions(store, { merchants: [{ remoteId: 1, name: "Different Name", note: null, archived: false }], projects: [], tags: [] });
    expect(result.merchant.added).toBe(0);
    const names = (await store.ledger.dimensions("merchant")).map((m) => m.name).sort();
    expect(names).toEqual(["Different Name", "Zed Bakers"]); // neither renamed nor duplicated
  });

  const tag = (remoteId: number, name: string) => ({ remoteId, name, note: null, archived: false });
  const tagRows = async (store: FinanceStore) =>
    store.sql.select<{ id: number; name: string; remote_id: number }>("SELECT id, name, remote_id FROM tags ORDER BY remote_id");

  it("links a dimension deleted and recreated on the website under the same name to the new website row, keeping the device row", async () => {
    const { store } = await newStore();
    await applyWebDimensions(store, { merchants: [], projects: [], tags: [tag(9, "Travel")] });
    const [before] = await tagRows(store);
    const { result } = await applyWebDimensions(store, { merchants: [], projects: [], tags: [tag(12, "travel")] });
    // One device row all along: what the person attached to "Travel" on this device stays attached.
    expect(result.tag).toEqual({ added: 0, updated: 1, removed: 0 });
    expect((await tagRows(store)).map(({ id, name, remote_id }) => [id, name, remote_id])).toEqual([[before.id, "travel", 12]]);
  });

  it("applies two names swapped on the website through a temporary name, keeping each row's local id", async () => {
    const { store } = await newStore();
    await applyWebDimensions(store, { merchants: [], projects: [], tags: [tag(1, "Alpha"), tag(2, "Beta")] });
    const before = await tagRows(store);
    const { result } = await applyWebDimensions(store, { merchants: [], projects: [], tags: [tag(1, "Beta"), tag(2, "Alpha")] });
    expect(result.tag).toEqual({ added: 0, updated: 2, removed: 0 });
    const after = await tagRows(store);
    expect(after.map(({ id, name, remote_id }) => [id, name, remote_id])).toEqual([[before[0].id, "Beta", 1], [before[1].id, "Alpha", 2]]);
    // A rename chain (1: Alpha -> Gamma, 2: Beta -> Alpha) also lands in one pass.
    await applyWebDimensions(store, { merchants: [], projects: [], tags: [tag(1, "Gamma"), tag(2, "Beta")] });
    expect((await tagRows(store)).map(({ name }) => name)).toEqual(["Gamma", "Beta"]);
  });

  it("stores a 60-character tag name exactly as the website has it (migration 0038), and reports a longer one instead of truncating", async () => {
    const { store } = await newStore();
    const sixty = "L".repeat(60);
    const { result, localIdFor } = await applyWebDimensions(store, { merchants: [tag(3, "M".repeat(60))], projects: [], tags: [tag(1, "Short"), tag(2, sixty)] });
    expect(result.tag).toEqual({ added: 2, updated: 0, removed: 0 });
    expect((await tagRows(store)).map(({ name }) => name)).toEqual(["Short", sixty]);
    expect(localIdFor.tag.has(2)).toBe(true);
    // A rename of a linked tag to 60 characters is applied too.
    const renamed = await applyWebDimensions(store, { merchants: [tag(3, "M".repeat(60))], projects: [], tags: [tag(1, "S".repeat(60)), tag(2, sixty)] });
    expect(renamed.result.tag).toEqual({ added: 0, updated: 1, removed: 0 });
    // The website cannot send more than 60; if a server ever did, the row is reported, never cut.
    const over = await applyWebDimensions(store, { merchants: [tag(3, "M".repeat(60))], projects: [], tags: [tag(1, "S".repeat(60)), tag(2, sixty), tag(4, "X".repeat(61))] });
    expect(over.result.tag).toEqual({ added: 0, updated: 0, removed: 0, skipped: 1 });
    expect(over.issues).toEqual([{ code: "row_invalid", remoteId: 4, detail: "tag: name too long" }]);
    expect((await tagRows(store)).map(({ name }) => name.length)).toEqual([60, 60]);
  });
});

describe("applyWebTransactionDimensions", () => {
  async function webCopyTransaction(store: Awaited<ReturnType<typeof newStore>>["store"]) {
    await store.applyWebData({
      currency: "USD",
      statements: [{ remoteId: 501, filename: "w.csv", currency: "USD", sha256: "b".repeat(64), transactionCount: 1, closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-01-01T00:00:00Z" }],
      transactions: [{ remoteId: 7001, remoteStatementId: 501, bookedOn: "2026-01-05", description: "ZED BAKERS", amountCents: -500, category: "Shopping", taxReview: false, excluded: false }],
      rules: [],
    });
  }

  it("assigns a downloaded transaction's merchant, project and tags by the website's ids", async () => {
    const { store } = await newStore();
    await webCopyTransaction(store);
    const { localIdFor } = await applyWebDimensions(store, {
      merchants: [{ remoteId: 1, name: "Zed Bakers", note: null, archived: false }],
      projects: [{ remoteId: 5, name: "Kitchen remodel", note: null, archived: false }],
      tags: [{ remoteId: 9, name: "Reimbursable", note: null, archived: false }, { remoteId: 10, name: "Receipts needed", note: null, archived: false }],
    });
    const changed = await applyWebTransactionDimensions(store, [{ remoteId: 7001, merchantRemoteId: 1, projectRemoteId: 5, tagRemoteIds: [9, 10] }], localIdFor);
    expect(changed).toBe(1);
    const [row] = await store.transactions();
    expect(row.merchant).toBe("Zed Bakers");
    expect(row.project).toBe("Kitchen remodel");
    expect([...(row.tags ?? [])].sort()).toEqual(["Receipts needed", "Reimbursable"]);

    // Applying the same download again changes nothing.
    expect(await applyWebTransactionDimensions(store, [{ remoteId: 7001, merchantRemoteId: 1, projectRemoteId: 5, tagRemoteIds: [9, 10] }], localIdFor)).toBe(0);
  });

  it("never overwrites a transaction the person has since edited locally", async () => {
    const { store } = await newStore();
    await webCopyTransaction(store);
    await store.sql.execute("UPDATE transactions SET locally_modified = 1 WHERE remote_id = 7001");
    const { localIdFor } = await applyWebDimensions(store, { merchants: [{ remoteId: 1, name: "Zed Bakers", note: null, archived: false }], projects: [], tags: [] });
    const changed = await applyWebTransactionDimensions(store, [{ remoteId: 7001, merchantRemoteId: 1, projectRemoteId: null, tagRemoteIds: [] }], localIdFor);
    expect(changed).toBe(0);
    expect((await store.transactions())[0].merchant).toBeNull();
  });
});

describe("fetchWebTransactionDimensions", () => {
  afterEach(() => vi.restoreAllMocks());

  it("pages through every transaction collecting only its dimension ids", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (!url.includes("/transactions")) return new Response("{}", { status: 404 });
      const afterId = Number(new URL(url).searchParams.get("after_id") ?? "0");
      if (afterId === 0) {
        return new Response(JSON.stringify({ transactions: [{ id: 70, merchant_id: 1, project_id: null, tag_ids: [9] }], next_after_id: 70 }), { status: 200 });
      }
      return new Response(JSON.stringify({ transactions: [{ id: 71, merchant_id: null, project_id: 5, tag_ids: [] }], next_after_id: null }), { status: 200 });
    });
    expect(await fetchWebTransactionDimensions("tok")).toEqual([
      { remoteId: 70, merchantRemoteId: 1, projectRemoteId: null, tagRemoteIds: [9] },
      { remoteId: 71, merchantRemoteId: null, projectRemoteId: 5, tagRemoteIds: [] },
    ]);
  });
});

describe("syncFromWeb merges dimensions end to end", () => {
  afterEach(() => vi.restoreAllMocks());

  it("downloads merchants, projects and tags, and assigns them on the matching transaction", async () => {
    const { store } = await newStore();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input).replace(`${API_ORIGIN}/api/client/v1/finance`, "");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url === "") return json({ currency: "USD", version: "v1", statement_count: 1, transaction_count: 1 });
      if (url === "/statements") return json({ statements: [{ id: 501, filename: "w.csv", currency: "USD", sha256: "c".repeat(64), transaction_count: 1, closing_balance: null, closing_balance_on: null, imported_at: "2026-01-01T00:00:00Z" }] });
      if (url === "/rules") return json({ rules: [] });
      if (url === "/categories") {
        return json({
          categories: [], tree: [],
          merchants: [{ id: 1, name: "Zed Bakers", note: null, archived: false }],
          projects: [], tags: [{ id: 9, name: "Reimbursable", note: null, archived: false }],
        });
      }
      if (url.startsWith("/transactions")) {
        return json({ transactions: [{ id: 7001, statement_id: 501, booked_on: "2026-01-05", description: "ZED BAKERS", amount: "-5.0", category: "Shopping", tax_review: false, excluded: false, merchant_id: 1, project_id: null, tag_ids: [9] }], next_after_id: null });
      }
      return new Response("{}", { status: 404 });
    });
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated" });
    const [row] = await store.transactions();
    expect(row.merchant).toBe("Zed Bakers");
    expect(row.tags).toEqual(["Reimbursable"]);
  });

  // PWA-201: a lifecycle status this build does not know is refused, never guessed as posted spending. The rest
  // of the download still applies, a stored copy keeps its stored lifecycle (it is not deleted as absent), and a
  // new row waits for a build that knows the value.
  it("refuses rows with an unknown lifecycle status without aborting the sync or deleting the stored copy", async () => {
    const { store } = await newStore();
    let status = "posted";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input).replace(`${API_ORIGIN}/api/client/v1/finance`, "");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url === "") return json({ currency: "USD", version: `v-${status}`, statement_count: 1, transaction_count: 3 });
      if (url === "/statements") return json({ statements: [{ id: 501, filename: "w.csv", currency: "USD", sha256: "c".repeat(64), transaction_count: 3, closing_balance: null, closing_balance_on: null, imported_at: "2026-01-01T00:00:00Z" }] });
      if (url === "/rules") return json({ rules: [] });
      const row = (id: number, amount: string, bank_posting_status: string, settlement_status = "not_required") => ({ id, statement_id: 501, booked_on: "2026-01-05", description: `ROW ${id}`, amount,
        category: "Shopping", tax_review: false, excluded: false, bank_posting_status, settlement_status, reconciliation_status: "unreconciled" });
      const rows = status === "posted" ? [row(7001, "-5.0", "posted"), row(7002, "-7.0", "pending")]
        : [row(7001, "-5.0", status), row(7002, "-7.0", "posted"), row(7003, "-900.0", status), row(7004, "-3.0", "posted", "written_off")];
      if (url === "/transactions?after_id=0") return json({ transactions: rows, next_after_id: null });
      return new Response("{}", { status: 404 });
    });
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 2 } });
    status = "voided";
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 0, transactionsRemoved: 0 } });
    expect(await store.sql.select("SELECT remote_id, bank_posting_status, settlement_status FROM transactions ORDER BY remote_id")).toEqual([
      { remote_id: 7001, bank_posting_status: "posted", settlement_status: "not_required" },
      { remote_id: 7002, bank_posting_status: "posted", settlement_status: "not_required" },
    ]);
    expect((await store.ledger.report("month", {}, null, "USD")).expenseMinor).toBe(1200);
  });

  // PWA-201 follow-up: a download that refused rows does not record the server version as checked, so the next
  // automatic sync (same cadence, same server version) downloads again instead of answering upToDate; a build
  // that knows the status then adds the rows without waiting for the server data to change.
  it("does not mark a download with refused rows as up to date, so the next automatic sync downloads again", async () => {
    const { store } = await newStore();
    let summaries = 0, pages = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input).replace(`${API_ORIGIN}/api/client/v1/finance`, "");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url === "") { summaries += 1; return json({ currency: "USD", version: "v-same", statement_count: 1, transaction_count: 2 }); }
      if (url === "/statements") return json({ statements: [{ id: 601, filename: "r.csv", currency: "USD", sha256: "d".repeat(64), transaction_count: 2, closing_balance: null, closing_balance_on: null, imported_at: "2026-01-01T00:00:00Z" }] });
      if (url === "/rules") return json({ rules: [] });
      const row = (id: number, bank_posting_status: string) => ({ id, statement_id: 601, booked_on: "2026-01-05", description: `ROW ${id}`, amount: "-4.0",
        category: "Shopping", tax_review: false, excluded: false, bank_posting_status, settlement_status: "not_required", reconciliation_status: "unreconciled" });
      if (url === "/transactions?after_id=0") { pages += 1; return json({ transactions: [row(8001, "posted"), row(8002, "voided")], next_after_id: null }); }
      return new Response("{}", { status: 404 });
    });
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 1, refused: 1 } });
    expect((await store.webSyncSettings()).version).not.toBe("v-same");
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 0, refused: 1 } });
    expect([summaries, pages]).toEqual([2, 2]);
  });

  it("downloads /categories and each /transactions page once per sync, and again on the next sync", async () => {
    const { store } = await newStore();
    const counts = new Map<string, number>();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input).replace(`${API_ORIGIN}/api/client/v1/finance`, "");
      counts.set(url, (counts.get(url) ?? 0) + 1);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url === "") return json({ currency: "USD", version: "v1", statement_count: 1, transaction_count: 2 });
      if (url === "/statements") return json({ statements: [{ id: 501, filename: "w.csv", currency: "USD", sha256: "c".repeat(64), transaction_count: 2, closing_balance: null, closing_balance_on: null, imported_at: "2026-01-01T00:00:00Z" }] });
      if (url === "/rules") return json({ rules: [] });
      if (url === "/categories") return json({ categories: [], tree: [], merchants: [{ id: 1, name: "Zed Bakers", note: null, archived: false }], projects: [], tags: [] });
      const row = (id: number) => ({ id, statement_id: 501, booked_on: "2026-01-05", description: `ROW ${id}`, amount: "-5.0", category: "Shopping", tax_review: false, excluded: false, merchant_id: 1, project_id: null, tag_ids: [] });
      if (url === "/transactions?after_id=0") return json({ transactions: [row(7001)], next_after_id: 7001 });
      if (url === "/transactions?after_id=7001") return json({ transactions: [row(7002)], next_after_id: null });
      return new Response("{}", { status: 404 });
    });
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 2 } });
    expect((await store.transactions()).map(entry => entry.merchant)).toEqual(["Zed Bakers", "Zed Bakers"]);
    expect([counts.get("/categories"), counts.get("/transactions?after_id=0"), counts.get("/transactions?after_id=7001")]).toEqual([1, 1, 1]);
    expect(await syncFromWeb(store, "tok", { force: true })).toMatchObject({ status: "updated" });
    expect([counts.get("/categories"), counts.get("/transactions?after_id=0"), counts.get("/transactions?after_id=7001")]).toEqual([2, 2, 2]);
  });
});
