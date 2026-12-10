// The financial transfer contract (docs/architecture/financial-transfer-contract.md): moving statements between
// the cloud and local books keeps each row's lifecycle, currency, settlements and relationships, or refuses the
// statement and says so. It never turns a pending, cancelled or foreign-currency row into a posted row in the
// statement's currency (NIGHTLY_REVIEW F5). Synthetic data only; the cloud is a model in this file (mocked).
import type { Database } from "sql.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_ORIGIN } from "../src/services/account";
import { fetchTransferContract } from "../src/services/cloudTransferRead";
import { uploadStatement } from "../src/services/cloudUpload";
import { financialSummary, inEvidenceOrder, isPlainRow, rowProblem, statementRefusal, type TransferAllocation, type TransferLink, type TransferRow } from "../src/services/financialTransfer";
import type { FinanceStore, TransferData, TransferStatement } from "../src/services/store";
import { runTransfer } from "../src/services/transfer";
import { fetchWebData } from "../src/services/webSync";
import { newStore } from "./helpers";

afterEach(() => vi.restoreAllMocks());

// ---- generated books --------------------------------------------------------------------------------------

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (random: () => number, length: number) => Array.from({ length }, () => Math.floor(random() * 16).toString(16)).join("");
const uuid = (random: () => number) => `${hex(random, 8)}-${hex(random, 4)}-4${hex(random, 3)}-a${hex(random, 3)}-${hex(random, 12)}`;
const decimal4 = (cents: number) => `${cents < 0 ? "-" : ""}${Math.trunc(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}00`;
const POSTED = { originalAmount: null, originalCurrency: null, bankPostingStatus: "posted", settlementStatus: "not_required", reconciliationStatus: "unreconciled", settledAmount: null, settledCurrency: null, settledOn: null } as const;

