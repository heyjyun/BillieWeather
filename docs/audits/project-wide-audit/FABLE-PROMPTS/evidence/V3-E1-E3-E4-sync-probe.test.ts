import { appendFileSync } from "node:fs"; const LOG = (...a: unknown[]) => appendFileSync("/private/tmp/claude-502/s/611616858746/scratchpad/v3/out.txt", a.map(String).join(" ") + "\n");
import { newStore } from "/Users/helloworld/Documents/Develop/BillieWeather/clients/universal/test/helpers";
import { FinanceStore, type SqlDriver, type WebData } from "/Users/helloworld/Documents/Develop/BillieWeather/clients/universal/src/services/store";
import { sqljsDriver } from "/Users/helloworld/Documents/Develop/BillieWeather/clients/universal/src/services/sqljsDriver";
import { applyWebTransactionDimensions } from "/Users/helloworld/Documents/Develop/BillieWeather/clients/universal/src/services/webSync";

type Tx = { id: number; cents: number; kind?: string; text?: string; category?: string };
const web = (rows: Tx[]): WebData => ({
  currency: "USD",
  statements: [{ remoteId: 501, filename: "m.pdf", currency: "USD", sha256: "f".repeat(64), transactionCount: rows.length, closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-04-01T00:00:00Z" }],
  transactions: rows.map((r) => ({ remoteId: r.id, remoteStatementId: 501, bookedOn: "2026-03-02", description: r.text ?? "SYNTH " + r.id, amountCents: r.cents, category: r.category ?? "Shopping", taxReview: false, excluded: false, ...(r.kind ? { kind: r.kind } : {}) })),
  rules: [],
} as WebData);
const q = (db: any, sql: string) => db.exec(sql)[0]?.values ?? [];

describe("E1 refund poison pill", () => {
  it("aborts every later download", async () => {
    const { store, db } = await newStore();
    await store.applyWebData(web([{ id: 77, cents: -5000 }]));
    const W = Number(q(db, "SELECT id FROM transactions WHERE remote_id=77")[0][0]);
    const acct = await store.ledger.createAccount({ name: "Chk", type: "checking", currency: "USD" });
    const [R] = await store.ledger.createEntry({ kind: "income", amountCents: 3000, occurredOn: "2026-03-05", accountId: acct.id, category: "Income" } as any);
    const cands = await store.ledger.refundCandidates({});
    LOG("E1 candidates include web copy:", cands.some((c) => c.id === W));
    await store.ledger.linkRefund(R, W);
    LOG("E1 links", JSON.stringify(q(db, "SELECT link_type,from_transaction_id,to_transaction_id,status FROM transaction_links")), "W.locally_modified", q(db, "SELECT locally_modified FROM transactions WHERE id="+W));
    for (const variant of [[{ id: 77, cents: -5000, kind: "transfer" }, { id: 78, cents: -100 }], [{ id: 77, cents: -2000 }, { id: 78, cents: -100 }]] as Tx[][]) {
      for (let attempt = 0; attempt < 2; attempt++) {
        let err: unknown = null;
        try { await store.applyWebData(web(variant)); } catch (e) { err = e; }
        LOG("E1 variant", JSON.stringify(variant[0]), "attempt", attempt, "error:", String(err), "row78 present:", q(db, "SELECT count(*) FROM transactions WHERE remote_id=78")[0][0]);
      }
    }
  });
});

describe("E3 web deletion of edited copy", () => {
  it("hard deletes and half-links partner", async () => {
    const { store, db } = await newStore();
    await store.applyWebData(web([{ id: 90, cents: 5000, kind: "income", category: "Income" }, { id: 91, cents: -700 }]));
    const W = Number(q(db, "SELECT id FROM transactions WHERE remote_id=90")[0][0]);
    const W91 = Number(q(db, "SELECT id FROM transactions WHERE remote_id=91")[0][0]);
    const acct = await store.ledger.createAccount({ name: "Chk", type: "checking", currency: "USD" });
    const [L] = await store.ledger.createEntry({ kind: "expense", amountCents: 5000, occurredOn: "2026-03-02", accountId: acct.id, category: "Shopping" } as any);
    await store.ledger.linkTransfer(L, W);
    await store.ledger.setTags([W91], ["mytag"]);
    LOG("E3 before: L", JSON.stringify(q(db, "SELECT kind,amount_cents FROM transactions WHERE id="+L)), "W", JSON.stringify(q(db, "SELECT kind,locally_modified FROM transactions WHERE id="+W)), "links", JSON.stringify(q(db, "SELECT link_type FROM transaction_links")), "W91", JSON.stringify(q(db, "SELECT locally_modified FROM transactions WHERE id="+W91)));
    const res = await store.applyWebData(web([]));
    LOG("E3 result", JSON.stringify(res));
    LOG("E3 after: W rows (incl deleted)", JSON.stringify(q(db, "SELECT id,deleted_at FROM transactions WHERE id IN ("+W+","+W91+")")), "L", JSON.stringify(q(db, "SELECT kind,deleted_at FROM transactions WHERE id="+L)), "links", JSON.stringify(q(db, "SELECT count(*) FROM transaction_links")), "tags", JSON.stringify(q(db, "SELECT count(*) FROM transaction_tags")));
  });
});

describe("E4 read-then-write race", () => {
  it("applyWebData reverts a concurrent category edit", async () => {
    const { store: base, db } = await newStore();
    const state: { hook: null | (() => Promise<void>) } = { hook: null };
    const inner = sqljsDriver(db);
    const wrapped: SqlDriver = { ...inner, select: async (sql: string, params?: unknown[]) => {
      if (state.hook && (sql.includes("COALESCE(original_description, description) AS description") || sql.includes("SELECT tag_id FROM transaction_tags"))) { const h = state.hook; state.hook = null; await h(); }
      return inner.select(sql, params as any);
    } } as SqlDriver;
    const store = new FinanceStore(wrapped);
    await store.applyWebData(web([{ id: 60, cents: -900, text: "SYNTH A" }]));
    const W = Number(q(db, "SELECT id FROM transactions WHERE remote_id=60")[0][0]);
    state.hook = async () => { await store.setCategory(W, "Groceries" as any, false); LOG("E4 mid-download edit:", JSON.stringify(q(db, "SELECT category,locally_modified FROM transactions WHERE id="+W))); };
    await store.applyWebData(web([{ id: 60, cents: -900, text: "SYNTH A renamed" }, { id: 61, cents: -100 }]));
    LOG("E4a after:", JSON.stringify(q(db, "SELECT category,locally_modified,description FROM transactions WHERE id="+W)));
    // tags pass
    const dims = { merchant: new Map<number, number>(), project: new Map<number, number>(), tag: new Map<number, number>() } as any;
    const W61 = Number(q(db, "SELECT id FROM transactions WHERE remote_id=61")[0][0]);
    state.hook = async () => { await store.ledger.setTags([W61], ["mine"]); LOG("E4 mid tag edit:", JSON.stringify(q(db, "SELECT count(*) FROM transaction_tags WHERE transaction_id="+W61)), JSON.stringify(q(db, "SELECT locally_modified FROM transactions WHERE id="+W61))); };
    const n = await applyWebTransactionDimensions(store, [{ remoteId: 61, merchantRemoteId: null, projectRemoteId: null, tagRemoteIds: [] }], dims);
    LOG("E4b changed", n, "tags after:", JSON.stringify(q(db, "SELECT count(*) FROM transaction_tags WHERE transaction_id="+W61)));
  });
});
