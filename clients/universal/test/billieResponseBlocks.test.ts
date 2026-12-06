// @vitest-environment jsdom
// The billie-response/1 component registry (public/billie-response.mjs): strict payload validation, no HTML or
// script from any field, no block (and so no action) while a stream is incomplete, and only registered actions.
import { afterEach, expect, it, vi } from "vitest";
import { ACTIONS, BLOCK_REGISTRY, renderResponse, responseBlocks } from "../../../public/billie-response.mjs";
import { STORED_RESPONSE } from "./billieResponseFixture";

afterEach(() => document.body.replaceChildren());

const node = () => document.body.appendChild(document.createElement("div"));

it("registers exactly the persisted block types and the two non-mutating actions", () => {
  expect(Object.keys(BLOCK_REGISTRY).sort()).toEqual(["clarification", "disclaimer", "forecast", "monthly_comparison", "notices", "proposal", "sources"]);
  expect([...ACTIONS]).toEqual(["ask", "open_source"]);
  expect(responseBlocks(STORED_RESPONSE).map(block => block.type)).toEqual(
    ["monthly_comparison", "forecast", "sources", "proposal", "clarification", "notices", "disclaimer"]);
});

it("renders every block as inert text, never as HTML", () => {
  const hostile = "<img src=x onerror=alert(1)><script>alert(2)</script>";
  const response = structuredClone(STORED_RESPONSE);
  for (const block of response.blocks) {
    const data = block.data as Record<string, unknown>;
    if (block.type === "notices") data.texts = [hostile];
    if (block.type === "disclaimer") data.text = hostile;
    if (block.type === "proposal") data.summary = hostile;
    if (block.type === "clarification") data.options = [hostile];
    if (block.type === "sources") (data.items as {label: string}[])[0].label = hostile;
  }
  const target = node();
  expect(renderResponse(target, "**Answer** <b>x</b>", response, { final: true })).toBe(7);
  expect(target.querySelector("img, script, b")).toBeNull();
  expect(target.textContent).toContain(hostile);
});

it("rejects unknown types, other block versions, extra fields and unsafe links", () => {
  const base = STORED_RESPONSE.blocks;
  const source = base.find(block => block.type === "sources")!;
  const variants = [
    { type: "html", v: 1, data: { html: "<b>x</b>" } },
    { type: "script", v: 1, data: {} },
    { ...base[1], v: 2 },
    { ...base[1], data: { ...(base[1].data as object), onclick: "alert(1)" } },
    { ...source, data: { ...(source.data as object), items: [{ url: "javascript:alert(1)", label: "x" }] } },
    { ...source, data: { ...(source.data as object), items: [{ url: "//evil.example/x", label: "x" }] } },
    { ...source, data: { ...(source.data as object), items: [{ url: "https://evil.example/x", label: "x" }] } },
    { type: "proposal", v: 1, data: { action: "transactions.categorize", summary: "x", status: "awaiting_confirmation", status_label: "x", note: "x", token: "t" } },
    { type: "proposal", v: 1, data: { action: "transactions.categorize", summary: "x", status: "execute_now", status_label: "x", note: "x" } },
    { type: "monthly_comparison", v: 1, data: { labels: ["a", "b", "c"], currency: "usd", monthly: [{ month: "2026-10", income: "1", expenses: "1" }] } },
    { type: "monthly_comparison", v: 1, data: { labels: ["a", "b", "c"], currency: "USD", monthly: [{ month: "2026-10", income: "1e9", expenses: "1" }] } },
    null, "markdown", 42
  ];
  for (const block of variants) {
    expect(responseBlocks({ version: "billie-response/1", blocks: [{ type: "markdown", ref: "answer" }, block] })).toEqual([]);
  }
  expect(responseBlocks({ ...STORED_RESPONSE, version: "billie-response/2" })).toEqual([]);
  expect(responseBlocks({ version: "billie-response/1", blocks: "x" })).toEqual([]);
  const target = node();
  expect(renderResponse(target, "Kept narrative", { version: "billie-response/1", blocks: variants }, { final: true })).toBe(0);
  expect(target.textContent).toBe("Kept narrative");
});

it("renders no block and wires no action while the stream is incomplete", () => {
  const onAction = vi.fn();
  const target = node();
  expect(renderResponse(target, "Partial **answer", STORED_RESPONSE, { final: false, onAction })).toBe(0);
  expect(target.querySelector("button, a, table, section")).toBeNull();
  expect(onAction).not.toHaveBeenCalled();
});

it("buttons perform only their advertised registered action; restored options are inert", () => {
  const onAction = vi.fn();
  const live = node();
  renderResponse(live, "Answer", STORED_RESPONSE, { final: true, onAction });
  const buttons = [...live.querySelectorAll("button")];
  expect(buttons.map(button => [button.dataset.action, button.textContent, button.disabled])).toEqual([["ask", "Checking", false], ["ask", "Savings", false]]);
  buttons[1].click();
  expect(onAction).toHaveBeenLastCalledWith({ type: "ask", text: "Savings" });
  const link = live.querySelector<HTMLAnchorElement>("a")!;
  expect(link.getAttribute("href")).toBe("/app/transactions?category=Food");
  link.click();
  expect(onAction).toHaveBeenLastCalledWith({ type: "open_source", url: "/app/transactions?category=Food" });
  expect(onAction).toHaveBeenCalledTimes(2);
  // A proposal is a read-only record: no control at all.
  expect(live.querySelector(".abw-proposal button, .abw-proposal a")).toBeNull();
  expect(live.querySelector(".abw-proposal")?.getAttribute("data-status")).toBe("confirmed");

  const restored = node();
  const historical = vi.fn();
  renderResponse(restored, "Answer", STORED_RESPONSE, { final: true, historical: true, onAction: historical });
  restored.querySelectorAll("button").forEach(button => { expect(button.disabled).toBe(true); button.click(); });
  expect(historical).not.toHaveBeenCalled();
});

it("a host callback never receives an unregistered action", () => {
  const onAction = vi.fn();
  const target = node();
  const fake = { v: 1, valid: () => true, render: (_n: HTMLElement, _d: unknown, context: { onAction?: (a: unknown) => void }) => { context.onAction?.({ type: "confirm", id: "x" }); return document.createElement("i"); } };
  expect(Object.isFrozen(BLOCK_REGISTRY)).toBe(true);
  expect(() => { (BLOCK_REGISTRY as Record<string, unknown>).confirm = fake; }).toThrow();
  renderResponse(target, "Answer", { version: "billie-response/1", blocks: [{ type: "confirm", v: 1, data: {} }] }, { final: true, onAction });
  expect(onAction).not.toHaveBeenCalled();
});