/** One statement with every kind of row the contract carries. Amounts and counts vary with the seed. */
function generatedStatement(seed: number, options: { currency?: "USD"; account?: boolean } = {}): TransferStatement {
  const random = prng(seed);
  const rows: TransferRow[] = [];
  const links: TransferLink[] = [];
  const day = () => `2026-10-${String(1 + Math.floor(random() * 27)).padStart(2, "0")}`;
  const cents = () => -(100 + Math.floor(random() * 90000));
  const base = (label: string, amountCents: number, more: Partial<TransferRow> = {}): TransferRow => ({
    bookedOn: day(), description: `${label} ${rows.length}`, originalDescription: `${label.toUpperCase()} ${seed}-${rows.length}`, amountCents, category: "Uncategorized", taxReview: false, excluded: false,
    kind: amountCents < 0 ? "expense" : "refund", uuid: uuid(random), sourceCurrency: null, lifecycle: { ...POSTED }, settledInto: null, reverses: null, categorySource: "file", note: null, merchant: null, project: null, tags: [], ...more,
  });
  const count = 3 + Math.floor(random() * 4);
  for (let i = 0; i < count; i += 1) {
    rows.push(base("Posted", cents()));
    rows.push(base("Pending", cents(), { lifecycle: { ...POSTED, bankPostingStatus: "pending", settlementStatus: random() < 0.5 ? "unsettled" : "not_required" } }));
    rows.push(base("Cancelled", cents(), { lifecycle: { ...POSTED, bankPostingStatus: "cancelled" } }));
    rows.push(base("Euro", cents(), { sourceCurrency: "EUR", note: "Synthetic note", merchant: `Merchant ${seed}`, tags: ["travel", `tag ${i}`] }));
    const original = cents();
    rows.push(base("Sterling", cents(), { lifecycle: { ...POSTED, originalAmount: decimal4(original), originalCurrency: "GBP" } }));
    // A double charge and the row that offsets it.
    const charge = base("Charge", cents(), { lifecycle: { ...POSTED, bankPostingStatus: "reversed" } });
    rows.push(charge, base("Charge back", -charge.amountCents, { reverses: charge.uuid }));
    // A purchase and its partial refund.
    const purchase = base("Purchase", -(20000 + Math.floor(random() * 5000)));
    const refund = base("Refund", 1000 + Math.floor(random() * 5000));
    rows.push(purchase, refund);
    links.push({ type: "refund_of", from: refund.uuid!, to: purchase.uuid!, amountCents: refund.amountCents, status: "confirmed", decidedBy: "user" });
    // A foreign purchase recorded when it was made, settled by the bank row that arrived later.
    const settledCents = cents();
    const on = day();
    const bank = base("Bank settlement", settledCents, { bookedOn: on, lifecycle: { ...POSTED, reconciliationStatus: "reconciled" } });
    const allocation: TransferAllocation = { settled_amount: decimal4(settledCents), settled_currency: "USD", settlement_date: on, original_amount: decimal4(original), rate: "1.085", rate_from: "EUR", rate_source: "disclosed", fee_amount: null, bank_reference: null, source: bank.uuid, settlement: null };
    const entry = base("Settled", original, { sourceCurrency: "EUR", allocations: [allocation],
      lifecycle: { originalAmount: decimal4(original), originalCurrency: "EUR", bankPostingStatus: "posted", settlementStatus: "settled", reconciliationStatus: "reconciled", settledAmount: decimal4(settledCents), settledCurrency: "USD", settledOn: on } });
    bank.settledInto = entry.uuid;
    rows.push(entry, bank);
    // Half of a purchase settled so far, by a typed-in amount (no bank row).
    const part = Math.trunc(settledCents / 2) || -1;
    rows.push(base("Partly settled", original, { sourceCurrency: "EUR", allocations: [{ settled_amount: decimal4(part), settled_currency: "USD", settlement_date: on, original_amount: null, rate: null, rate_from: null, rate_source: "none", fee_amount: null, bank_reference: null, source: null, settlement: null }],
      lifecycle: { originalAmount: decimal4(original), originalCurrency: "EUR", bankPostingStatus: "pending", settlementStatus: "partially_settled", reconciliationStatus: "reconciled", settledAmount: decimal4(part), settledCurrency: "USD", settledOn: on } }));
  }
  rows.sort((a, b) => a.bookedOn.localeCompare(b.bookedOn));
  return {
    filename: `generated-${seed}.csv`, currency: options.currency ?? "USD", sha256: hex(prng(seed + 7919), 64), closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-11-01T00:00:00.000Z",
    account: options.account === false ? null : { institution: "Synthetic Bank", last4: "4321", kind: "credit_card" }, rows, links,
  };
}
const book = (...statements: TransferStatement[]): TransferData => ({ statements, rules: [] });

// ---- a model of the cloud (mocked; the real server is tested in test/integration/client_api_transfer_contract_test.rb) ----

