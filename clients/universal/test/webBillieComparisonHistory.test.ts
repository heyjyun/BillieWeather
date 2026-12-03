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
