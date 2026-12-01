// @vitest-environment jsdom
// The website's Billie Command panel against a MOCKED server (fetch returns recorded SSE text and JSON
// shaped like BillieCommand::Gateway's events; the real server is tested in test/services/billie_command
// and test/integration/billie_command_test.rb). Covers input handling (IME), the request contract,
// event-driven progress, clarification, confirmation, undo, failures and navigation safety.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { commandEn, commandZhCN } from "@billie/commands";
import { CommandPanel } from "../src/web/CommandPanel";
import { parseSse } from "../src/web/commandClient";
import { PANEL_STRINGS, panelEn, panelZhCN } from "../src/web/panelMessages";

const ENDPOINTS = { interpret: "/app/command/v1/interpret", undo: "/app/command/v1/undo", executionTemplate: "/app/command/v1/executions/__ID__" };
const EX = "11111111-2222-4333-8444-555555555555";

type Call = { url: string; method: string; body: Record<string, unknown> | null; headers: Record<string, string> };
type Ev = Record<string, unknown>;

const sse = (events: Ev[]) => events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e)}\nid: ${e.sequence}\n\n`).join("");
const streamResponse = (text: string) => new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream" } });
const jsonResponse = (events: Ev[]) => new Response(JSON.stringify({ events }), { status: 200, headers: { "Content-Type": "application/json" } });
const seq = (events: Ev[]) => events.map((e, i) => ({ sequence: i + 1, ...e }));

function server(handle: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null, headers: (init?.headers ?? {}) as Record<string, string> };
    calls.push(call);
    return handle(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function mount(options: { handle: (call: Call) => Response | Promise<Response>; locale?: string; localPlan?: (text: string) => Promise<unknown> }) {
  const srv = server(options.handle);
  const navigate = vi.fn();
  const reload = vi.fn();
  const locale = options.locale ?? "en";
  render(
    <CommandPanel locale={locale} strings={locale === "zh-CN" ? commandZhCN : commandEn} panel={PANEL_STRINGS[locale]} endpoints={ENDPOINTS} csrfToken={() => "csrf-token"}
      fetch={srv.fetchImpl} localPlan={options.localPlan} navigate={navigate} reload={reload} pathname="/app/transactions" />,
  );
  const input = screen.getByLabelText(PANEL_STRINGS[locale].inputLabel) as HTMLInputElement;
  return { ...srv, navigate, reload, input };
}

async function type(input: HTMLInputElement, text: string) {
  fireEvent.change(input, { target: { value: text } });
  await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
}

afterEach(cleanup);

describe("Billie Command panel", () => {
  it("never submits while an input method is composing", async () => {
    const ui = mount({ handle: () => streamResponse("") });
    fireEvent.change(ui.input, { target: { value: "午饭25刀" } });
    fireEvent.keyDown(ui.input, { key: "Enter", keyCode: 229 });
    fireEvent.compositionStart(ui.input);
    fireEvent.keyDown(ui.input, { key: "Enter" });
    fireEvent.compositionEnd(ui.input);
    await act(async () => {});
    expect(ui.calls).toHaveLength(0);
  });

  it("sends the request contract, with the local plan only when it is ready", async () => {
    const completed = sse(seq([{ event: "command.received" }, { event: "command.completed", payload: { cards: [], committed: false } }]));
    const ui = mount({ handle: () => streamResponse(completed), localPlan: async (text) => ({ protocol: "nlae/1", status: text === "open categories" ? "ready" : "needs_clarification" }) });
    await type(ui.input, "open categories");
    await waitFor(() => expect(ui.calls).toHaveLength(1));
    const first = ui.calls[0];
    expect(first.url).toBe(ENDPOINTS.interpret);
    expect(first.method).toBe("POST");
    expect(first.headers.Accept).toBe("text/event-stream");
    expect(first.headers["X-CSRF-Token"]).toBe("csrf-token");
    expect(first.body).toMatchObject({ schema_version: "1.0", input: "open categories", locale: "en", client: "web", context: { current_page: "transactions" }, client_plan: { status: "ready" } });
    expect(String(first.body!.request_id)).toMatch(/^[0-9a-f-]{36}$/);
    await type(ui.input, "something vague");
    await waitFor(() => expect(ui.calls).toHaveLength(2));
    expect(ui.calls[1].body).not.toHaveProperty("client_plan");
    expect(ui.calls[1].body!.request_id).not.toBe(first.body!.request_id);
  });

  it("shows progress only from real events, in order, ignoring duplicates", async () => {
    const events = [
      { event: "command.received", sequence: 1 },
      { event: "intent.resolving", sequence: 2, params: { route: "system2" } },
      { event: "intent.resolving", sequence: 2, params: { route: "system1_client" } },
      { event: "intent.resolved", sequence: 3, params: { intents: ["spending.query"], route: "system2" } },
      { event: "parameters.resolved", sequence: 4 },
      { event: "command.executing", sequence: 5 },
      { event: "command.completed", sequence: 6, payload: { committed: false, cards: [{ type: "query", metric: "spending", currency: "USD", amount: "42.25", count: 2, period: { preset: "last_month", from: "2026-11-01", to: "2026-11-30" } }] } },
    ];
    const ui = mount({ handle: () => streamResponse(sse(events)) });
    await type(ui.input, "上个月餐饮花了多少钱？");
    await screen.findByText("$42.25");
    const stages = [...document.querySelectorAll("[data-stage]")].map((li) => [li.getAttribute("data-stage"), li.getAttribute("data-state")]);
    expect(stages).toEqual([["received", "done"], ["understanding", "done"], ["checking", "done"], ["executing", "done"], ["completed", "done"]]);
    expect(screen.getByText(/Understood: Spending · BillieWeather AI/)).toBeTruthy();
    expect(document.querySelector("[data-stage='executing']")?.textContent).toContain("Looking it up");
    expect(document.body.textContent).not.toContain("Saving");
    expect(screen.getByText(/2026-11-01 – 2026-11-30/)).toBeTruthy();
    expect(screen.queryByText(/on this device/)).toBeNull();
  });

  it("asks only for the missing field inside the panel and sends only that answer", async () => {
    const ask = sse(seq([{ event: "command.received" }, { event: "command.clarification_required", execution_id: EX, params: { intent: "transaction.create" },
      payload: { fields: [{ field: "account", code: "account_missing", type: "account", options: [{ value: "7", label: "Chase Sapphire" }, { value: "8", label: "BofA" }] }] } }]));
    const ui = mount({ handle: (call) => (call.url === ENDPOINTS.interpret ? streamResponse(ask) : jsonResponse(seq([{ event: "command.cancelled", execution_id: EX, payload: { committed: false } }]))) });
    await type(ui.input, "午饭25刀");
    const select = (await screen.findByLabelText(panelEn.clarify.codes.account_missing)) as HTMLSelectElement;
    await waitFor(() => expect(document.activeElement).toBe(select));
    const continueButton = screen.getByRole("button", { name: panelEn.clarify.continue }) as HTMLButtonElement;
    expect(continueButton.disabled).toBe(true);
    fireEvent.change(select, { target: { value: "7" } });
    await act(async () => { fireEvent.click(continueButton); });
    await waitFor(() => expect(ui.calls).toHaveLength(2));
    expect(ui.calls[1]).toMatchObject({ url: `/app/command/v1/executions/${EX}/clarify`, method: "POST", body: { answers: { account: "7" } } });
  });

  it("a deletion needs the acknowledgement before Confirm is enabled", async () => {
    const confirm = sse(seq([{ event: "command.confirmation_required", execution_id: EX,
      payload: { risk: "high", confirmation: "explicit", undo: "available", token: "t".repeat(43), cards: [{ type: "change", entity: "transaction", destructive: true, label: "2026-11-30 · Uber trip · 20.00 USD", changes: [{ field: "deleted", before: "Uber trip", after: null }] }] } }]));
    mount({ handle: () => streamResponse(confirm) });
    await type(screen.getByLabelText(panelEn.inputLabel) as HTMLInputElement, "删除昨天的Uber");
    const button = (await screen.findByRole("button", { name: panelEn.confirm.confirm })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(panelEn.card.destructive)).toBeTruthy();
    expect(screen.getByText(panelEn.confirm.high)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(panelEn.confirm.acknowledge));
    expect(button.disabled).toBe(false);
  });

  it("confirms once even on a double click, then offers Undo and a page refresh", async () => {
    let release: (r: Response) => void = () => {};
    const confirmation = sse(seq([{ event: "command.confirmation_required", execution_id: EX,
      payload: { risk: "low", confirmation: "confirm", undo: "available", token: "k".repeat(43), cards: [{ type: "transaction", transaction_type: "expense", merchant: "Starbucks", amount: "6.50", currency: "USD", account: "Chase Sapphire", date: "2026-12-01", category_label: "Coffee & tea" }] } }]));
    const ui = mount({ handle: (call) => {
      if (call.url === ENDPOINTS.interpret) return streamResponse(confirmation);
      if (call.url.endsWith("/confirm")) return new Promise<Response>((resolve) => { release = resolve; });
      return jsonResponse(seq([{ event: "command.undone", execution_id: EX, payload: { committed: true } }]));
    } });
    await type(ui.input, "今天星巴克花了6.5美元，用Chase信用卡");
    expect(await screen.findByText("Starbucks")).toBeTruthy();
    expect(screen.getByText("$6.50")).toBeTruthy();
    const button = screen.getByRole("button", { name: panelEn.confirm.confirm }) as HTMLButtonElement;
    await act(async () => { fireEvent.click(button); });
    expect((screen.getByRole("button", { name: panelEn.confirm.saving }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: panelEn.confirm.saving })); });
    expect(ui.calls.filter((c) => c.url.endsWith("/confirm"))).toHaveLength(1);
    expect(ui.calls[1].body).toEqual({ token: "k".repeat(43), acknowledged: false });
    await act(async () => {
      release(jsonResponse(seq([{ event: "command.executing", execution_id: EX }, { event: "command.committed", execution_id: EX },
        { event: "command.completed", execution_id: EX, payload: { committed: true, undo: { token: "u".repeat(43) }, cards: [{ type: "transaction", saved: true, merchant: "Starbucks", amount: "6.50", currency: "USD" }] } }])));
    });
    const undo = await screen.findByRole("button", { name: panelEn.done.undo });
    expect(screen.getByText(commandEn.messages.page_outdated)).toBeTruthy();
    await act(async () => { fireEvent.click(undo); });
    expect(ui.calls.at(-1)).toMatchObject({ url: ENDPOINTS.undo, body: { token: "u".repeat(43) } });
    expect(await screen.findByText(panelEn.done.undone)).toBeTruthy();
    expect(document.activeElement).toBe(ui.input);
  });

  it("always says whether anything was saved when a command fails", async () => {
    const failed = (committed: unknown) => sse(seq([{ event: "command.received" }, { event: "command.failed", params: { code: "ai_failed" }, payload: { committed } }]));
    let committed: unknown = false;
    const ui = mount({ handle: () => streamResponse(failed(committed)) });
    await type(ui.input, "午饭25刀");
    expect(await screen.findByText(panelEn.failed.codes.ai_failed)).toBeTruthy();
    expect(screen.getByText(panelEn.failed.committedNo)).toBeTruthy();
    expect(document.querySelector("[data-stage='understanding']")!.getAttribute("data-state")).toBe("failed");
    committed = true;
    await type(ui.input, "again");
    expect(await screen.findByText(panelEn.failed.committedYes)).toBeTruthy();
    expect(screen.queryByRole("button", { name: panelEn.failed.retry })).toBeNull();
  });

  it("a network failure while interpreting says nothing was saved, and retry uses a new request id", async () => {
    let fail = true;
    const ui = mount({ handle: () => {
      if (fail) return Promise.reject(new TypeError("offline"));
      return streamResponse(sse(seq([{ event: "command.completed", payload: { committed: false, cards: [] } }])));
    } });
    await type(ui.input, "net worth");
    expect(await screen.findByText(panelEn.failed.codes.network)).toBeTruthy();
    expect(screen.getByText(panelEn.failed.committedNo)).toBeTruthy();
    fail = false;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: panelEn.failed.retry })); });
    await waitFor(() => expect(ui.calls).toHaveLength(2));
    expect(ui.calls[1].body!.request_id).not.toBe(ui.calls[0].body!.request_id);
  });

  it("recovers the final state when the stream drops after an execution started", async () => {
    const ui = mount({ handle: (call) => (call.url === ENDPOINTS.interpret
      ? streamResponse(sse(seq([{ event: "command.received", execution_id: EX }, { event: "command.executing", execution_id: EX }])))
      : jsonResponse(seq([{ event: "command.completed", execution_id: EX, payload: { committed: true, cards: [], replayed: true } }]))) });
    await type(ui.input, "x");
    await waitFor(() => expect(ui.calls.map((c) => c.url)).toEqual([ENDPOINTS.interpret, `/app/command/v1/executions/${EX}`]));
    expect(await screen.findByText(panelEn.done.saved, { selector: ".bwc-ok" })).toBeTruthy();
  });

  it("reads the JSON form of the events when the response is not a stream", async () => {
    const ui = mount({ handle: () => jsonResponse(seq([{ event: "command.completed", payload: { committed: false, cards: [{ type: "query", metric: "net_worth", currency: "USD", amount: "1234567.89" }] } }])) });
    await type(ui.input, "我现在有多少净资产？");
    expect(await screen.findByText("$1,234,567.89")).toBeTruthy();
  });

  it("navigates only to same-site paths", async () => {
    const nav = (url: string) => sse(seq([{ event: "command.completed", payload: { committed: false, cards: [{ type: "navigation", page: "categories", url }] } }]));
    let url = "/app/categories";
    const ui = mount({ handle: () => streamResponse(nav(url)) });
    await type(ui.input, "打开类别");
    await waitFor(() => expect(ui.navigate).toHaveBeenCalledWith("/app/categories"));
    for (const bad of ["//evil.example/x", "https://evil.example/", "javascript:alert(1)"]) {
      url = bad;
      await type(ui.input, "open");
      await waitFor(() => expect(ui.calls.length).toBeGreaterThan(1));
    }
    expect(ui.navigate).toHaveBeenCalledTimes(1);
  });

  it("transfers are labelled as internal records", async () => {
    mount({ handle: () => streamResponse(sse(seq([{ event: "command.confirmation_required", execution_id: EX,
      payload: { risk: "medium", confirmation: "confirm", undo: "available", token: "z".repeat(43), cards: [{ type: "transfer", internal: true, from: "BofA Checking", to: "Chase Sapphire", amount: "500.00", currency: "USD", date: "2026-12-01" }] } }]))) });
    await type(screen.getByLabelText(panelEn.inputLabel) as HTMLInputElement, "从BOFA转500美元到Chase");
    expect(await screen.findByText(panelEn.card.internal)).toBeTruthy();
    expect(screen.getByText("BofA Checking → Chase Sapphire")).toBeTruthy();
  });

  it("uses the interface language for the placeholder", () => {
    mount({ locale: "zh-CN", handle: () => streamResponse("") });
    expect(screen.getByLabelText(panelZhCN.inputLabel).getAttribute("placeholder")).toBe("输入问题或操作命令…");
    cleanup();
    mount({ handle: () => streamResponse("") });
    expect(screen.getByLabelText(panelEn.inputLabel).getAttribute("placeholder")).toBe("Ask a question or enter a command…");
  });

  it("Ctrl+K focuses the bar and Escape closes the panel", async () => {
    const ui = mount({ handle: () => streamResponse(sse(seq([{ event: "command.completed", payload: { committed: false, cards: [] } }]))) });
    (document.body as HTMLElement).focus();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(ui.input);
    await type(ui.input, "net worth");
    await screen.findByRole("region");
    fireEvent.keyDown(ui.input, { key: "Escape" });
    expect(screen.queryByRole("region")).toBeNull();
  });
});

describe("panel strings", () => {
  const keys = (value: unknown, prefix = ""): string[] =>
    value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k)) : [prefix];
  for (const [locale, strings] of Object.entries(PANEL_STRINGS)) {
    it(`${locale} has every panel string, none empty, with English's placeholders`, () => {
      expect(keys(strings).sort()).toEqual(keys(panelEn).sort());
      const flat = (value: unknown, prefix = ""): Array<[string, string]> =>
        value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => flat(v, prefix ? `${prefix}.${k}` : k)) : [[prefix, String(value)]];
      const english = Object.fromEntries(flat(panelEn));
      for (const [key, text] of flat(strings)) {
        expect(text.trim(), `${locale} ${key}`).not.toBe("");
        expect(text.match(/\{\w+\}/g)?.sort() ?? [], `${locale} ${key}`).toEqual(english[key].match(/\{\w+\}/g)?.sort() ?? []);
      }
    });
  }
});

describe("SSE parsing", () => {
  it("keeps an incomplete block for the next chunk and skips malformed data", () => {
    const first = parseSse('event: command.received\ndata: {"event":"command.received","sequence":1}\n\nevent: x\ndata: {"event":"intent.res');
    expect(first.events.map((e) => e.event)).toEqual(["command.received"]);
    const second = parseSse(`${first.rest}olving","sequence":2}\n\ndata: not json\n\n`);
    expect(second.events.map((e) => e.event)).toEqual(["intent.resolving"]);
  });
});
