// Accounts & Assets contextual AI, client side (src/accounts/assistantModel.ts, localBackend.ts): local
// interpretation first, value-free learned patterns, and the device ledger as a trusted backend.
import { describe, expect, it, vi } from "vitest";
import { WEB_PRODUCT, followUp } from "@billie/commands";
import { LearningStore, amountsIn, createEngine, interpret, finalRows, reviewedPlan, proposalsFromPlan, templateOf, type AssistantEnv } from "../src/accounts/assistantModel";
import { localBackend, readAccounts } from "../src/accounts/localBackend";
import type { AccountRow } from "../src/accounts/model";

const today = "2026-11-28";
let next = 0;
function row(patch: Partial<AccountRow> = {}): AccountRow {
  next += 1;
  return {
    id: String(next), name: `Account ${next}`, institution: null, last4: null, type: "checking", liability: false, currency: "USD", balance: 10_000,
    archived: false, includeInNetWorth: true, origin: "manual", confirmedOn: today, confirmedBy: "manual", lastEntryOn: null, statementDiffers: false,
    creditLimit: null, sortOrder: next, canDelete: true, ...patch,
  };
}
const typeNames: Record<string, string> = { checking: "Checking", savings: "Savings", cash: "Cash", credit_card: "Credit card", investment: "Investment", loan: "Loan", payment_app: "Payment app", receivable: "Receivable", other: "Other" };
const rows = [
  row({ id: "1", name: "Everyday", institution: "Bank of America", last4: "4821", balance: 120_000 }),
  row({ id: "2", name: "Sapphire", institution: "Chase", type: "credit_card", liability: true, balance: -21_540, confirmedOn: "2026-08-01" }),
  row({ id: "3", name: "Travel", type: "savings", currency: "EUR", balance: 28_000 }),
  row({ id: "4", name: "Wallet", type: "cash", balance: null, confirmedOn: null, confirmedBy: null }),
];
const env = (patch: Partial<AssistantEnv> = {}): AssistantEnv => ({ rows, typeNames, typeOrder: Object.keys(typeNames), currency: "USD", locale: "en",
  product: WEB_PRODUCT, tenant: "web-test", today, newKey: () => "k", ...patch });

