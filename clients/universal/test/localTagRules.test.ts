import initSqlJs from "sql.js";
import { migrate } from "./helpers";
import { FinanceStore } from "../src/services/store";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { cacheTagRuleBook, cachedTagRuleBook, drainTagRules, localTagRules } from "../src/services/localTagRules";
import { cloudTagRules } from "../src/services/cloudTagRules";

async function setup() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  migrate(db);
  db.run("PRAGMA foreign_keys=ON");
  const store = new FinanceStore(sqljsDriver(db));
  const ledger = store.ledger;
  await ledger.setBookCurrency("USD");
  const account = await ledger.createAccount({ name: "Checking", type: "checking" });
  const tag = await ledger.createDimension("tag", "Study");
  const entry = async (description: string) =>
    (
      await ledger.createEntry({
        kind: "expense",
        amountCents: 100,
        accountId: account.id,
        occurredOn: "2026-04-01",
        description,
        category: "Shopping",
      })
    )[0];
  const fields = {
    tag_id: String(tag.id),
    merchant_key: "North Books 123",
    category: "Shopping",
    bank_account_id: String(account.id),
    project_id: null,
    active: true,
  };
  return { store, ledger, api: localTagRules(store), tag, fields, entry, db };
}

it("sweeps matching existing and future device entries, respects explicit removal, pause and deletion", async () => {
  const { store, ledger, api, fields, entry, db } = await setup();
  try {
    const one = await entry("North Books 11");
    await entry("Other Books");
    const saved = await api.save(null, fields);
    expect(saved.applied).toBe(1);
    const [rule] = (await api.read()).tag_rules;
    expect(rule.merchant_key).toBe("north books");
    expect(await api.save(rule.id, fields)).toMatchObject({ applied: 0 });
    const two = await entry("NORTH BOOKS 935");
    expect(await drainTagRules(store.sql)).toBe(1);
    await ledger.setTags([one], []);
    await api.save(rule.id, fields);
    const tagged = () => store.sql.select("SELECT transaction_id FROM transaction_tags ORDER BY 1");
    expect(await tagged()).toEqual([{ transaction_id: two }]);
    await api.save(rule.id, { ...fields, active: false });
    await entry("North Books");
    expect(await drainTagRules(store.sql)).toBe(0);
    expect((await api.save(rule.id, fields)).applied).toBe(1);
    await api.remove(rule.id);
    expect((await api.read()).tag_rules).toEqual([]);
    expect(await tagged()).toHaveLength(2);
  } finally {
    db.close();
  }
});

it("restores new local rules and their retroactive tags as one undoable edit", async () => {
  const { api, fields, entry, store, db } = await setup();
  try {
    await entry("North Books 42");
    const saved = await api.save(null, fields);
    expect(saved.applied).toBe(1);
    await api.undo(saved.rule_batch_id!);
    expect((await api.read()).tag_rules).toEqual([]);
    expect(await store.sql.select("SELECT * FROM transaction_tags")).toEqual([]);
  } finally {
    db.close();
  }
});

it("keeps the downloaded website snapshot separate from device rules and the next owner", async () => {
  const { store, api, db } = await setup();
  try {
    await store.setOwner("id:ownerA");
    const book = await api.read();
    await cacheTagRuleBook(store, book);
    expect(await cachedTagRuleBook(store)).toEqual(book);
    await store.setOwner("id:ownerB");
    expect(await cachedTagRuleBook(store)).toBeNull();
    expect((await api.read()).tag_rules).toEqual([]);
  } finally {
    db.close();
  }
});

it("sends only the explicit form values to the signed-in website book", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: () => ({}) });
  vi.stubGlobal("fetch", fetch);
  try {
    const api = cloudTagRules(
      () => "test-token",
      async () => {},
    );
    const fields = {
      tag_id: "2",
      merchant_key: "River",
      category: null,
      bank_account_id: null,
      project_id: null,
      active: false,
      description: "private-local-row",
    };
    await api.save("23", fields, "r1");
    expect(fetch.mock.calls[0][0]).toMatch(/\/api\/client\/v1\/finance\/tag-rules\/23$/);
    const init = fetch.mock.calls[0][1];
    expect(init).toMatchObject({
      method: "PATCH",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: { Authorization: "Bearer test-token" },
    });
    expect(JSON.parse(init.body)).toEqual({
      revision: "r1",
      tag_rule: { tag_id: "2", merchant_key: "River", category: null, bank_account_id: null, project_id: null, active: false },
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("recognizes accounting-only books and purges their protected journal, custom institutions and cached rule definitions", async () => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  try {
    migrate(db);
    const store = new FinanceStore(sqljsDriver(db));
    await store.sql.execute("INSERT INTO local_business_book(id,functional_currency) VALUES (1,'USD')");
    expect(await store.hasContent()).toBe(true);
    const lines = JSON.stringify([
      { account: "cash", native: "1.00", currency: "USD", functional: 100 },
      { account: "capital", native: "-1.00", currency: "USD", functional: -100 },
    ]);
    await store.sql.execute(
      "INSERT INTO local_journal_entries(source_key,version,entry_kind,recognition_date,memo,facts,lines) VALUES ('seed',1,'posting','2026-01-01','test','{}',?)",
      [lines],
    );
    await expect(store.sql.execute("DELETE FROM local_journal_entries")).rejects.toThrow();
    await store.deleteAllData();
    expect(await store.hasContent()).toBe(false);
    expect(await store.sql.select("SELECT * FROM local_journal_entries")).toEqual([]);
    expect(await store.sql.select("SELECT * FROM local_business_book")).toEqual([]);
  } finally {
    db.close();
  }
});

it("protects only newly rule-tagged downloaded entries from being overwritten by later sync", async () => {
  const { store, api, fields, entry, db } = await setup();
  try {
    const first = await entry("North Books");
    const other = await entry("Unrelated Shop");
    await store.sql.execute("UPDATE transactions SET remote_id=id,locally_modified=0");
    const result = await api.save(null, fields);
    expect(result.applied).toBe(1);
    expect(await store.sql.select("SELECT id,locally_modified FROM transactions ORDER BY id")).toEqual([
      { id: first, locally_modified: 1 },
      { id: other, locally_modified: 0 },
    ]);
    await api.undo(result.rule_batch_id!);
    expect(await store.sql.select("SELECT id FROM transactions WHERE locally_modified=1")).toEqual([]);
  } finally {
    db.close();
  }
});

it("returns a committed edit when tag processing loses its connection and drains the persisted queue on recovery", async () => {
  const {store, fields, api, db} = await setup();
  try {
    await api.save(null, fields);
    const driver = store.sql;
    const select = driver.select;
    let interrupted = false;
    driver.select = async (query, params) => {
      if (interrupted && query.includes("FROM tag_rule_pending p")) throw new Error("database is locked");
      return select(query, params);
    };
    const [id] = await store.record("create", async scoped => {
      const ids = await scoped.ledger.createEntry({kind:"expense", amountCents:90, accountId:Number(fields.bank_account_id),
        occurredOn:"2026-04-12", description:"North Books", category:"Shopping"});
      interrupted = true;
      return ids;
    });
    expect(await driver.select("SELECT transaction_id FROM tag_rule_pending")).toEqual([{transaction_id:id}]);
    interrupted = false;
    expect(await drainTagRules(driver)).toBe(1);
    expect(await driver.select("SELECT transaction_id FROM transaction_tags")).toEqual([{transaction_id:id}]);
    expect(await driver.select("SELECT transaction_id FROM tag_rule_pending")).toEqual([]);
  } finally { db.close(); }
});
