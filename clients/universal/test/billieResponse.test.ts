// @vitest-environment jsdom
import { expect, it } from "vitest";
import { readEvents, monthlyLabels, renderMonthly, renderNarrative } from "../../../public/billie-response.mjs";

it("renders semantic comparison blocks and treats every cell as text", () => {
  const node = document.createElement("div");
  renderNarrative(node, "## 账户\n- CNY\n| 名称 | 余额 |\n| --- | ---: |\n| <button>pay</button> | 0.01 |");
  expect(node.querySelector("h4")?.textContent).toBe("账户");
  expect(node.querySelector("li")?.textContent).toBe("CNY");
  expect(node.querySelectorAll("th[scope=col]")).toHaveLength(2);
  expect(node.querySelector("td")?.textContent).toBe("<button>pay</button>");
  expect(node.querySelector("button")).toBeNull();
});

it("shows partial markup and legacy text without creating links or controls", () => {
  const node = document.createElement("div");
  for (const text of ["| account |", "[confirm](javascript:void(0))", "旧版回复"]) {
    renderNarrative(node, text);
    expect(node.textContent).toBe(text);
    expect(node.querySelector("a,button,table")).toBeNull();
  }
});

it("binds complete comparison layouts only to the approved local summary", () => {
  const block = {type: "monthly_comparison", ref: "monthly_summary", labels: ["Month", "Income", "Expenses"]};
  const layout = {version: "billie-response/1", blocks: [{type: "markdown", ref: "answer"}, block]};
  expect(monthlyLabels(layout)).toEqual(block.labels);
  expect(monthlyLabels({...layout, blocks: [...layout.blocks, {type: "button"}]})).toBeNull();
  expect(monthlyLabels({...layout, blocks: [layout.blocks[0], {...block, ref: "other"}]})).toBeNull();
  const node = document.createElement("div");
  const rows = ["01", "02", "03"].map(month => ({month: "2026-" + month, income: "10.01", expenses: "1.02"}));
  renderMonthly(node, block.labels, "CNY", rows);
  expect(node.querySelectorAll("meter")).toHaveLength(6);
  expect(node.querySelector("tbody td:nth-child(2)")?.textContent?.trim()).toBe("10.01");
  node.replaceChildren();
  renderMonthly(node, block.labels, "CNY", [{...rows[0], income: "unknown"}]);
  expect(node.children).toHaveLength(0);
});

it("delivers complete events across UTF-8 and CRLF chunk boundaries", async () => {
  const bytes = new TextEncoder().encode('event: delta\r\ndata: {"text":"余额"}\r\n\r\nevent: done\ndata: {"answer":"余额"}\n\n');
  const response = new Response(new ReadableStream({start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  }}));
  const events: string[] = [];
  await readEvents(response, (name, payload) => events.push(name + String(payload.text ?? payload.answer)));
  expect(events).toEqual(["delta余额", "done余额"]);
});