describe("local interpretation", () => {
  const declaration = "我有一个招商银行银行，余额为338950.46人民币。";
  it.each([
    [declaration, "招商银行", "338950.46", "CNY"],
    ["I have a Chase account, balance is 48.05 USD.", "大通银行", "48.05", "USD"],
  ])("prepares an editable institution-only declaration: %s", async (text, institution, amount, currency) => {
    const result = await interpret(text, env({ rows: [], locale: "zh-CN" }));
    expect(result.kind).toBe("create");
    if (result.kind !== "create") return;
    expect(result.proposals[0]).toMatchObject({ institution, amount, currency, last4: "", type: "" });
    expect(result.plan?.operations[0].fields.account_type.state).toBe("unknown");
    expect(() => finalRows(result.plan!, result.proposals, "zh-CN")).toThrow();
    const edited = reviewedPlan(result.plan!, [{ ...result.proposals[0], type: "savings", last4: "4532" }]);
    const corrected = followUp("余额改成123.45", edited, { bookCurrency: currency, locale: "zh-CN", today });
    expect(finalRows(corrected!.plan, proposalsFromPlan(corrected!.plan, env()), "zh-CN")[0]).toMatchObject({ institution, type: "savings", last4: "4532", amount: "123.45", currency });
  });

  it.each([1, 2])("resolves a declared balance against %i eligible matches", async count => {
    const matches = Array.from({ length: count }, (_, i) => row({ id: String(20 + i), institution: "CMB", currency: "CNY" }));
    const result = await interpret(declaration, env({ rows: [...matches, row({ institution: "CMB", currency: "USD" })] }));
    expect(result.kind).toBe("plan");
    if (result.kind !== "plan") return;
    expect(result.plan.arguments.balance?.value).toMatchObject({ amountMinor: 33895046, currency: "CNY" });
    if (count === 1) expect(result.plan.arguments.account?.value).toBe(matches[0].id);
    else expect(result.plan.clarification?.options.map(o => o.value)).toEqual(matches.map(r => r.id));
  });

  it("routes a balance update to the named account with the amount, without AI", async () => {
    const result = await interpret("My BoA balance is now $8,000", env());
    expect(result.kind).toBe("plan");
    if (result.kind !== "plan") return;
    expect(result.plan.intent?.actionId).toBe("accounts.update_balance");
    expect(result.plan.arguments.account?.value).toBe("1");
    expect((result.plan.arguments.balance?.value as { amountMinor: number }).amountMinor).toBe(800_000);
  });

  it("takes a single plain number as the balance, in the account's own currency, but not its last four digits", async () => {
    for (const text of ["Everyday balance is now 900", "Everyday 余额是 900", "BoA 4821 is now 900"]) {
      const result = await interpret(text, env());
      expect(result.kind === "plan" && result.plan.status, text).toBe("ready");
      if (result.kind === "plan") expect(result.plan.arguments.balance?.value, text).toMatchObject({ amountMinor: 90_000, currency: "USD" });
    }
    const euro = await interpret("Travel balance is now 300", env());
    expect(euro.kind === "plan" && euro.plan.arguments.balance?.value).toMatchObject({ currency: "EUR" });
    const two = await interpret("Everyday balance is now 900 or 950", env());
    expect(two.kind === "plan" && two.plan.status).toBe("needs_clarification");
  });

  it("answers questions with read commands", async () => {
    for (const [text, action] of [["Which accounts haven't been updated recently?", "accounts.stale"], ["How much do I owe on credit cards?", "accounts.liabilities"]] as const) {
      const result = await interpret(text, env());
      expect(result.kind === "plan" && result.plan.intent?.actionId, text).toBe(action);
    }
  });

  it("proposes new accounts from a sentence and never invents a balance", async () => {
    const result = await interpret("Add a Wells Fargo savings account", env());
    expect(result.kind).toBe("create");
    if (result.kind !== "create") return;
    expect(result.proposals[0]).toMatchObject({ type: "savings", currency: "USD", amount: "" });
  });

  it("reads an amount that ends a sentence (\"$1,200.\") in full", async () => {
    const result = await interpret("I have a Bank of America savings account with $5,000 and a Chase credit card with an outstanding balance of $1,200.", env());
    expect(result.kind === "create" && result.proposals.map((p) => [p.type, p.amount])).toEqual([["savings", "5000"], ["credit_card", "1200"]]);
  });

  it("keeps a wallet and a card as separate proposals and assigns the owed amount to the card", async () => {
    const result = await interpret("A Chase credit card with $500 outstanding and an Alipay wallet", env());
    expect(result.kind === "create" && result.proposals.map(p => [p.type, p.institution, p.amount])).toEqual([
      ["payment_app", "Alipay", ""], ["credit_card", "Chase", "500"],
    ]);
  });

  it("keeps an explicitly denominated debt and never assigns a differently denominated debt to a credit limit", async () => {
    const single = await interpret("I have a Chase credit card with €500 outstanding", env());
    expect(single.kind === "create" && single.proposals[0]).toMatchObject({currency: "EUR", amount: "500"});
    const mixed = await interpret("I have a Chase credit card with a credit limit of $900 and €500 outstanding", env());
    expect(mixed.kind === "create" && mixed.proposals[0]).toMatchObject({currency: "USD", creditLimit: "900", amount: ""});
  });

  it("says merge is unsupported instead of guessing", async () => {
    expect((await interpret("Merge my two Chase accounts", env())).kind).toBe("merge");
  });

  it("reads several currencies from one sentence", () => {
    const amounts = amountsIn("I have 300 USD and 2,000 JPY in cash", env());
    expect(amounts.map((a) => [a.currency, a.minor])).toEqual([["USD", 30_000], ["JPY", 200_000]]);
  });

  it("returns nothing for empty input", async () => {
    expect((await interpret("   ", env())).kind).toBe("none");
  });
});