interface CloudModel { contract: number[] | null; statements: Array<Record<string, unknown>>; rows: Array<Record<string, unknown>>; uploads: Array<Record<string, unknown>>; failUploadsAfter: number | null; answer: ((statement: Record<string, unknown>) => Response | null) | null }
function cloudModel(contract: number[] | null = [1, 2]): CloudModel {
  return { contract, statements: [], rows: [], uploads: [], failUploadsAfter: null, answer: null };
}
/** Stores an upload the way the server does: all of the statement or none of it; the same file hash only once. */
function serve(model: CloudModel) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input).replace(`${API_ORIGIN}/api/client/v1/finance`, "");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init?.method === "POST") {
      if (model.failUploadsAfter !== null && model.uploads.length >= model.failUploadsAfter) throw new TypeError("network down");
      const statement = (JSON.parse(String(init.body)) as { statement: Record<string, unknown> }).statement;
      const custom = model.answer?.(statement);
      if (custom) return custom;
      const version = statement.contract_version as number | undefined;
      if (version !== undefined && !(model.contract ?? [1]).includes(version)) return json({ error: "unsupported_contract_version", supported: model.contract ?? [1] }, 422);
      const existing = model.statements.find((s) => s.sha256 === statement.sha256);
      if (existing) return json({ id: existing.id, created: false, ...(version ? { contract_version: version } : {}) });
      model.uploads.push(statement);
      const id = model.statements.length + 1;
      const transactions = statement.transactions as Array<Record<string, unknown>>;
      model.statements.push({ id, filename: statement.filename, currency: statement.currency, sha256: statement.sha256, transaction_count: transactions.length, closing_balance: null, closing_balance_on: null, imported_at: "2026-11-02T00:00:00Z" });
      const links = (statement.links as Array<Record<string, unknown>> | undefined) ?? [];
      for (const row of transactions) {
        // A version 1 server reads none of the lifecycle keys: every row is posted in the statement's currency.
        const facts = version === 2 ? row : {};
        model.rows.push({
          id: model.rows.length + 1, uuid: facts.uuid, statement_id: id, booked_on: row.booked_on, description: row.description, original_description: row.original_description, amount: row.amount, category: row.category,
          kind: row.kind, tax_review: row.tax_review, excluded: row.excluded, source_currency: facts.source_currency ?? statement.currency, settlement_fx: null, confirmed_fx: null,
          original_amount: facts.original_amount ?? null, original_currency: facts.original_currency ?? null, bank_posting_status: facts.bank_posting_status ?? "posted", settlement_status: facts.settlement_status ?? "not_required",
          reconciliation_status: facts.reconciliation_status ?? "unreconciled", settled_amount: facts.settled_amount ?? null, settled_currency: facts.settled_currency ?? null, settled_on: facts.settled_on ?? null,
          settlement_allocations: ((facts.settlement_allocations as Array<Record<string, unknown>> | undefined) ?? []).map((a) => ({ ...a, source_uuid: a.source, settlement_uuid: a.settlement })),
          settled_into_uuid: facts.settled_into ?? null, reverses_uuid: facts.reverses ?? null, note: facts.note ?? null, category_source: facts.category_source ?? "file",
          links: links.filter((link) => link.from === facts.uuid).map((link) => ({ type: link.type, to_uuid: link.to, amount: link.amount, status: link.status, decided_by: link.decided_by })),
        });
      }
      return json({ id, created: true, ...(version ? { contract_version: version, relationships_dropped: 0, reconciliation_reset: 0 } : {}) }, 201);
    }
    if (path === "") return json({ currency: "USD", version: "v1", statement_count: model.statements.length, transaction_count: model.rows.length, ...(model.contract ? { transfer_contract: { current: Math.max(...model.contract), supported: model.contract } } : {}) });
    if (path === "/statements") return json({ statements: model.statements });
    if (path.startsWith("/transactions")) return json({ transactions: model.rows, next_after_id: null });
    if (path.startsWith("/rules")) return json({ rules: [] });
    return json({ categories: [] });
  });
}

const stores = async () => {
  const a = await newStore();
  const b = await newStore();
  const context = { getToken: () => "synthetic-token", openStore: async (id: string): Promise<FinanceStore> => (id === "a" ? a.store : b.store) };
  return { a, b, context };
};
const summaryOf = async (store: FinanceStore) => financialSummary((await store.exportData()).statements);
const scalar = (db: Database, sql: string) => db.exec(sql)[0]?.values[0]?.[0] ?? null;
/** What the cloud model holds, read through the real download adapter into a third, empty book. */
async function summaryOfCloud() {
  const { store } = await newStore();
  await runTransfer({ kind: "cloud" }, { kind: "local", id: "x" }, false, { getToken: () => "synthetic-token", openStore: async () => store });
  return summaryOf(store);
}

