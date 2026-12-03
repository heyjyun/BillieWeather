// @vitest-environment jsdom
// Billie Command NL intelligence in Accounts & Assets (src/accounts/AccountAssistant.tsx): the Intent Router
// sends an account description to an editable account.create_batch preview (never a liabilities query),
// explicit questions stay questions, edits and selections change the plan without a model call, and the
// final edited plan is what is saved. Mocked backend: no AI provider, no network.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AccountAssistant } from "../src/accounts/AccountAssistant";
import { pageCopy } from "../src/accounts/pageMessages";
import type { AccountBackend, NewAccount } from "../src/accounts/backend";
import { WEB_PRODUCT } from "@billie/commands";

afterEach(cleanup);

const REGRESSION = "招商银行有一个储蓄卡现在余额是338950.46，一个人民币信用卡和一个美元信用卡，有些美元它自动结算成人民币，信用卡里面是共享一个账户，我只能看到每月账单和可用额度，实际欠款不知道咋说，因为每个月有分期付款，总额度是170,000，可用额度是99251.3。";
const typeNames = { checking: "支票账户", savings: "储蓄账户", credit_card: "信用卡", cash: "现金", loan: "贷款", investment: "投资", other: "其他" };
const groups = { liquid: ["checking", "savings", "cash"], financial: ["investment"], liabilities: ["credit_card", "loan"], other: ["other"] };
const groupNames = { liquid: "流动资产", financial: "金融资产", liabilities: "负债", other: "其他" };

function setup(text: string, locale = "zh-CN", aiAnswer: unknown = undefined) {
  const backend = {
    preview: vi.fn(), refresh: vi.fn(async () => {}),
    execute: vi.fn(async () => ({ status: "succeeded", summary: { code: "accounts_found", message: "0 account(s).", vars: { count: 0 } }, data: { kind: "accounts", accounts: [], totals: [] } })),
    createAccounts: vi.fn(async (rows: NewAccount[]) => ({ ids: rows.map((_, i) => String(100 + i)) })),
    ai: { available: true, consented: true, interpret: vi.fn(async () => aiAnswer) },
  };
  let n = 0;
  render(<AccountAssistant copy={pageCopy(locale)} env={{ rows: [], typeNames, typeOrder: Object.keys(typeNames), currency: "USD", locale, product: WEB_PRODUCT, tenant: "t", today: "2026-12-02" }}
    backend={backend as unknown as AccountBackend} groups={groups} groupNames={groupNames} currencies={["CNY", "USD", "EUR"]} learningKey={`k${(n += 1)}`} empty={false}
    methods={{ statement: vi.fn(), manual: vi.fn() }} money={(minor, currency) => `${currency} ${(minor / 100).toFixed(2)}`} initialText={text} />);
  fireEvent.submit(document.querySelector("form.ba-input-row")!);
  return backend;
}

const z = pageCopy("zh-CN");

