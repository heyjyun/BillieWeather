// Custom categories and "Categorize with AI" in the local store (no network here).
import initSqlJs from "sql.js";
import { aiGroups, cleanForAi, categoryNameProblem } from "@billie/finance-core";
import { fixtureBytes, migrate, newStore } from "./helpers";
import { importFile } from "../src/services/importFile";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceStore, StoreError } from "../src/services/store";

async function imported() {
  const { db, store } = await newStore();
  await importFile(store, fixtureBytes("basic-amount.csv"), "b.csv", "USD");
  return { db, store };
}

// The NLP engine now recognizes AWS, so the AI tests use an invented business it does not know (stays Uncategorized).
async function importedUnknown() {
  const { db, store } = await newStore();
  const csv = "Date,Description,Amount,Balance\n2026-01-15,AARDVANTH LTD 3021,-61.20,983.05\n2026-02-11,=HYPERLINK(evil),-1.00,982.05\n2026-02-12,STARBUCKS,-5.00,977.05\n";
  await importFile(store, new TextEncoder().encode(csv), "q.csv", "USD");
  return { db, store };
}

const byDescription = async (store: FinanceStore, description: string) => (await store.transactions()).find((t) => t.description === description)!;

describe("custom categories", () => {
  it("adds, uses, renames and deletes a category everywhere it is used", async () => {
    const { store } = await imported();
    expect(await store.addCategory("  Cloud   bills ")).toBe("Cloud bills");
    const aws = await byDescription(store, "AMAZON WEB SERVICES AWS.AMAZON.CO");
    await store.setCategory(aws.id, "Cloud bills", true);
    expect((await store.rules()).map((rule) => rule.category)).toEqual(["Cloud bills"]);

    expect(await store.renameCategory("Cloud bills", "Cloud")).toBe("Cloud");
    expect((await byDescription(store, aws.description)).category).toBe("Cloud");
    expect((await store.rules()).map((rule) => rule.category)).toEqual(["Cloud"]);
    expect(await store.customCategories()).toContain("Cloud");
    expect(await store.customCategories()).not.toContain("Cloud bills");

    expect(await store.deleteCategory("Cloud")).toBe(1);
    expect((await byDescription(store, aws.description)).category).toBe("Uncategorized");
    expect(await store.rules()).toEqual([]);
    expect(await store.customCategories()).not.toContain("Cloud");
  });

  it("refuses Uncategorized, duplicate (any letter case, any depth), blank and too-long names", async () => {
    const { store } = await newStore();
    await store.addCategory("Pets");
    for (const [name, problem] of [["uncategorized", "reserved"], ["shopping", "taken"], ["groceries", "taken"], ["PETS", "taken"], ["   ", "blank"], ["x".repeat(41), "too_long"]]) {
      await expect(store.addCategory(name)).rejects.toMatchObject({ code: "invalid_category", vars: { problem } });
    }
    await store.addCategory("Party");
    await expect(store.renameCategory("Party", "pets")).rejects.toBeInstanceOf(StoreError);
    expect(await store.renameCategory("Pets", "pets")).toBe("pets"); // its own name in another case is fine
    expect(categoryNameProblem("Childcare", ["Pets"])).toBeNull();
  });

  // 500 categories per book since the category tree, the defaults included (Rails has the same limit).
  it("keeps at most 500 categories, the defaults included", async () => {
    const { store } = await newStore();
    const start = (await store.categoryRows()).length;
    for (let i = start + 1; i <= 500; i += 1) await store.addCategory(`Category ${i}`);
    await expect(store.addCategory("One more")).rejects.toMatchObject({ code: "too_many_categories", vars: { max: 500 } });
  });

  it("migration 3 keeps every existing transaction and rule and then allows custom names", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    migrate(db, 2);
    // Data as a version-2 app wrote it (today's store code always runs on a fully migrated database).
    db.run("INSERT INTO statements (id, filename, currency, sha256, transaction_count, imported_at) VALUES (1, 'b.csv', 'USD', ?, 2, '2026-01-01T00:00:00Z')", ["a".repeat(64)]);
    db.run("INSERT INTO transactions (statement_id, booked_on, description, amount_cents, category, tax_review, excluded, updated_at, remote_id, locally_modified) VALUES (1, '2026-01-02', 'AMAZON WEB SERVICES AWS.AMAZON.CO', -1299, 'Business', 1, 0, 'x', 77, 1), (1, '2026-01-03', 'Coffee', -500, 'Food & dining', 0, 0, 'x', NULL, 0)");
    db.run("INSERT INTO merchant_rules (merchant_key, income, category, updated_at) VALUES ('amazon web', 0, 'Business', 'x')");
    const before = { transactions: db.exec("SELECT * FROM transactions ORDER BY id")[0].values, rules: db.exec("SELECT * FROM merchant_rules")[0].values };

    migrate(db, 3);
    expect(db.exec("SELECT * FROM transactions ORDER BY id")[0].values).toEqual(before.transactions);
    expect(db.exec("SELECT * FROM merchant_rules")[0].values).toEqual(before.rules);
    migrate(db);
    const store = new FinanceStore(sqljsDriver(db));
    const aws = await byDescription(store, "AMAZON WEB SERVICES AWS.AMAZON.CO");
    await store.addCategory("Cloud");
    await store.setCategory(aws.id, "Cloud", true);
    expect((await byDescription(store, aws.description)).category).toBe("Cloud");
    // Deleting a statement still removes its transactions (the foreign key survived the rebuild).
    db.run("PRAGMA foreign_keys = ON");
    db.run("DELETE FROM statements");
    expect(await store.transactions()).toEqual([]);
  });

  it("copies custom categories along with a sync and with a website download", async () => {
    const { store: source } = await imported();
    await source.addCategory("Cloud");
    await source.addCategory("Unused yet");
    await source.setCategory((await byDescription(source, "AMAZON WEB SERVICES AWS.AMAZON.CO")).id, "Cloud", true);

    const { store: target } = await newStore();
    await target.addCategory("cloud"); // same name, other letter case: reused
    await target.mergeData(await source.exportData());
    const names = await target.customCategories();
    expect(names).toEqual(expect.arrayContaining(["cloud", "Unused yet"]));
    expect(names).not.toContain("Cloud");
    expect((await byDescription(target, "AMAZON WEB SERVICES AWS.AMAZON.CO")).category).toBe("cloud");

    const { store: device } = await newStore();
    await device.applyWebData({
      currency: "USD", categories: ["Pets"], rules: [{ merchantKey: "paws place", income: false, category: "Pets" }],
      statements: [{ remoteId: 1, filename: "w.csv", currency: "USD", sha256: "a".repeat(64), transactionCount: 2, closingBalanceCents: null, closingBalanceOn: null, importedAt: "t" }],
      transactions: [
        { remoteId: 10, remoteStatementId: 1, bookedOn: "2026-01-01", description: "PAWS PLACE", amountCents: -900, category: "Pets", taxReview: false, excluded: false },
        { remoteId: 11, remoteStatementId: 1, bookedOn: "2026-01-02", description: "GIFT SHOP", amountCents: -100, category: "Gifts", taxReview: false, excluded: false },
      ],
    });
    expect(await device.customCategories()).toEqual(expect.arrayContaining(["Gifts", "Pets"]));
    expect((await device.transactions()).map((t) => t.category).sort()).toEqual(["Gifts", "Pets"]);
  });

  it("deleting all data forgets the book's categories and starts again from the defaults", async () => {
    const { store } = await newStore();
    await store.addCategory("Pets");
    await store.renameCategory("Groceries", "Supermarket");
    await store.deleteAllData();
    const names = await store.customCategories();
    expect(names).not.toContain("Pets");
    expect(names).toContain("Groceries");
    expect(names).toHaveLength(84);
  });
});