describe("the defect: lifecycle and currency survive every direction", () => {
  it("cloud → local keeps pending, cancelled, reversed, settled and foreign-currency rows as they are", async () => {
    const model = cloudModel();
    serve(model);
    const { a, context } = await stores();
    const source = generatedStatement(11);
    // Put the statement in the cloud model through the real upload adapter.
    await uploadStatement("synthetic-token", source, 2);
    const outcome = await runTransfer({ kind: "cloud" }, { kind: "local", id: "a" }, false, context);
    expect(outcome).toMatchObject({ statementsAdded: 1, transactionsAdded: source.rows.length, refused: [], relationshipsDropped: 0, reconciliationReset: 0 });

    const count = (where: string) => Number(scalar(a.db, `SELECT COUNT(*) FROM transactions WHERE ${where}`));
    const sent = (test: (row: TransferRow) => boolean) => source.rows.filter(test).length;
    expect(count("bank_posting_status = 'pending'")).toBe(sent((row) => row.lifecycle!.bankPostingStatus === "pending"));
    expect(count("bank_posting_status = 'cancelled'")).toBe(sent((row) => row.lifecycle!.bankPostingStatus === "cancelled"));
    expect(count("bank_posting_status = 'reversed'")).toBe(sent((row) => row.lifecycle!.bankPostingStatus === "reversed"));
    expect(count("currency = 'EUR'")).toBe(sent((row) => row.sourceCurrency === "EUR"));
    expect(count("settlement_status = 'settled' AND settled_currency = 'USD'")).toBe(sent((row) => row.lifecycle!.settlementStatus === "settled"));
    expect(count("settled_into_id IS NOT NULL")).toBe(sent((row) => !!row.settledInto));
    expect(count("reverses_transaction_id IS NOT NULL")).toBe(sent((row) => !!row.reverses));
    expect(Number(scalar(a.db, "SELECT COUNT(*) FROM settlements WHERE status = 'confirmed' AND decided_by = 'import'"))).toBe(sent((row) => !!row.allocations?.length));
    expect(Number(scalar(a.db, "SELECT COUNT(*) FROM settlements WHERE source_transaction_id IS NOT NULL"))).toBe(sent((row) => !!row.settledInto));
    expect(Number(scalar(a.db, "SELECT COUNT(*) FROM transaction_links WHERE link_type = 'refund_of' AND status = 'confirmed'"))).toBe(source.links!.length);
    // The identifiers are the source's own.
    expect(Number(scalar(a.db, `SELECT COUNT(*) FROM transactions WHERE uuid IN (${source.rows.map((row) => `'${row.uuid}'`).join(",")})`))).toBe(source.rows.length);
    // What the app shows: live rows only, each in the currency it was recorded in.
    const shown = await a.store.transactions();
    expect(shown).toHaveLength(source.rows.length - sent((row) => !!row.settledInto));
    expect(shown.filter((row) => row.sourceCurrency === "EUR")).toHaveLength(sent((row) => row.sourceCurrency === "EUR"));
    expect(await summaryOf(a.store)).toEqual(financialSummary([source]));
  });

  it("local → local keeps the same facts, and a second run adds nothing", async () => {
    const { a, b, context } = await stores();
    const source = generatedStatement(23);
    await a.store.mergeData(book(source));
    const first = await runTransfer({ kind: "local", id: "a" }, { kind: "local", id: "b" }, false, context);
    expect(first).toMatchObject({ statementsAdded: 1, refused: [], relationshipsDropped: 0, reconciliationReset: 0 });
    expect(await summaryOf(b.store)).toEqual(financialSummary([source]));
    expect(await summaryOf(b.store)).toEqual(await summaryOf(a.store));
    const again = await runTransfer({ kind: "local", id: "a" }, { kind: "local", id: "b" }, false, context);
    expect(again).toMatchObject({ statementsAdded: 0, skipped: 1 });
    expect(await summaryOf(b.store)).toEqual(financialSummary([source]));
  });

  it("local → cloud sends every fact under contract version 2", async () => {
    const model = cloudModel();
    serve(model);
    const { a, context } = await stores();
    const source = generatedStatement(31);
    await a.store.mergeData(book(source));
    const outcome = await runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context);
    expect(outcome).toMatchObject({ statementsAdded: 1, refused: [] });
    const [upload] = model.uploads;
    expect(upload.contract_version).toBe(2);
    const rows = upload.transactions as Array<Record<string, unknown>>;
    const pending = rows.find((row) => row.bank_posting_status === "pending" && row.settlement_status !== "partially_settled")!;
    expect(pending).toBeDefined();
    expect(rows.filter((row) => row.bank_posting_status === "cancelled")).toHaveLength(source.rows.filter((row) => row.lifecycle!.bankPostingStatus === "cancelled").length);
    expect(rows.filter((row) => row.source_currency === "EUR")).toHaveLength(source.rows.filter((row) => row.sourceCurrency === "EUR").length);
    const settled = rows.find((row) => row.settlement_status === "settled")!;
    expect(settled.settlement_allocations).toMatchObject([{ settled_currency: "USD", rate: "1.085", rate_from: "EUR", rate_source: "disclosed" }]);
    expect(rows.some((row) => row.uuid === (settled.settlement_allocations as Array<{ source: string }>)[0].source && row.settled_into === settled.uuid)).toBe(true);
    expect((upload.links as unknown[]).length).toBe(source.links!.length);
    // Decimals leave as exact text, never as numbers.
    expect(typeof settled.settled_amount).toBe("string");
    expect(typeof settled.original_amount).toBe("string");
  });
});