describe("regression: account description in the account-creation interface", () => {
  it("proposes a savings account and ONE shared credit line with two linked cards, never a liabilities query", async () => {
    const backend = setup(REGRESSION);
    await screen.findByText(z.intelligence.linkedCards);
    expect(backend.execute).not.toHaveBeenCalled();
    expect(screen.queryByText(/No liability accounts|没有负债/)).toBeNull();
    expect(backend.ai.interpret).not.toHaveBeenCalled();
    expect((screen.getByLabelText(z.intelligence.creditLimit) as HTMLInputElement).value).toBe("170000");
    expect((screen.getByLabelText(z.intelligence.availableCredit) as HTMLInputElement).value).toBe("99251.30");
    expect(screen.getByLabelText(z.intelligence.utilized).textContent).toBe("CNY 70748.70");
    expect(screen.getByText(z.intelligence.owedUnknown)).toBeTruthy();
    expect(screen.getByText(z.intelligence.installments)).toBeTruthy();
    expect(screen.getByText("部分结算为 CNY")).toBeTruthy();
    // Two accounts (savings + one credit line); the cards are not accounts.
    expect(screen.getByRole("button", { name: "创建 2 个账户" })).toBeTruthy();
  });

  it("deselecting the credit line deselects its cards; selecting a card brings its line back", async () => {
    setup(REGRESSION);
    await screen.findByText(z.intelligence.linkedCards);
    const boxes = () => screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes().map((b) => b.checked)).toEqual([true, true, true, true]);
    fireEvent.click(boxes()[1]);
    expect(boxes().map((b) => b.checked)).toEqual([true, false, false, false]);
    expect(screen.getByRole("button", { name: "创建 1 个账户" })).toBeTruthy();
    fireEvent.click(boxes()[3]);
    expect(boxes().map((b) => b.checked)).toEqual([true, true, false, true]);
  });

  it("confirms the EDITED plan: the saved rows carry the edits, the cards and an unknown amount owed", async () => {
    const backend = setup(REGRESSION);
    await screen.findByText(z.intelligence.linkedCards);
    fireEvent.change(screen.getByLabelText(z.intelligence.availableCredit), { target: { value: "100000" } });
    expect(screen.getByLabelText(z.intelligence.utilized).textContent).toBe("CNY 70000.00");
    fireEvent.click(screen.getByRole("button", { name: "创建 2 个账户" }));
    await waitFor(() => expect(backend.createAccounts).toHaveBeenCalledTimes(1));
    const [rows, source, key] = backend.createAccounts.mock.calls[0] as unknown as [NewAccount[], string, string];
    expect(source).toBe("text");
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ type: "savings", currency: "CNY", amount: "338950.46", date: "2026-12-02", institution: "招商银行" });
    expect(rows[1]).toMatchObject({ type: "credit_card", currency: "CNY", amount: "", date: "", creditLimit: "170000.00", availableCredit: "100000", sharedCredit: true, installments: true });
    expect(rows[1].cards?.map((c) => c.currency)).toEqual(["CNY", "USD"]);
    expect(rows[1].cards?.[1]).toMatchObject({ settles_into: "CNY", settlement_mode: "partial" });
    expect(rows[1].note).toContain("实际欠款：未知");
    await screen.findByText(z.assistant.state.completed);
    expect(backend.refresh).toHaveBeenCalled();
  });

  it("refuses available credit above the limit before anything is saved", async () => {
    const backend = setup(REGRESSION);
    await screen.findByText(z.intelligence.linkedCards);
    fireEvent.change(screen.getByLabelText(z.intelligence.availableCredit), { target: { value: "200000" } });
    expect((screen.getByRole("button", { name: "创建 2 个账户" }) as HTMLButtonElement).disabled).toBe(true);
    expect(backend.createAccounts).not.toHaveBeenCalled();
  });

  it("cancel changes nothing", async () => {
    const backend = setup(REGRESSION);
    await screen.findByText(z.intelligence.linkedCards);
    fireEvent.click(within(document.querySelector(".ba-review")!).getByRole("button", { name: z.assistant.cancel }));
    expect(backend.createAccounts).not.toHaveBeenCalled();
    expect(backend.execute).not.toHaveBeenCalled();
  });
});

