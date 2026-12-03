// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { afterEach, expect, it, vi } from "vitest";
import "../../../public/ask-billie-widget.js";

function openWidget() {
  document.body.innerHTML = `<div data-ask-billie-widget data-show-url="/synthetic/history" data-messages-url="/synthetic/messages">
    <button data-abw-launcher>Open</button><section data-abw-panel><div class="abw-scroll"><div data-abw-log></div></div>
    <form data-abw-form><textarea data-abw-input></textarea><button data-abw-send>Send</button></form>
    <button data-abw-minimize>Minimize</button><button data-abw-clear>Clear</button></section></div>`;
  document.dispatchEvent(new Event("turbo:load"));
  const launcher = document.querySelector<HTMLButtonElement>("[data-abw-launcher]")!;
  if (launcher.getAttribute("aria-expanded") !== "true") fireEvent.click(launcher);
  return within(document.body);
}

afterEach(() => { document.body.replaceChildren(); sessionStorage.clear(); vi.restoreAllMocks(); });

it("rehydrates authorized saved comparisons as inert financial data and clears them with history", async () => {
  const labels = ["月", "<button>Income</button>", "支出"];
  const block = {type: "monthly_comparison", ref: "monthly_summary", labels};
  const layout = {version: "billie-response/1", blocks: [{type: "markdown", ref: "answer"}, block]};
  const summary = {currency: "CNY", monthly: [{month: "2026-11", income: "100.01", expenses: "0.09"}]};
  const saved = {role: "assistant", financial_context: true, layout, monthly_summary: summary};
  let messages: unknown[] = [
    {...saved, content: "Approved comparison", id: 1, rating: "helpful"},
    {...saved, content: "General answer", financial_context: false},
    {...saved, content: "User text", role: "user"},
    {...saved, content: "Unknown layout", layout: {...layout, version: "unknown"}},
    {role: "assistant", content: "Legacy response"},
  ];
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(init?.credentials).toBe("same-origin");
    if (init?.method === "DELETE") {
      expect(url).toBe("/synthetic/messages");
      messages = [];
      return new Response(null, {status: 204});
    }
    expect(String(url)).toMatch(/^\/synthetic\/history\?/);
    expect(init?.cache).toBe("no-store");
    return Response.json({permission: {state: "allowed"}, financial_access: true, available: true, messages});
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const widget = openWidget();
  const table = await widget.findByRole("table");
  expect(widget.getAllByRole("table")).toHaveLength(1);
  expect(within(table).getAllByRole("columnheader").map(node => node.textContent)).toEqual(labels);
  expect(within(table).queryByRole("button")).toBeNull();
  expect(within(table).getByText("100.01")).toBeTruthy();
  expect(within(table).getByText("0.09")).toBeTruthy();
  expect(widget.getByText("Legacy response")).toBeTruthy();
  expect(document.querySelector('[data-rating="helpful"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(sessionStorage.getItem("billie-ask-widget")).not.toContain("100.01");
  fireEvent.click(widget.getByRole("button", {name: "Clear"}));
  await waitFor(() => expect(widget.queryByText("Approved comparison")).toBeNull());
  const freshWidget = openWidget();
  await waitFor(() => expect(document.querySelector<HTMLButtonElement>("[data-abw-send]")?.disabled).toBe(false));
  expect(freshWidget.queryByRole("table")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("refreshes authorization on reopening the same widget and removes the revoked comparison", async () => {
  const narrative = {id: 8, role: "assistant", financial_context: true, content: "Saved monthly comparison"};
  const markdown = {type: "markdown", ref: "answer"};
  const allowed = {
    ...narrative,
    layout: {version: "billie-response/1", blocks: [markdown, {type: "monthly_comparison", ref: "monthly_summary", labels: ["Month", "Income", "Expenses"]}]},
    monthly_summary: {currency: "USD", monthly: [{month: "2026-10", income: "27.91", expenses: "3.45"}]},
  };
  let access = true;
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
    available: true, financial_access: access, permission: {state: access ? "allowed" : "denied"},
    messages: [access ? allowed : {...narrative, layout: {version: "billie-response/1", blocks: [markdown]}}],
  }));
  const widget = openWidget();
  const table = await widget.findByRole("table");
  expect(within(table).getByText("27.91")).toBeTruthy();

  fireEvent.click(widget.getByRole("button", {name: "Minimize"}));
  access = false;
  fireEvent.click(document.querySelector<HTMLButtonElement>("[data-abw-launcher]")!);
  await waitFor(() => {
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-abw-log] table")).toBeNull();
    expect(widget.queryByText("27.91")).toBeNull();
    expect(widget.queryByText("3.45")).toBeNull();
    expect(widget.getByText(narrative.content)).toBeTruthy();
  });
});

function savedComparison() {
  return {
    id: 71, role: "assistant", financial_context: true, content: "Removed comparison",
    layout: {version: "billie-response/1", blocks: [
      {type: "markdown", ref: "answer"},
      {type: "monthly_comparison", ref: "monthly_summary", labels: ["Month", "Income", "Expenses"]},
    ]},
    monthly_summary: {currency: "USD", monthly: [{month: "2026-10", income: "84.32", expenses: "9.17"}]},
  };
}

function historyResponse(messages: unknown[]) {
  return Response.json({available: true, financial_access: true, permission: {state: "allowed"}, messages});
}

function reopenWidget() {
  fireEvent.click(document.querySelector<HTMLButtonElement>("[data-abw-minimize]")!);
  fireEvent.click(document.querySelector<HTMLButtonElement>("[data-abw-launcher]")!);
}

it("honors history cleared in another tab when the same authorized widget reopens", async () => {
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(historyResponse([savedComparison()]))
    .mockResolvedValueOnce(historyResponse([]));
  const widget = openWidget();
  expect(await widget.findByRole("table")).toBeTruthy();

  reopenWidget();
  await waitFor(() => {
    expect(widget.queryByText("Removed comparison")).toBeNull();
    expect(document.querySelector("[data-abw-log] table")).toBeNull();
    expect(widget.queryByText("84.32")).toBeNull();
  });
});

it("reconciles the server's remaining narrative once after a failed refresh and retry", async () => {
  const legacy = {id: 72, role: "assistant", financial_context: false, content: "Remaining legacy answer"};
  const fetcher = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(historyResponse([savedComparison(), legacy]))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(historyResponse([legacy]));
  const widget = openWidget();
  expect(await widget.findByRole("table")).toBeTruthy();
  reopenWidget();
  await waitFor(() => {
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(widget.queryByRole("table")).toBeNull();
  });

  reopenWidget();
  await waitFor(() => {
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(widget.getAllByText(legacy.content)).toHaveLength(1);
    expect(widget.queryByText("Removed comparison")).toBeNull();
    expect(document.querySelector("[data-abw-log] table")).toBeNull();
  });
});