describe("round trips keep balances per currency, lifecycle and relationships", () => {
  it.each([101, 202, 303, 404, 505, 606])("local → cloud → local (seed %i)", async (seed) => {
    const model = cloudModel();
    serve(model);
    const { a, b, context } = await stores();
    const source = book(generatedStatement(seed), generatedStatement(seed + 1));
    await a.store.mergeData(source);
    const before = await summaryOf(a.store);
    expect(before).toEqual(financialSummary(source.statements));
    await runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context);
    const down = await runTransfer({ kind: "cloud" }, { kind: "local", id: "b" }, false, context);
    expect(down.refused).toEqual([]);
    expect(await summaryOf(b.store)).toEqual(before);
    // The source book is unchanged by having been read.
    expect(await summaryOf(a.store)).toEqual(before);
  });

  it.each([111, 222, 333, 444])("cloud → local → cloud (seed %i)", async (seed) => {
    const first = cloudModel();
    const spy = serve(first);
    const { a, context } = await stores();
    for (const statement of [generatedStatement(seed), generatedStatement(seed + 1)]) await uploadStatement("synthetic-token", statement, 2);
    const inCloud = await summaryOfCloud();
    await runTransfer({ kind: "cloud" }, { kind: "local", id: "a" }, false, context);
    expect(await summaryOf(a.store)).toEqual(inCloud);
    // Up into a second, empty cloud book.
    spy.mockRestore();
    serve(cloudModel());
    const up = await runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context);
    expect(up).toMatchObject({ statementsAdded: 2, refused: [] });
    expect(await summaryOfCloud()).toEqual(inCloud);
  });

  it("the summary tells posted from pending and one currency from another", () => {
    const statement = generatedStatement(5);
    const asPosted = { ...statement, rows: statement.rows.map((row) => ({ ...row, lifecycle: { ...POSTED }, sourceCurrency: null, allocations: undefined, settledInto: null, reverses: null })) };
    expect(financialSummary([asPosted])).not.toEqual(financialSummary([statement]));
    expect(Object.keys(financialSummary([statement]).posting).sort()).toEqual(["EUR", "USD"]);
    expect(Object.keys(financialSummary([asPosted]).posting)).toEqual(["USD"]);
  });
});

