// The desktop command bar's Billie Command routes, end to end on a real (in-memory sql.js) database:
// quick entries read on this device, the server's interpretation mapped onto local actions (the server is MOCKED:
// `remote` returns fixed plans, no network), offline fallback, and the same preview → confirm → idempotency → undo.

import { ActionExecutor, DialogueSession, NaturalLanguageEngine, PROTOCOL_VERSION, type ActionPlan, type ExecutionContext } from "@nlae/core";
import { createLocalController } from "@nlae/react";
import type { Transaction } from "@billie/shared-types";
import { newStore } from "../helpers";
import { billieRegistry, PRODUCT } from "../../src/commands/actions";
import { createAuthorizer, createEntities, createHandlers, type HostDeps } from "../../src/commands/handlers";
import { createDesktopController, decimalCents, serverDate, serverPeriod } from "../../src/commands/desktopController";
import { entriesText, readQuickEntry } from "../../src/commands/quickEntry";
import type { Interpretation } from "../../src/services/commandApi";
import type { Account } from "../../src/services/ledger";

const TENANT = "jyun@example.com#db-1";
const TODAY = "2026-12-02";

async function setup(remote?: (text: string) => Promise<Interpretation | null>, navigate: HostDeps["navigate"] = () => undefined) {
  const { store } = await newStore();
  const card = await store.ledger.createAccount({ name: "Chase Sapphire", type: "credit_card", currency: "USD", institution: "Chase" });
  const checking = await store.ledger.createAccount({ name: "BofA Checking", type: "checking", currency: "USD", institution: "Bank of America" });
  const mortgage = await store.ledger.createAccount({ name: "Home mortgage", type: "mortgage", currency: "USD" });
  let finance = { transactions: [] as Transaction[], customCategories: [] as string[], currency: "USD" as string | null, accounts: [] as Account[] };
  const refresh = async () => {
    finance = { transactions: await store.transactions(), customCategories: await store.customCategories(), currency: "USD", accounts: await store.ledger.accounts({ includeArchived: true }) };
  };
  await refresh();
  const deps: HostDeps = {
    store, data: () => finance, refresh, navigate, setLanguage: () => undefined, setTheme: () => undefined, categoryLabel: (n) => n, today: () => TODAY,
  };
  const registry = billieRegistry();
  const entities = createEntities(deps);
  const engine = new NaturalLanguageEngine(registry, entities);
  const executor = new ActionExecutor({ registry, entities, authorizer: createAuthorizer(), handlers: createHandlers(deps) });
  const session = new DialogueSession(engine);
  const parseContext = () => ({ product: PRODUCT, tenant: TENANT, today: TODAY, now: new Date(`${TODAY}T12:00:00Z`), defaultCurrency: "USD" });
  const exec = (): ExecutionContext => ({ product: PRODUCT, tenant: TENANT, principal: "jyun@example.com", now: new Date(`${TODAY}T12:00:00Z`) });
  const base = createLocalController({ session, executor, entities, parseContext, executionContext: exec });
  const controller = createDesktopController({ base, session, entities, parseContext, today: () => TODAY, accounts: () => finance.accounts, remote });
  const run = (plan: ActionPlan) => executor.execute({ protocol: PROTOCOL_VERSION, plan, confirmation: { confirmed: true } }, exec());
  const preview = async (plan: ActionPlan) => {
    const result = await executor.preview(plan, exec());
    expect(result.ok, JSON.stringify(result.rejection)).toBe(true);
    return result.plan;
  };
  return { store, controller, executor, run, preview, exec, card, checking, mortgage, data: () => finance };
}

