// Exercise the distributed script, including its module initialization, against the Rails wire format.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string, options: object) => { window: Window & typeof globalThis };
};
import { waitFor } from "@testing-library/dom";

const bundle = readFileSync(new URL("../../../../public/recurring-bills.js", import.meta.url), "utf8");
const bucket = { total: "0.00", estimated: false };
const summary = { income: bucket, expenses: bucket, transfers: bucket, net_cash_flow: bucket, currency: "USD" };
const endpoints = { list: "/app/recurring.json", update: "/rules/__ID__", destroy: "/rules/__ID__", toggle: "/rules/__ID__/toggle" };
const data = { rules: [], summary, endpoints, today: "2026-12-03", locale: "en", accounts: [], categories: [] };
const windows: InstanceType<typeof JSDOM>[] = [];
afterEach(() => { windows.splice(0).forEach(dom => dom.window.close()); });

function mount(payload: unknown) {
  const dom = new JSDOM('<div id="recurring-bills"><div data-recurring-root></div><div data-recurring-fallback><a href="/new">New rule</a></div></div>',
    { url: "https://example.test/app/recurring", runScripts: "outside-only" });
  windows.push(dom);
  const w = dom.window;
  const doc = w.document;
  const host = doc.getElementById("recurring-bills")!;
  host.dataset.page = JSON.stringify(payload);
  Object.assign(w, { TextEncoder, TextDecoder });
  w.fetch = vi.fn();
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  w.eval(bundle);
  return { doc, host, fetch: vi.mocked(w.fetch), wait: (assert: () => void) => waitFor(assert, { container: host }) };
}

it("mounts an empty ledger, offers working quick add and avoids duplicate startup requests", async () => {
  const { host, doc, fetch, wait } = mount(data);
  await wait(() => expect(doc.querySelector("h1")?.textContent).toBe("Recurring & Bills"));
  expect(doc.querySelector<HTMLElement>("[data-recurring-fallback]")?.hidden).toBe(true);
  expect(host.textContent).toContain("Add your first recurring entry");
  doc.querySelector<HTMLButtonElement>(".rb-empty-actions button")!.click();
  await wait(() => expect(doc.querySelector("dialog[open]")).toBeTruthy());
  expect(fetch).not.toHaveBeenCalled();
});

it("mounts populated Rails rows and keeps amounts, account and edit destination in details", async () => {
  const { doc, wait } = mount({ ...data, accounts: [{ id: 7, name: "Checking", currency: "EUR" }],
    edit_url_template: "/rules/__ID__/edit", rules: [{ id: 19, name: "Rent", kind: "expense", amount: "120.00", currency: "EUR",
      account_id: 7, tag_names: "Home, Housing", frequency: "monthly", next_on: "2026-12-05" }] });
  await wait(() => expect(doc.querySelector("tbody tr")?.textContent).toContain("€120.00"));
  doc.querySelector<HTMLButtonElement>("tbody button")!.click();
  await wait(() => expect(doc.querySelector(".rb-detail")?.textContent).toContain("Checking"));
  expect(doc.querySelector(".rb-detail")?.textContent).toContain("Home, Housing");
  expect(doc.querySelector(".rb-detail a")?.getAttribute("href")).toBe("/rules/19/edit");
});

it("shows the selected calendar month and keeps chart totals separate by currency", async () => {
  const template = { kind: "expense", amount: "10", next_on: "2026-12-04", start_on: "2026-12-04", end_on: "2026-12-31",
    frequency: "daily", interval: 1, category: "Housing" };
  const { doc, wait } = mount({ ...data, rules: [
    { ...template, id: 1, name: "Rent", currency: "EUR" },
    { ...template, id: 2, name: "Utilities", currency: "USD" }
  ] });
  await wait(() => expect(doc.querySelector(".rb-page")).toBeTruthy());
  const view = (name: string) => Array.from(doc.querySelectorAll<HTMLButtonElement>(".rb-view-nav button")).find(b => b.textContent === name)!.click();
  view("Calendar");
  await wait(() => expect(doc.querySelectorAll(".rb-calendar-dot")).toHaveLength(56));
  view("Chart");
  await wait(() => expect(doc.querySelectorAll(".rb-charts")).toHaveLength(2));
  const legends = Array.from(doc.querySelectorAll(".rb-donut-legend")).map(node => node.textContent);
  expect(legends).toEqual([" Housing — €280.00", " Housing — $280.00"]);
});

it("retains server controls on an incompatible boot payload", () => {
  const { doc } = mount({ ...data, summary: {} });
  expect(doc.querySelector<HTMLElement>("[data-recurring-fallback]")?.hidden).toBe(false);
  expect(doc.querySelector("[role=alert] a")?.textContent).toBe("Try again");
});

it("keeps the page available on API failure and recovers through retry", async () => {
  const { doc, fetch, wait } = mount(data);
  await wait(() => expect(doc.querySelector(".rb-page")).toBeTruthy());
  fetch.mockRejectedValueOnce(new Error("offline"));
  Array.from(doc.querySelectorAll("button")).find(b => b.textContent === "Income")!.click();
  await wait(() => expect(doc.querySelector("[role=alert] button")).toBeTruthy());
  fetch.mockImplementation(async () => Response.json({ rules: [], summary }));
  doc.querySelector<HTMLButtonElement>("[role=alert] button")!.click();
  await wait(() => expect(doc.querySelector("[role=alert]")).toBeNull());
  expect(doc.querySelector(".rb-page h1")).toBeTruthy();
});