describe("a destination that cannot store a row as stated refuses the statement and says so", () => {
  it("a cloud row with a lifecycle status this build does not know: its statement stays out, the others arrive", async () => {
    const model = cloudModel();
    serve(model);
    const { a, context } = await stores();
    await uploadStatement("synthetic-token", generatedStatement(41), 2);
    await uploadStatement("synthetic-token", generatedStatement(42), 2);
    const odd = model.rows.find((row) => row.statement_id === 2)!;
    odd.bank_posting_status = "voided";
    const outcome = await runTransfer({ kind: "cloud" }, { kind: "local", id: "a" }, false, context);
    expect(outcome.statementsAdded).toBe(1);
    expect(outcome.refused).toEqual([{ filename: "generated-42.csv", sha256: model.statements[1].sha256, reason: "unknown_lifecycle", rows: 1 }]);
    expect(Number(scalar(a.db, "SELECT COUNT(*) FROM statements WHERE filename = 'generated-42.csv'"))).toBe(0);
    expect(await summaryOf(a.store)).toEqual(financialSummary([generatedStatement(41)]));
    // Once a build knows the status (here: the server corrects it), the same transfer brings the statement.
    odd.bank_posting_status = "posted";
    const later = await runTransfer({ kind: "cloud" }, { kind: "local", id: "a" }, false, context);
    expect(later).toMatchObject({ statementsAdded: 1, skipped: 1, refused: [] });
  });

  it("a server from before the contract gets plain statements only: nothing with a lifecycle is sent to it", async () => {
    const model = cloudModel(null);
    serve(model);
    const { a, context } = await stores();
    const plain: TransferStatement = { ...generatedStatement(51), filename: "plain.csv", sha256: "a".repeat(64), links: [] };
    plain.rows = plain.rows.filter((row) => isPlainRow(row, "USD") && !row.reverses).slice(0, 4);
    const rich = generatedStatement(52);
    await a.store.mergeData(book(plain, rich));
    const outcome = await runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context);
    expect(outcome.statementsAdded).toBe(1);
    expect(outcome.refused).toEqual([{ filename: rich.filename, sha256: rich.sha256, reason: "server_contract_too_old", rows: rich.rows.filter((row) => !isPlainRow(row, "USD")).length }]);
    expect(model.uploads).toHaveLength(1);
    expect(model.uploads[0].filename).toBe("plain.csv");
    expect(model.uploads[0]).not.toHaveProperty("contract_version");
    expect(Object.keys((model.uploads[0].transactions as Array<Record<string, unknown>>)[0]).sort()).toEqual(["amount", "booked_on", "category", "description", "excluded", "kind", "original_description", "tax_review"]);
    // Nothing in that cloud book is a row whose meaning was lost.
    expect(model.rows.every((row) => row.bank_posting_status === "posted" && row.source_currency === "USD")).toBe(true);
  });

  it("a server that refuses the version or a row is reported, and a version 2 upload answered as version 1 is an error", async () => {
    const model = cloudModel([1, 2]);
    serve(model);
    const { a, context } = await stores();
    await a.store.mergeData(book(generatedStatement(61)));
    model.answer = () => new Response(JSON.stringify({ error: "unsupported_contract_version", supported: [1, 3] }), { status: 422 });
    expect((await runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context)).refused).toMatchObject([{ reason: "unsupported_contract_version" }]);
    model.answer = () => new Response(JSON.stringify({ error: "unrepresentable", rows: [{ index: 3, reason: "settlement_needs_account" }, { index: 9, reason: "settlement_needs_account" }] }), { status: 422 });
    expect((await runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context)).refused).toMatchObject([{ reason: "settlement_needs_account", rows: 2 }]);
    model.answer = () => new Response(JSON.stringify({ id: 9, created: true }), { status: 201 });
    await expect(runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context)).rejects.toThrow();
    expect(model.uploads).toHaveLength(0);
  });

  it("reads the versions a server offers", async () => {
    const spy = serve(cloudModel([1, 2]));
    expect(await fetchTransferContract("synthetic-token")).toEqual([1, 2]);
    spy.mockRestore();
    serve(cloudModel(null));
    expect(await fetchTransferContract("synthetic-token")).toEqual([1]);
  });

  it("a row whose settlement facts do not agree is a refusal, not a repair", () => {
    const statement = generatedStatement(71);
    const settled = statement.rows.find((row) => row.lifecycle!.settlementStatus === "settled")!;
    expect(rowProblem(settled)).toBeNull();
    expect(rowProblem({ ...settled, allocations: [] })).toBe("settlement_evidence_missing");
    expect(rowProblem({ ...settled, lifecycle: { ...settled.lifecycle!, settledAmount: "-1.0000" } })).toBe("inconsistent_lifecycle");
    expect(rowProblem({ ...settled, lifecycle: { ...settled.lifecycle!, bankPostingStatus: "cancelled" } })).toBe("inconsistent_lifecycle");
    expect(rowProblem({ ...settled, lifecycle: { ...settled.lifecycle!, bankPostingStatus: "voided" as never } })).toBe("unknown_lifecycle");
    expect(rowProblem({ ...statement.rows[0], sourceCurrency: "euro" })).toBe("unsupported_currency");
    expect(statementRefusal({ ...statement, rows: [{ ...settled, allocations: [] }, statement.rows[0]] })).toMatchObject({ reason: "settlement_evidence_missing", rows: 1 });
  });

  it("refuses a shared settlement when its parts specify different bank dates", () => {
    const statement = generatedStatement(71);
    const row = statement.rows.find((item) => item.lifecycle?.settlementStatus === "settled")!;
    const part = { ...row.allocations![0], settlement: crypto.randomUUID(), rate: null, rate_from: null, rate_source: "none" as const };
    const first = { ...row, allocations: [part] };
    const second = { ...row, uuid: crypto.randomUUID(), allocations: [{ ...part, settlement_date: "2024-02-29" }] };
    expect(statementRefusal({ ...statement, rows: [first, second] })?.reason).toBe("settlement_mismatch");
  });

  it("keeps a shared payout on local merge and refuses uploading its two partial statements", async () => {
    const model = cloudModel();
    serve(model);
    const { a, context } = await stores();
    const first = generatedStatement(83);
    const second = generatedStatement(84);
    const shared = crypto.randomUUID();
    for (const statement of [first, second]) {
      statement.links = [];
      statement.rows = statement.rows.filter((row) => row.lifecycle?.settlementStatus === "settled").slice(0, 2);
      for (const row of statement.rows) {
        row.allocations = row.allocations!.map((part) => ({
          ...part, settlement: shared, settlement_date: "2026-10-28", rate: null, rate_from: null, rate_source: "none", source: null,
        }));
      }
    }
    const outcome = await a.store.mergeData(book(first, second));
    expect(outcome.statementsAdded).toBe(2);
    expect(scalar(a.db, "SELECT COUNT(*) FROM settlements")).toBe(1);
    expect(scalar(a.db, "SELECT COUNT(*) FROM settlement_allocations")).toBe(4);
    const upload = await runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context);
    expect(upload.refused).toEqual([first, second].map((statement) => ({
      filename: statement.filename, sha256: statement.sha256, reason: "settlement_evidence_missing", rows: 2,
    })));
    expect(model.uploads).toHaveLength(0);
  });

  it("exports the shared payout and its remapped bank row after automatic website sync", async () => {
    const model = cloudModel();
    serve(model);
    const { a } = await stores();
    const statement = generatedStatement(85);
    const entries = statement.rows.filter((row) => row.lifecycle?.settlementStatus === "settled").slice(0, 2);
    const payout = statement.rows.find((row) => row.settledInto === entries[0].uuid)!;
    const shared = crypto.randomUUID();
    for (const entry of entries) {
      entry.allocations = entry.allocations!.map((part) => ({
        ...part, settlement: shared, settlement_parts: 2, settlement_date: payout.bookedOn,
        rate: null, rate_from: null, rate_source: "none", bank_reference: "payout-ref", source: payout.uuid,
      }));
    }
    await uploadStatement("synthetic-token", { ...statement, rows: [...entries, payout], links: [] }, 2);
    model.rows[2].settled_into_id = model.rows[0].id;
    for (const row of model.rows.slice(0, 2)) {
      (row.settlement_allocations as Array<Record<string, unknown>>)[0].source_id = model.rows[2].id;
    }
    await a.store.applyWebData(await fetchWebData("synthetic-token"));
    const exported = (await a.store.exportData()).statements[0];
    const bank = exported.rows.find((row) => row.description === payout.description)!;
    expect(bank.uuid).not.toBe(payout.uuid);
    const allocations = exported.rows.flatMap((row) => row.allocations ?? []);
    expect(allocations).toHaveLength(2);
    for (const allocation of allocations) {
      expect(allocation).toMatchObject({ settlement: shared, settlement_parts: 2, source: bank.uuid, bank_reference: "payout-ref" });
    }
  });

  it("a local book refuses such a statement as a whole and takes the rest", async () => {
    const { a } = await stores();
    const good = generatedStatement(81);
    const bad = generatedStatement(82);
    const settled = bad.rows.find((row) => row.lifecycle!.settlementStatus === "settled")!;
    settled.allocations = [];
    const result = await a.store.mergeData(book(good, bad));
    expect(result).toMatchObject({ statementsAdded: 1, refused: [{ filename: bad.filename, reason: "settlement_evidence_missing", rows: 1 }] });
    expect(await summaryOf(a.store)).toEqual(financialSummary([good]));
  });
});