describe("quick entry read on this device", () => {
  it("reads the common short forms without floating point", () => {
    expect(readQuickEntry("午饭25刀", TODAY)).toEqual({ status: "entry", kind: "expense", item: { amountCents: 2500, currency: "USD", description: "午饭", date: null }, accountHint: null });
    expect(readQuickEntry("星巴克6.5", TODAY)).toMatchObject({ status: "entry", item: { amountCents: 650, currency: null, description: "星巴克" } });
    expect(readQuickEntry("昨天Uber 20美元", TODAY)).toMatchObject({ status: "entry", item: { amountCents: 2000, currency: "USD", date: "2026-12-01" } });
    expect(readQuickEntry("Lunch $25", TODAY)).toMatchObject({ status: "entry", item: { amountCents: 2500, currency: "USD", description: "Lunch" } });
    expect(readQuickEntry("今天收到工资5000美元", TODAY)).toMatchObject({ status: "entry", kind: "income", item: { amountCents: 500000, date: TODAY } });
    expect(readQuickEntry("今天星巴克花了6.5美元，用Chase信用卡", TODAY)).toMatchObject({ status: "entry", accountHint: "Chase", item: { amountCents: 650 } });
    expect(readQuickEntry("人民币200元 午饭", TODAY)).toMatchObject({ item: { amountCents: 20000, currency: "CNY" } });
    const batch = readQuickEntry("早餐8刀，午饭15刀，打车22刀", TODAY);
    expect(batch).toMatchObject({ status: "entries", items: [{ amountCents: 800 }, { amountCents: 1500 }, { amountCents: 2200 }] });
    expect(readQuickEntry(entriesText((batch as Extract<typeof batch, { status: "entries" }>).items), TODAY)).toMatchObject({ status: "entries", items: [{ amountCents: 800, currency: "USD" }, {}, {}] });
  });

  it("never turns negations, hypotheticals, questions, periods or other commands into entries", () => {
    expect(readQuickEntry("不要记录这笔25美元的午饭。", TODAY)).toEqual({ status: "no_action", reason: "negated" });
    expect(readQuickEntry("如果我花了100美元买鞋", TODAY)).toEqual({ status: "no_action", reason: "hypothetical" });
    for (const text of ["星巴克6美元贵吗？", "上个月餐饮花了多少钱？", "过去30天花了多少", "从BOFA转500美元到Chase", "下个月餐饮预算设为500美元",
      "添加一套价值50万美元的房产", "未来90天会不会出现现金短缺？", "尾号1234的卡", "\"午饭25刀\"这个怎么记", "把昨天的Uber归类为交通"]) {
      expect(readQuickEntry(text, TODAY).status, text).toBe("none");
    }
  });
});