describe("learned patterns", () => {
  it("keep the sentence shape only: no amounts, no account names", () => {
    const t = templateOf("Everyday is at 1,234.56 now", rows, typeNames);
    expect(t).not.toMatch(/1,?234|Everyday/i);
    expect(t).toContain("#");
    expect(t).toContain("@");
  });

  it("learn only confirmed learnable actions, per storage key, and match later sentences of the same shape", () => {
    const memory = new Map<string, string>();
    const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v) };
    const store = new LearningStore("billie.accounts.learned.v1:a", storage);
    expect(store.learn("Everyday sits at 500", "accounts.update_balance", env())).toBe(true);
    expect(store.learn("make an account", "accounts.create", env())).toBe(false);
    expect(store.match("Sapphire sits at 75", env())).toBe("accounts.update_balance");
    expect(JSON.stringify([...memory.values()])).not.toMatch(/500|Everyday/);
    expect(new LearningStore("billie.accounts.learned.v1:b", storage).size).toBe(0);
  });
});

describe("device backend", () => {
  const ledger = () => ({
    createAccounts: vi.fn(async () => []), updateAccount: vi.fn(async () => ({}) as never), setAccountArchived: vi.fn(async () => {}), adjustBalance: vi.fn(async () => 1),
    userInstitutions: vi.fn(async () => []), accountCategories: vi.fn(async () => []), restoreAccountCategoryDefaults: vi.fn(async () => {}), dimensions: vi.fn(async () => []),
  });

  it("reads report unknown balances as unknown and totals what is owed", () => {
    const owed = readAccounts("accounts.liabilities", {}, rows, today, "USD");
    expect(owed.summary.code).toBe("liabilities_total");
    const found = readAccounts("accounts.find", { type: "cash" }, rows, today, "USD").data as { accounts: Array<{ name: string; balance: string | null }> };
    expect(found.accounts.find((a) => a.name === "Wallet")?.balance).toBeNull();
    expect((readAccounts("accounts.stale", {}, rows, today, "USD").data as { accounts: Array<{ name: string }> }).accounts.map((a) => a.name)).toContain("Sapphire");
  });

  // PWA-026 parity: same fixture and figures as test/integration/finance_accounts_assistant_test.rb.
  it("totals net a mixed list (assets minus what is owed); liabilities total what is owed", () => {
    const totals = (actionId: string, args: Record<string, unknown> = {}) => (readAccounts(actionId, args, rows, today, "USD").data as { totals: Array<{ currency: string; amount: string | null; unknown: number; count: number }> }).totals;
    expect(totals("accounts.find").find((t) => t.currency === "USD")).toEqual({ currency: "USD", amount: "984.60", unknown: 1, count: 3 });
    expect(totals("accounts.find", { type: "credit_card" })).toEqual([{ currency: "USD", amount: "-215.40", unknown: 0, count: 1 }]);
    expect(totals("accounts.liabilities")).toEqual([{ currency: "USD", amount: "215.40", unknown: 0, count: 1 }]);
  });

  it("previews a balance change with the previous and new value, and executes it as an adjustment", async () => {
    const book = ledger();
    const backend = localBackend({ ledger: book, rows: () => rows, today: () => today, primary: () => "USD", refresh: async () => {} });
    const engine = createEngine(env());
    const result = await interpret("Everyday balance is now 900", env(), engine);
    if (result.kind !== "plan") throw Error("expected a plan");
    const preview = await backend.preview(result.plan);
    expect(preview.ok).toBe(true);
    expect(preview.plan.operations?.[0]).toMatchObject({ before: { balance: "1200.00" }, after: { balance: "900.00" } });
    expect((await backend.execute(result.plan)).status).toBe("rejected");
    const [done, replay] = await Promise.all([backend.execute(preview.plan), backend.execute(preview.plan)]);
    expect(replay).toEqual(done);
    expect(book.adjustBalance).toHaveBeenCalledTimes(1);
    expect(done.status).toBe("succeeded");
    expect(book.adjustBalance).toHaveBeenCalledWith(1, 90_000, today);
  });

  it("refuses a currency the book does not keep instead of converting it", async () => {
    const backend = localBackend({ ledger: ledger(), rows: () => rows, today: () => today, primary: () => "USD", refresh: async () => {} });
    await expect(backend.createAccounts([{ name: "Yen", type: "cash", currency: "JPY", institution: "", last4: "", amount: "", date: "" }], "manual", "k")).rejects.toThrow();
  });
});