describe("an interrupted transfer leaves no partial financial record", () => {
  it("a local merge that fails part-way changes nothing, and the repaired transfer then completes", async () => {
    const { a } = await stores();
    const first = generatedStatement(91);
    const second = generatedStatement(92);
    // The second statement fails in the database after the first one's rows were already queued: a note longer
    // than the column allows is caught by the CHECK constraint inside the single transaction.
    const broken = { ...second, rows: second.rows.map((row, index) => (index === second.rows.length - 1 ? { ...row, bookedOn: null as unknown as string } : row)) };
    await expect(a.store.mergeData(book(first, broken))).rejects.toThrow();
    for (const table of ["statements", "transactions", "settlements", "settlement_allocations", "transaction_links", "merchants", "tags", "fx_transaction_evidence"]) {
      expect(Number(scalar(a.db, `SELECT COUNT(*) FROM ${table} WHERE ${table === "statements" ? "COALESCE(source_format, '') <> 'manual'" : "1"}`)), table).toBe(0);
    }
    const result = await a.store.mergeData(book(first, second));
    expect(result).toMatchObject({ statementsAdded: 2 });
    expect(await summaryOf(a.store)).toEqual(financialSummary([first, second]));
  });

  it("an upload that stops between statements is finished by running it again: each statement is whole or absent", async () => {
    const model = cloudModel();
    serve(model);
    const { a, context } = await stores();
    const source = book(generatedStatement(93), generatedStatement(94), generatedStatement(95));
    await a.store.mergeData(source);
    model.failUploadsAfter = 1;
    await expect(runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context)).rejects.toThrow();
    expect(model.statements).toHaveLength(1);
    expect(model.rows).toHaveLength((model.uploads[0].transactions as unknown[]).length);
    model.failUploadsAfter = null;
    const resumed = await runTransfer({ kind: "local", id: "a" }, { kind: "cloud" }, false, context);
    expect(resumed).toMatchObject({ statementsAdded: 2, skipped: 1, refused: [] });
    expect(await summaryOfCloud()).toEqual(await summaryOf(a.store));
  });

  it("statements whose settlement evidence is in another statement are sent after it", () => {
    const first = generatedStatement(96);
    const second = generatedStatement(97);
    const entry = first.rows.find((row) => row.allocations?.[0]?.source)!;
    const evidence = second.rows.find((row) => row.settledInto)!;
    entry.allocations![0].source = evidence.uuid;
    expect(inEvidenceOrder([first, second]).map((statement) => statement.filename)).toEqual([second.filename, first.filename]);
    expect(inEvidenceOrder([second, first]).map((statement) => statement.filename)).toEqual([second.filename, first.filename]);
  });
});

