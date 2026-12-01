// @vitest-environment jsdom
// "Continue in Ask Billie" and recovery of a stream that drops before an execution exists. The server is MOCKED.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { commandEn } from "@billie/commands";
import { CommandPanel, continueInAskBillie } from "../src/web/CommandPanel";
import { PANEL_STRINGS } from "../src/web/panelMessages";

const ENDPOINTS = { interpret: "/app/command/v1/interpret", undo: "/app/command/v1/undo", executionTemplate: "/app/command/v1/executions/__ID__" };
type Ev = Record<string, unknown>;
const sse = (events: Ev[]) => events.map((e, i) => `event: ${e.event}\ndata: ${JSON.stringify({ sequence: i + 1, ...e })}\n\n`).join("");
const stream = (text: string) => new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream" } });

function mount(handle: (body: Record<string, unknown>) => Response) {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    bodies.push(body);
    return handle(body);
  }) as typeof fetch;
  const askBillie = vi.fn();
  render(<CommandPanel locale="en" strings={commandEn} panel={PANEL_STRINGS.en} endpoints={ENDPOINTS} csrfToken={() => "t"} fetch={fetchImpl}
    navigate={vi.fn()} reload={vi.fn()} pathname="/app" askBillie={askBillie} />);
  const input = screen.getByLabelText(PANEL_STRINGS.en.inputLabel) as HTMLInputElement;
  const type = async (text: string) => {
    fireEvent.change(input, { target: { value: text } });
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
  };
  return { bodies, askBillie, type };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("Continue in Ask Billie", () => {
  it("is offered on query results and passes only the typed text", async () => {
    const query = { type: "query", metric: "spending", currency: "USD", amount: "42.25", count: 2 };
    const ui = mount(() => stream(sse([{ event: "command.received" }, { event: "command.completed", payload: { committed: false, cards: [query] } }])));
    await ui.type("how much on dining last month");
    const button = await screen.findByText(PANEL_STRINGS.en.done.askBillie);
    fireEvent.click(button);
    expect(ui.askBillie).toHaveBeenCalledWith("how much on dining last month");
  });

  it("is offered when the command could not be understood, never after a saved change", async () => {
    const ui = mount((body) => stream(sse(body.input === "saved"
      ? [{ event: "command.received" }, { event: "command.completed", payload: { committed: true, cards: [{ type: "transaction", amount: "5.00", currency: "USD" }] } }]
      : [{ event: "command.received" }, { event: "command.failed", params: { code: "unsupported" }, payload: { committed: false } }])));
    await ui.type("write me a poem about my budget");
    expect(await screen.findByText(PANEL_STRINGS.en.done.askBillie)).toBeTruthy();
    await ui.type("saved");
    await waitFor(() => expect(screen.queryByText(PANEL_STRINGS.en.done.askBillie)).toBeNull());
  });

  it("opens the page's Ask Billie panel through its launcher and leaves the text as an unsent draft", () => {
    document.body.innerHTML = `<div data-ask-billie-widget><button data-abw-launcher aria-expanded="false"></button><textarea data-abw-input></textarea></div>`;
    const launcher = document.querySelector("[data-abw-launcher]") as HTMLButtonElement;
    const clicks = vi.fn(() => launcher.setAttribute("aria-expanded", "true"));
    launcher.addEventListener("click", clicks);
    const drafts: string[] = [];
    document.querySelector("[data-abw-input]")!.addEventListener("input", (e) => drafts.push((e.target as HTMLTextAreaElement).value));
    const navigate = vi.fn();
    expect(continueInAskBillie("compare my spending", navigate)).toBe("widget");
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(drafts).toEqual(["compare my spending"]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("without the panel on the page, opens AI Insight", () => {
    const navigate = vi.fn();
    expect(continueInAskBillie("x", navigate)).toBe("page");
    expect(navigate).toHaveBeenCalledWith("/app/insights");
  });
});

describe("a stream that ends before any execution", () => {
  it("asks again with the same request id and shows the stored state", async () => {
    let calls = 0;
    const ui = mount(() => {
      calls += 1;
      return calls === 1
        ? stream(sse([{ event: "command.received" }, { event: "intent.resolving", params: { route: "system2" } }]))
        : stream(sse([{ event: "command.completed", payload: { committed: false, cards: [{ type: "query", metric: "net_worth", currency: "USD", amount: "1.00" }] } }]));
    });
    await ui.type("net worth");
    await waitFor(() => expect(ui.bodies).toHaveLength(2));
    expect(ui.bodies[1].request_id).toBe(ui.bodies[0].request_id);
    expect(await screen.findByText("$1.00")).toBeTruthy();
  });
});