describe("Categorize with AI (local side)", () => {
  it("cleans text like Rails: numbers and email addresses never leave the device", () => {
    expect(cleanForAi("ZORBLAX PET SUPPLY #4421 CARD 4111111111111111")).toBe("ZORBLAX PET SUPPLY CARD");
    expect(cleanForAi("PAY someone@example.com 555-123-4567")).toBe("PAY");
    expect(cleanForAi("12345 #678")).toBeNull();
    expect(cleanForAi("STARBUCKS STORE #1234 SEATTLE WA")).toBe("STARBUCKS STORE SEATTLE WA");
  });

  it("groups Uncategorized transactions by merchant and direction, most frequent first", () => {
    const rows = [
      { id: 1, description: "Zorblax 1", amountCents: -100, category: "Uncategorized" },
      { id: 2, description: "ZORBLAX 2", amountCents: -200, category: "Uncategorized" },
      { id: 3, description: "Zorblax 3", amountCents: 300, category: "Uncategorized" },
      { id: 4, description: "Abc shop", amountCents: -1, category: "Uncategorized" },
      { id: 5, description: "Known", amountCents: -1, category: "Shopping" },
      { id: 6, description: "0000", amountCents: -1, category: "Uncategorized" },
    ];
    expect(aiGroups(rows)).toEqual([
      { key: "1", text: "Zorblax", direction: "out", ids: [1, 2] },
      { key: "2", text: "Abc shop", direction: "out", ids: [4] },
      { key: "3", text: "Zorblax", direction: "in", ids: [3] },
    ]);
  });

  it("applies suggestions only to rows that are still Uncategorized and only with known categories", async () => {
    const { store } = await importedUnknown();
    await store.addCategory("Cloud");
    const groups = await store.aiCandidates();
    expect(groups.map((group) => group.text)).toEqual(["AARDVANTH LTD", "HYPERLINK evil"]);
    // Meanwhile the person files the second one themselves: the AI must not overwrite it.
    await store.setCategory((await byDescription(store, "=HYPERLINK(evil)")).id, "Shopping", false);
    const changed = await store.applyAiCategories(groups, [
      { key: "1", category: "Cloud" },
      { key: "2", category: "Health" },
      { key: "9", category: "Health" }, // unknown key
    ]);
    expect(changed).toBe(1);
    expect((await byDescription(store, "AARDVANTH LTD 3021")).category).toBe("Cloud");
    expect((await byDescription(store, "=HYPERLINK(evil)")).category).toBe("Shopping");
    expect(await store.rules()).toEqual([]); // AI guesses are not remembered as rules

    const again = await store.aiCandidates();
    expect(again).toEqual([]);
  });

  it("ignores unknown names, Transfers, and Income for money going out", async () => {
    const { store } = await importedUnknown();
    const groups = await store.aiCandidates();
    expect(await store.applyAiCategories(groups, [{ key: "1", category: "Crypto" }, { key: "2", category: "Transfers" }])).toBe(0);
    expect(await store.applyAiCategories(groups, [{ key: "1", category: "Income" }])).toBe(0);
    expect(await store.applyAiCategories(groups, [{ key: "1", category: "Business" }])).toBe(1);
    expect((await byDescription(store, "AARDVANTH LTD 3021")).taxReview).toBe(true); // like Rails
  });

  // Phase 0.5 (audit R3, local side): an AI run is one audited, undoable batch.
  it("records an AI run as one ai_apply batch that can be undone", async () => {
    const { store } = await importedUnknown();
    const groups = await store.aiCandidates();
    const { changed, batchId } = await store.applyAiCategoriesBatch(groups, [{ key: "1", category: "Shopping" }]);
    expect(changed).toBe(1);
    expect(batchId).toBeTruthy();
    const events = await store.ledger.auditEvents({ batchId: batchId! });
    expect(events.map((event) => [event.actor, event.action, event.subjectType])).toEqual([["ai", "ai_apply", "transaction"]]);
    expect(events[0].changes).toEqual({ category: ["Uncategorized", "Shopping"], category_source: [expect.anything(), "ai"] });
    expect(JSON.stringify(events)).not.toMatch(/AMAZON/i); // no merchant text in the log
    expect(events[0].summary).toBeNull();
    const summary = (await store.ledger.auditEvents({ subjectType: "batch" })).find((event) => event.subjectId === batchId);
    expect(summary?.action).toBe("ai_apply"); // the Activity list offers Undo for it

    expect(await store.ledger.undoBatch(batchId!)).toBe(1);
    expect((await byDescription(store, "AARDVANTH LTD 3021")).category).toBe("Uncategorized");
  });

  it("undo never overwrites a category a person chose after the AI run", async () => {
    const { store } = await importedUnknown();
    const groups = await store.aiCandidates();
    const { batchId } = await store.applyAiCategoriesBatch(groups, [{ key: "1", category: "Shopping" }]);
    const aws = await byDescription(store, "AARDVANTH LTD 3021");
    await store.setCategory(aws.id, "Health", false);
    expect(await store.ledger.undoBatch(batchId!)).toBe(0);
    expect((await byDescription(store, aws.description)).category).toBe("Health");
  });

  it("writes nothing when the batch fails part-way", async () => {
    const { db } = await importedUnknown();
    const driver = sqljsDriver(db);
    // The last statement of the batch fails: the whole batch must roll back.
    const failing = { ...driver, transaction: (statements: Parameters<typeof driver.transaction>[0]) => driver.transaction([...statements, { sql: "INSERT INTO no_such_table VALUES (1)" }]) };
    const store = new FinanceStore(failing);
    const groups = await store.aiCandidates();
    const before = JSON.stringify(await store.transactions());
    await expect(store.applyAiCategoriesBatch(groups, [{ key: "1", category: "Shopping" }, { key: "2", category: "Health" }])).rejects.toThrow();
    expect(JSON.stringify(await store.transactions())).toBe(before);
    expect(await store.ledger.auditEvents({ actor: "ai" })).toEqual([]);
  });
});