describe("compatibility with data written before the contract", () => {
  it("a version 1 statement (no lifecycle, no identifiers) merges as posted rows, as before", async () => {
    const { a } = await stores();
    const legacy: TransferStatement = { filename: "old.csv", currency: "USD", sha256: "d".repeat(64), closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-01-01T00:00:00.000Z",
      rows: [{ bookedOn: "2026-01-02", description: "Old row", amountCents: -500, category: "Uncategorized", taxReview: false, excluded: false }] };
    expect(await a.store.mergeData(book(legacy))).toMatchObject({ statementsAdded: 1, transactionsAdded: 1 });
    const [row] = (await a.store.exportData()).statements[0].rows;
    expect(row).toMatchObject({ amountCents: -500, sourceCurrency: null, lifecycle: { bankPostingStatus: "posted", settlementStatus: "not_required" } });
    expect(row.uuid).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("an identifier the target already uses is not reused, and relationships still resolve", async () => {
    const { a } = await stores();
    const source = generatedStatement(99);
    await a.store.mergeData(book(source));
    const copy = { ...generatedStatement(99), sha256: "e".repeat(64), filename: "same-rows-other-file.csv" };
    await a.store.mergeData(book(copy));
    expect(Number(scalar(a.db, "SELECT COUNT(*) FROM transactions"))).toBe(source.rows.length * 2);
    expect(Number(scalar(a.db, "SELECT COUNT(DISTINCT uuid) FROM transactions"))).toBe(source.rows.length * 2);
    expect(await summaryOf(a.store)).toEqual(financialSummary([source, copy]));
  });
});