describe("explicit intent beats context", () => {
  it("an explicit question inside the creation interface is answered, not turned into accounts", async () => {
    const backend = setup("我有哪些信用卡？");
    await waitFor(() => expect(backend.execute).toHaveBeenCalled());
    const plan = (backend.execute.mock.calls[0] as unknown as [{ intent: { actionId: string } }])[0];
    expect(["accounts.find", "accounts.liabilities"]).toContain(plan.intent.actionId);
    expect(backend.createAccounts).not.toHaveBeenCalled();
  });

  it("a bare account word asks a focused question instead of guessing", async () => {
    setup("信用卡");
    fireEvent.click(await screen.findByRole("button", { name: z.intelligence.intentCreate }));
    expect(await screen.findByRole("button", { name: "创建 1 个账户" })).toBeTruthy();
  });

  it("English description with two accounts", async () => {
    const backend = setup("I have a Chase checking account with a balance of 5,200.50 and a savings account at Chase with 12000.", "en");
    fireEvent.click(await screen.findByRole("button", { name: "Create 2 account(s)" }));
    await waitFor(() => expect(backend.createAccounts).toHaveBeenCalled());
    const rows = (backend.createAccounts.mock.calls[0] as unknown as [NewAccount[]])[0];
    expect(rows.map((r) => [r.type, r.currency, r.amount])).toEqual([["checking", "USD", "5200.50"], ["savings", "USD", "12000.00"]]);
  });
});

describe("desktop ledger (real SQLite): a shared credit line is one account with structured cards", () => {
  it("saves cards as payment instruments with their currency subledgers, never as accounts", async () => {
    const { newStore } = await import("./helpers");
    const { db, store } = await newStore();
    const [line] = await store.ledger.createAccounts([{ name: "招商银行信用卡", type: "credit_card", currency: "CNY", creditLimitCents: 17_000_000,
      openingBalanceCents: null, cards: [{ currency: "CNY", label: "CNY 信用卡" }, { currency: "USD", label: "USD 信用卡" }] }]);
    expect(db.exec("SELECT count(*) FROM accounts")[0].values[0][0]).toBe(1);
    expect(db.exec("SELECT label FROM payment_instruments WHERE account_id = ? ORDER BY id", [line.id])[0].values).toEqual([["CNY 信用卡"], ["USD 信用卡"]]);
    expect(db.exec("SELECT currency_code, origin FROM account_currency_ledgers WHERE account_id = ? ORDER BY currency_code", [line.id])[0].values).toEqual([["CNY", "primary"], ["USD", "user"]]);
    await expect(store.ledger.createAccounts([{ name: "Savings", type: "savings", currency: "CNY", cards: [{ currency: "CNY", label: "x" }] }])).rejects.toThrow();
    expect(db.exec("SELECT count(*) FROM accounts")[0].values[0][0]).toBe(1);
  });
});