describe("desktop command routes on a real local database", () => {
  it("records a quick expense after the account question, previews it, saves once and undoes", async () => {
    const env = await setup();
    const asked = await env.controller.submit("午饭25刀");
    expect(asked.intent?.actionId).toBe("transactions.add");
    expect(asked.status).toBe("needs_clarification");
    expect(asked.clarification?.param).toBe("account");
    // Spending accounts are offered; the mortgage is not.
    expect(asked.clarification?.options.map((o) => o.label)).toEqual(["Chase Sapphire", "BofA Checking"]);
    const ready = await env.controller.submit("BofA Checking");
    expect(ready.status, JSON.stringify(ready.clarification)).toBe("ready");
    const plan = await env.preview(ready);
    expect(plan.confirmation).toBe("confirm");
    expect(env.data().transactions).toHaveLength(0);
    const [first, second] = await Promise.all([env.run(plan), env.run(plan)]);
    expect([first.status, second.status]).toEqual(["succeeded", "succeeded"]);
    expect([first.replayed, second.replayed].filter(Boolean)).toHaveLength(1);
    expect(env.data().transactions).toHaveLength(1);
    const saved = env.data().transactions[0];
    expect([saved.amountCents, saved.description, saved.bookedOn, saved.accountId]).toEqual([-2500, "午饭", TODAY, env.checking.id]);
    const undone = await env.executor.undo(first.undo!.token, env.exec());
    expect(undone.status).toBe("succeeded");
    expect(env.data().transactions).toHaveLength(0);
  });

  it("uses the account named in the command and refuses an account that can't pay for it", async () => {
    const env = await setup();
    const plan = await env.controller.submit("今天星巴克花了6.5美元，用Chase信用卡");
    expect(plan.status).toBe("ready");
    expect(plan.arguments.account.value).toBe(String(env.card.id));
    // A mortgage is never offered for a purchase, and a plan pointing at one is refused by the trusted side.
    const mortgage = await env.executor.preview({ ...plan, arguments: { ...plan.arguments, account: { value: String(env.mortgage.id), source: "edit" } } }, env.exec());
    expect(mortgage.ok).toBe(false);
  });

  it("undo keeps an entry the person edited since", async () => {
    const env = await setup();
    const plan = await env.preview(await env.controller.submit("Coffee 7.50 with Chase"));
    const result = await env.run(plan);
    // The person edits the entry afterwards (directly in the database, as any later edit would).
    await (env.store as unknown as { db: { execute: (sql: string, params: unknown[]) => Promise<unknown> } }).db.execute("UPDATE transactions SET description = $1 WHERE id = $2", ["Coffee with Sam", env.data().transactions[0].id]);
    const undone = await env.executor.undo(result.undo!.token, env.exec());
    expect(undone.status).toBe("failed");
    const kept = await env.store.transactions();
    expect(kept).toHaveLength(1);
  });

  it("records several entries in one command, all or nothing", async () => {
    const env = await setup();
    const plan = await env.preview(await env.controller.submit("早餐8刀，午饭15刀，打车22刀，用BofA"));
    expect(plan.confirmation).toBe("confirm");
    expect(plan.operations).toHaveLength(3);
    const result = await env.run(plan);
    expect(result.status).toBe("succeeded");
    expect(env.data().transactions.map((t) => t.amountCents).sort()).toEqual([-2200, -1500, -800].sort());
    await env.executor.undo(result.undo!.token, env.exec());
    expect(env.data().transactions).toHaveLength(0);
  });

  it("a negated command plans nothing and never calls the server", async () => {
    let calls = 0;
    const env = await setup(async () => { calls++; return null; });
    const plan = await env.controller.submit("不要记录这笔25美元的午饭");
    expect([plan.status, plan.issues[0]?.code]).toEqual(["unsupported", "negated"]);
    expect(calls).toBe(0);
  });

  it("offline (no server): local commands still work, the rest say the AI fallback is unavailable", async () => {
    const env = await setup(async () => null);
    expect((await env.controller.submit("how much did I spend last month")).status).toBe("ready");
    const plan = await env.controller.submit("我现在有多少净资产？");
    expect([plan.status, plan.issues[0]?.code]).toEqual(["unsupported", "ai_fallback_unavailable"]);
  });

  it("maps a server plan (MOCKED) onto local actions and resolves names against this device's records", async () => {
    const server: Interpretation = {
      route: "system2", code: null,
      plan: { schema_version: "1.0", kind: "plan", steps: [{ intent: "transaction.create", parameters: { transaction_type: "expense", amount: "12.40", currency: "USD", merchant: "Blue Bottle", date: "yesterday", account: "Chase" } }] },
    };
    const env = await setup(async () => server);
    const plan = await env.controller.submit("blue bottle twelve forty yesterday on the sapphire one");
    expect(plan.intent?.actionId).toBe("transactions.add");
    expect(plan.status).toBe("ready");
    expect(plan.notes.some((n) => n.code === "interpreted_by_ai")).toBe(true);
    const previewed = await env.preview(plan);
    const result = await env.run(previewed);
    expect(result.status).toBe("succeeded");
    expect(env.data().transactions[0]).toMatchObject({ amountCents: -1240, description: "Blue Bottle", bookedOn: "2026-12-01", accountId: env.card.id });
  });

  it("an unresolved server entity becomes a question; unsupported and multi-step plans are reported, never guessed", async () => {
    const plans: Interpretation[] = [
      { route: "system2", code: null, plan: { schema_version: "1.0", kind: "plan", steps: [{ intent: "transaction.create", parameters: { amount: "9", account: "Some Other Bank" } }] } },
      { route: "system2", code: null, plan: { schema_version: "1.0", kind: "plan", steps: [{ intent: "net_worth.query", parameters: {} }] } },
      { route: "system2", code: null, plan: { schema_version: "1.0", kind: "plan", steps: [{ intent: "transaction.recategorize", parameters: { query: "uber", category: "Transport" } }, { intent: "spending.query", parameters: {} }] } },
      { route: null, code: "ai_not_allowed", plan: null },
    ];
    const env = await setup(async () => plans.shift()!);
    const asked = await env.controller.submit("nine bucks somewhere");
    expect([asked.status, asked.clarification?.param]).toEqual(["needs_clarification", "account"]);
    env.controller.reset();
    const worth = await env.controller.submit("净资产现在怎么样");
    expect(worth.issues[0]?.code, JSON.stringify([worth.status, worth.intent, worth.issues])).toBe("not_on_this_device");
    expect((await env.controller.submit("先弄好那件事再说结果")).issues[0]?.code).toBe("multi_step_not_here");
    expect((await env.controller.submit("something the AI may not do")).issues[0]?.code).toBe("ai_fallback_unavailable");
  });

  it("a server navigation.open with a Reports tab/request is forwarded to this device's navigate", async () => {
    const server: Interpretation = {
      route: "system2", code: null,
      plan: { schema_version: "1.0", kind: "plan", steps: [{ intent: "navigation.open", parameters: { page: "reports", tab: "builder", request: "dining by month" } }] },
    };
    const navigate = vi.fn();
    const env = await setup(async () => server, navigate);
    // Nonsense text: no local command (including app.navigate's own "open"/"打开" expressions) can resolve it,
    // so this device falls through to the server's (mocked) interpretation, the actual thing under test here.
    const plan = await env.controller.submit("xyzzyflarp quux corge grault");
    expect(env.controller.lastRoute()).toBe("system2");
    expect(plan.intent?.actionId).toBe("app.navigate");
    expect(plan.status).toBe("ready");
    const previewed = await env.preview(plan);
    const result = await env.run(previewed);
    expect(result.status).toBe("succeeded");
    expect(navigate).toHaveBeenCalledWith("reports", undefined, "builder", "dining by month");
  });

  it("an explicit report request opens the Report Builder locally, before the spending/search rules and without the server", async () => {
    const navigate = vi.fn();
    const remote = vi.fn(async () => null);
    const env = await setup(remote, navigate);
    for (const text of ["show me a spending report", "给我做一份上个月的支出报告", "crear un informe de gastos del mes pasado"]) {
      navigate.mockClear();
      const plan = await env.controller.submit(text);
      expect(env.controller.lastRoute()).toBe("local");
      expect(plan.intent?.actionId).toBe("app.navigate");
      expect(plan.status).toBe("ready");
      const result = await env.run(await env.preview(plan));
      expect(result.status).toBe("succeeded");
      expect(navigate).toHaveBeenCalledWith("reports", undefined, "builder", text);
    }
    expect(remote).not.toHaveBeenCalled();
    // Ordinary queries and plain navigation keep their own rules.
    expect((await env.controller.submit("how much did I spend last month")).intent?.actionId).toBe("finance.spending");
    const open = await env.controller.submit("open reports");
    expect(open.intent?.actionId).toBe("app.navigate");
    expect(open.arguments.reportsRequest).toBeUndefined();
  });

  it("a server navigation.open with no tab/request still navigates (unaffected by the new params)", async () => {
    const server: Interpretation = {
      route: "system2", code: null,
      plan: { schema_version: "1.0", kind: "plan", steps: [{ intent: "navigation.open", parameters: { page: "transactions" } }] },
    };
    const navigate = vi.fn();
    const env = await setup(async () => server, navigate);
    const plan = await env.controller.submit("xyzzyflarp quux corge grault");
    expect(env.controller.lastRoute()).toBe("system2");
    const result = await env.run(await env.preview(plan));
    expect(result.status).toBe("succeeded");
    expect(navigate).toHaveBeenCalledWith("transactions", undefined, undefined, undefined);
  });

  it("ordinary local navigation never leaks trailing free text into the Reports deep-link params", async () => {
    const navigate = vi.fn();
    const env = await setup(async () => null, navigate);
    // Resolved entirely locally (app.navigate's own "open"/"打开" expression + page alias "报表"): must never
    // populate reportsTab/reportsRequest from whatever text happens to follow, only a real server deep link may.
    const plan = await env.controller.submit("打开报表，看看每月的餐饮支出");
    expect(env.controller.lastRoute()).toBe("local");
    expect(plan.status).toBe("ready");
    const result = await env.run(await env.preview(plan));
    expect(result.status).toBe("succeeded");
    expect(navigate).toHaveBeenCalledWith("reports", undefined, undefined, undefined);
  });

  it("server dates and periods are resolved from this device's today", () => {
    expect(serverDate("day_before_yesterday", TODAY)).toBe("2026-11-30");
    expect(serverPeriod("last_month", TODAY)).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(serverPeriod("2026-01-01..2026-01-31", TODAY)).toEqual({ start: "2026-01-01", end: "2026-01-31" });
    expect(decimalCents("6.5")).toBe(650);
    expect(decimalCents("0")).toBeNull();
    expect(decimalCents("1e5")).toBeNull();
  });
});