describe("Ask Billie proposals are Billie Command previews, confirmed through the command bar's own pipeline", () => {
  it("renders the server's cards and confirms with the one-time token; nothing is saved through the local plan path", async () => {
    const proposal = { kind: "billie_command", action: "account.rename", execution_id: "e1", token: "t".repeat(43),
      preview: { risk: "medium", confirmation: "confirm", undo: "available", cards: [{ type: "change", entity: "account", label: "Everyday", intent: "account.rename", changes: [{ field: "name", before: "Everyday", after: "Daily" }] }] } };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ events: [{ event: "command.completed", payload: { cards: [], undo: { token: "u".repeat(43) } } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const backend = setup("请帮我想想该怎么安排", "zh-CN", { answer: "我建议改名。", proposals: [proposal] });
      await waitFor(() => expect(backend.ai.interpret).toHaveBeenCalled());
      const review = await waitFor(() => document.querySelector("[data-command-review]") as HTMLElement);
      expect(within(review).getByText("我建议改名。", { exact: false })).toBeTruthy();
      expect(review.textContent).toContain("Daily");
      fireEvent.click(within(review).getByRole("button", { name: z.assistant.confirm }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/app/command/v1/executions/e1/confirm");
      expect(JSON.parse(String(init.body))).toEqual({ token: proposal.token, acknowledged: false });
      await waitFor(() => expect(backend.refresh).toHaveBeenCalled());
      expect(backend.execute).not.toHaveBeenCalled();
      expect(backend.createAccounts).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a high-risk, explicit-confirmation proposal requires the acknowledgement checkbox before Confirm can be clicked — never auto-acknowledged", async () => {
    const proposal = { kind: "billie_command", action: "account.archive", execution_id: "e2", token: "t".repeat(43),
      preview: { risk: "high", confirmation: "explicit", undo: "available", cards: [{ type: "change", entity: "account", label: "Everyday", intent: "account.archive", changes: [{ field: "archived", before: false, after: true }] }] } };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ events: [{ event: "command.completed", payload: { cards: [], undo: { token: "u".repeat(43) } } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const backend = setup("请帮我想想该怎么安排", "zh-CN", { answer: "建议归档。", proposals: [proposal] });
      await waitFor(() => expect(backend.ai.interpret).toHaveBeenCalled());
      const review = await waitFor(() => {
        const el = document.querySelector("[data-command-review]");
        if (!el) throw new Error("not rendered yet");
        return el as HTMLElement;
      });
      const confirmButton = within(review).getByRole("button", { name: z.assistant.confirm }) as HTMLButtonElement;
      expect(confirmButton.disabled).toBe(true);
      const checkbox = within(review).getByRole("checkbox") as HTMLInputElement;
      fireEvent.click(checkbox);
      expect(confirmButton.disabled).toBe(false);
      fireEvent.click(confirmButton);
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(JSON.parse(String(init.body))).toEqual({ token: proposal.token, acknowledged: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("conversation in the Accounts assistant (desktop and web): follow-ups edit the open preview", () => {
  const say = (text: string) => {
    fireEvent.change(document.querySelector("form.ba-input-row textarea, form.ba-input-row input")!, { target: { value: text } });
    fireEvent.submit(document.querySelector("form.ba-input-row")!);
  };

  it("'可用额度改成10万' changes available credit; utilized credit is recomputed, the amount owed stays unknown", async () => {
    const backend = setup(REGRESSION);
    await screen.findByText(z.intelligence.linkedCards);
    say("可用额度改成10万");
    await waitFor(() => expect((screen.getByLabelText(z.intelligence.availableCredit) as HTMLInputElement).value).toBe("100000"));
    expect(screen.getByLabelText(z.intelligence.utilized).textContent).toBe("CNY 70000.00");
    expect(screen.getByText(z.intelligence.owedUnknown)).toBeTruthy();
    expect(backend.ai.interpret).not.toHaveBeenCalled();
    expect(backend.createAccounts).not.toHaveBeenCalled();
  });

  it("'不要美元卡' deselects only the USD card; '再加一张工商银行储蓄卡' adds an account and keeps earlier edits", async () => {
    const backend = setup(REGRESSION);
    await screen.findByText(z.intelligence.linkedCards);
    say("不要美元卡");
    const boxes = () => screen.getAllByRole("checkbox") as HTMLInputElement[];
    await waitFor(() => expect(boxes().map((b) => b.checked)).toEqual([true, true, true, false]));
    say("再加一张工商银行储蓄卡");
    await waitFor(() => expect(screen.getByRole("button", { name: "创建 3 个账户" })).toBeTruthy());
    expect(boxes().filter((b) => b.checked)).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "创建 3 个账户" }));
    await waitFor(() => expect(backend.createAccounts).toHaveBeenCalledTimes(1));
    const rows = backend.createAccounts.mock.calls[0][0] as NewAccount[];
    expect(rows.map((r) => r.type)).toEqual(["savings", "credit_card", "savings"]);
    expect(rows[1].cards?.map((c) => c.currency)).toEqual(["CNY"]);
    expect(rows[2]).toMatchObject({ institution: "工商银行" });
  });

  it("an edit the plan rejects is reported, not applied", async () => {
    setup(REGRESSION);
    await screen.findByText(z.intelligence.linkedCards);
    say("可用额度改成20万");
    expect((await screen.findAllByText(z.intelligence.invalidPlan, { exact: false })).length).toBeGreaterThan(0);
    expect((screen.getByLabelText(z.intelligence.availableCredit) as HTMLInputElement).value).toBe("99251.30");
  });
});
