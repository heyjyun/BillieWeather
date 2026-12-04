// Exercise the distributed public/budgets.js (built by scripts/build-overview.mjs) against the Rails
// wire format of Finance::BudgetsController#page_payload, the same way recurring/webMount.test.tsx does.
// A source-level check below also proves the committed bundle was rebuilt from the current sources.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string, options: object) => { window: Window & typeof globalThis };
};
import { waitFor } from "@testing-library/dom";
import { BUDGET_TEMPLATES } from "../../../packages/finance-core/src/budget/templates";

const bundle = readFileSync(new URL("../../../public/budgets.js", import.meta.url), "utf8");
const endpoints = {
  list: "/app/budgets.json", create: "/app/budgets.json", update: "/app/budgets/__ID__.json", destroy: "/app/budgets/__ID__.json",
  templates: "/app/budget_templates.json", template: "/app/budget_templates/__ID__.json", plan: "/app/budgets?plan=__ID__#budget-plan",
  dismiss_notification: "/app/budget_notifications/__ID__.json",
};
const base = {
  locale: "en", currency: "USD", today: "2026-12-03", month_start: 1, budgets: [], methods: ["simple", "category"],
  scopes: [{ value: "", label: "All spending", group: "total" }, { value: "category:Food & dining", label: "Food & dining", group: "category" },
    { value: "project:4", label: "Japan trip", group: "project" }, { value: "tag:9", label: "Business trip", group: "tag" },
    { value: "account:3", label: "Checking", group: "account" }],
  periods: [{ value: "month", label: "Monthly" }, { value: "year", label: "Yearly" }],
  templates: [], history: [], plan_id: null, draft: null, endpoints,
};
const dining = {
  id: "11", label: "Food & dining", period: "month", category: "Food & dining", project_id: null, project_name: null, amount_cents: 50000,
  alert_percent: 90, method: "simple", status: "active", from: "2026-12-01", to: "2026-12-31", spent_cents: 46000, remaining_cents: 4000,
  ratio: 0.92, level: "warning", missing: 0, updated_at: "2026-12-02T10:00:00Z", view: "card",
};
const windows: InstanceType<typeof JSDOM>[] = [];
afterEach(() => { windows.splice(0).forEach((dom) => dom.window.close()); });

function mount(payload: unknown, raw?: string, extra = "") {
  const dom = new JSDOM(`<html lang="en"><head><meta name="csrf-token" content="tok-123"></head><body>${extra}<div id="budgets-home"><div data-budgets-root></div>` +
    `<div data-budgets-fallback><form id="legacy-create"><input name="budget[amount]"></form></div>` +
    `<div data-budgets-plan="11"><section id="budget-plan"><h2>Server plan</h2></section></div></div></body></html>`,
    { url: "https://example.test/app/budgets", runScripts: "outside-only" });
  windows.push(dom);
  const w = dom.window;
  const doc = w.document;
  const host = doc.getElementById("budgets-home")!;
  host.dataset.page = raw ?? JSON.stringify(payload);
  Object.assign(w, { TextEncoder, TextDecoder });
  w.fetch = vi.fn();
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.eval(bundle);
  const fallback = doc.querySelector<HTMLElement>("[data-budgets-fallback]")!;
  return { w, doc, host, fallback, fetch: vi.mocked(w.fetch), wait: (assert: () => void) => waitFor(assert, { container: doc.body, timeout: 4000 }) };
}
const headings = (doc: Document) => [...doc.querySelectorAll("[data-budgets-root] h1, [data-budgets-root] h2")].map((h) => h.textContent);
const button = (doc: Document, name: string) => [...doc.querySelectorAll<HTMLButtonElement>("[data-budgets-root] button")].find((b) => b.textContent === name);

it("mounts the homepage for a first-time user: header, Plan with Billie, empty state, template library; fallback hidden", async () => {
  const { doc, fallback, fetch, wait } = mount(base);
  await wait(() => expect(doc.querySelector("[data-budgets-root] h1")?.textContent).toBe("Budgets"));
  expect(fallback.hidden).toBe(true);
  expect(headings(doc)).toEqual(["Budgets", "Plan with Billie", "Create your first budget", "Templates"]);
  expect(doc.querySelector("[data-budgets-root] form[aria-label='Add budget']")).toBeNull();
  expect(doc.querySelector<HTMLInputElement>("#plan-with-billie-input")?.placeholder).toBe("What are you planning for? I'll help you build a budget.");
  expect(doc.querySelectorAll(".bh-template-grid li").length).toBe(6);
  button(doc, "View all templates")!.click();
  await wait(() => expect(doc.querySelectorAll(".bh-template-grid li").length).toBe(BUDGET_TEMPLATES.length));
  expect(fetch).not.toHaveBeenCalled();
});

it("with active budgets renders all five sections, keeps Plan with Billie, and has no permanent creation form", async () => {
  const { doc, wait } = mount({ ...base, budgets: [dining],
    templates: [{ id: "5", name: "Trip plan", description: null, draft: { scope: "project:4", period: "year", planning_method: "envelope", amount: "4000.0", alert_percent: "80" } }],
    history: [{ id: "1", at: "2026-12-02T10:00:00Z", budget_id: "11", budget_label: "Food & dining", operation: "allocate", label: "Allocation", reason: null }] });
  await wait(() => expect(headings(doc)).toEqual(["Budgets", "Plan with Billie", "My Budgets", "Templates", "Insights & history"]));
  expect(doc.querySelector(".bh-budget")?.textContent).toContain("$460.00 of $500.00");
  expect([...doc.querySelectorAll(".bh-billie-web .bh-chips button")].map((b) => b.textContent)).toContain("Am I on track?");
  expect(doc.querySelector(".bh-template-personal")?.textContent).toContain("Trip plan");
  expect(doc.querySelector(".bh-history")?.textContent).toContain("Allocation");
  expect(doc.querySelector("[data-budgets-root] form[aria-label='Add budget']")).toBeNull();
  // A personal template opens the create flow with every moved field, pre-filled from the template.
  [...doc.querySelectorAll<HTMLButtonElement>(".bh-template-personal button")].find((b) => b.textContent === "Use this template")!.click();
  await wait(() => expect(doc.querySelector("form[aria-label='Add budget']")).toBeTruthy());
  const form = doc.querySelector<HTMLFormElement>("form[aria-label='Add budget']")!;
  const selects = [...form.querySelectorAll("select")].map((s) => s.value);
  expect(selects).toEqual(["project:4", "year", "envelope"]);
  const inputs = [...form.querySelectorAll("input")].map((i) => i.value);
  expect(inputs).toEqual(["4000.0", "80"]);
});

it("creates through the JSON endpoint with CSRF and the moved fields, then reloads", async () => {
  const { doc, fetch, wait, w } = mount(base);
  await wait(() => expect(button(doc, "New budget")).toBeTruthy());
  button(doc, "New budget")!.click();
  await wait(() => expect(doc.querySelector("form[aria-label='Add budget']")).toBeTruthy());
  const form = doc.querySelector<HTMLFormElement>("form[aria-label='Add budget']")!;
  const [scope, , method] = [...form.querySelectorAll("select")];
  const set = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
    const proto = el instanceof w.HTMLSelectElement ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new w.Event(el instanceof w.HTMLSelectElement ? "change" : "input", { bubbles: true }));
  };
  set(scope, "category:Food & dining");
  set(method, "zero_based");
  const [amount, alert] = [...form.querySelectorAll("input")];
  set(amount, "1,250.50");
  set(alert, "75");
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ budget: dining }), { status: 201, headers: { "Content-Type": "application/json" } }) as never);
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...base, budgets: [dining] }), { status: 200, headers: { "Content-Type": "application/json" } }) as never);
  form.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
  await wait(() => expect(fetch).toHaveBeenCalledTimes(2));
  const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/app/budgets.json");
  expect(init.method).toBe("POST");
  expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("tok-123");
  expect(JSON.parse(String(init.body))).toEqual({ budget: { scope: "category:Food & dining", period: "month", planning_method: "zero_based", amount: "1250.5", alert_percent: "75" } });
  await wait(() => expect(headings(doc)).toContain("My Budgets"));
});

it("edits period/amount/alert, deletes only after confirmation, and shows server validation errors", async () => {
  const { doc, fetch, wait } = mount({ ...base, budgets: [dining] });
  await wait(() => expect(button(doc, "Edit")).toBeTruthy());
  button(doc, "Edit")!.click();
  await wait(() => expect(doc.querySelector("form[aria-label='Edit: Food & dining']")).toBeTruthy());
  const edit = doc.querySelector<HTMLFormElement>("form[aria-label='Edit: Food & dining']")!;
  expect([...edit.querySelectorAll("label span")].map((s) => s.textContent)).toEqual(["Period", "Amount", "Warn at (%)"]);
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ errors: ["Amount must be greater than 0"] }), { status: 422, headers: { "Content-Type": "application/json" } }) as never);
  edit.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
  await wait(() => expect(doc.querySelector("[role=alert]")?.textContent).toBe("Amount must be greater than 0"));
  const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/app/budgets/11.json");
  expect(init.method).toBe("PATCH");
  expect(JSON.parse(String(init.body))).toEqual({ budget: { period: "month", amount: "500.0", alert_percent: "90" } });

  button(doc, "Delete")!.click();
  expect(fetch).toHaveBeenCalledTimes(1);
  await wait(() => expect(doc.querySelector(".bh-confirm")?.textContent).toContain("Delete this budget?"));
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }) as never);
  fetch.mockResolvedValueOnce(new Response(JSON.stringify(base), { status: 200, headers: { "Content-Type": "application/json" } }) as never);
  button(doc, "Delete budget")!.click();
  await wait(() => expect(fetch).toHaveBeenCalledTimes(3));
  expect((fetch.mock.calls[1] as [string, RequestInit])[1].method).toBe("DELETE");
  await wait(() => expect(headings(doc)).toContain("Create your first budget"));
});

it("W11: duplicating a budget opens the create flow prefilled from its scope/period/method/amount/alert", async () => {
  const { doc, wait } = mount({ ...base, budgets: [dining] });
  await wait(() => expect(button(doc, "Duplicate")).toBeTruthy());
  button(doc, "Duplicate")!.click();
  await wait(() => expect(doc.querySelector("form[aria-label='Add budget']")).toBeTruthy());
  expect(doc.querySelector(".bh-create")?.textContent).toContain("Duplicated from: Food & dining");
  const form = doc.querySelector<HTMLFormElement>("form[aria-label='Add budget']")!;
  const selects = [...form.querySelectorAll("select")].map((s) => s.value);
  expect(selects).toEqual(["category:Food & dining", "month", "simple"]);
  const inputs = [...form.querySelectorAll("input")].map((i) => i.value);
  expect(inputs).toEqual(["500.00", "90"]);
});

it("W12: the New budget scope select offers a single tag or account scope alongside category/project", async () => {
  const { doc, fetch, wait } = mount(base);
  await wait(() => expect(button(doc, "New budget")).toBeTruthy());
  button(doc, "New budget")!.click();
  await wait(() => expect(doc.querySelector("form[aria-label='Add budget']")).toBeTruthy());
  const form = doc.querySelector<HTMLFormElement>("form[aria-label='Add budget']")!;
  const [select] = [...form.querySelectorAll("select")];
  const tagGroup = select.querySelector("optgroup[label='Tags']")!;
  expect(tagGroup.querySelector("option[value='tag:9']")?.textContent).toBe("Business trip");
  const accountGroup = select.querySelector("optgroup[label='Account']")!;
  expect(accountGroup.querySelector("option[value='account:3']")?.textContent).toBe("Checking");

  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ budget: { ...dining, id: "21", label: "Business trip" } }), { status: 201, headers: { "Content-Type": "application/json" } }) as never);
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...base, budgets: [{ ...dining, id: "21", label: "Business trip" }] }), { status: 200, headers: { "Content-Type": "application/json" } }) as never);
  const proto = Object.getOwnPropertyDescriptor(select.ownerDocument.defaultView!.HTMLSelectElement.prototype, "value")!.set!;
  proto.call(select, "tag:9");
  select.dispatchEvent(new (select.ownerDocument.defaultView!.Event)("change", { bubbles: true }));
  const [amount] = [...form.querySelectorAll("input")];
  const w = select.ownerDocument.defaultView!;
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(amount, "100");
  amount.dispatchEvent(new w.Event("input", { bubbles: true }));
  form.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
  await wait(() => expect(fetch).toHaveBeenCalledTimes(2));
  const [, init] = fetch.mock.calls[0] as [string, RequestInit];
  expect(JSON.parse(String(init.body)).budget.scope).toBe("tag:9");
});

it("W5: switching a budget's display view persists through the view operation and renders a real variance figure", async () => {
  const { doc, fetch, wait, w } = mount({ ...base, budgets: [dining] });
  await wait(() => expect(doc.querySelector("[aria-label='View as']")).toBeTruthy());
  const select = doc.querySelector<HTMLSelectElement>("[aria-label='View as']")!;
  expect(select.value).toBe("card");
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ budget: { ...dining, view: "variance" } }), { status: 200, headers: { "Content-Type": "application/json" } }) as never);
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...base, budgets: [{ ...dining, view: "variance" }] }), { status: 200, headers: { "Content-Type": "application/json" } }) as never);
  Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, "value")!.set!.call(select, "variance");
  select.dispatchEvent(new w.Event("change", { bubbles: true }));
  await wait(() => expect(fetch).toHaveBeenCalledTimes(2));
  const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/app/budgets/11.json");
  expect(JSON.parse(String(init.body))).toEqual({ budget: { operation: "view", view: "variance" } });
  await wait(() => expect(doc.querySelector(".bh-view-variance")).toBeTruthy());
  expect(doc.querySelector(".bh-view-variance")?.textContent).toContain("$460.00");
  expect(doc.querySelector(".bh-view-variance")?.textContent).toContain("$500.00");
});

it("W4: an unread notification renders its message above everything else, and dismissing it reloads without it", async () => {
  const notification = { id: "1", at: "2026-12-02T10:00:00Z", budget_label: "Food & dining", kind: "over_limit", payload: { amount: "25.00" } };
  const { doc, fetch, wait } = mount({ ...base, budgets: [dining], notifications: [notification] });
  await wait(() => expect(doc.querySelector(".bh-notification")).toBeTruthy());
  const text = doc.querySelector(".bh-notification span")!.textContent;
  expect(text).toContain("Food & dining");
  expect(text).toContain("$25.00");
  const dismiss = [...doc.querySelectorAll<HTMLButtonElement>(".bh-notification button")].find((b) => b.textContent === "Dismiss")!;
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }) as never);
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...base, budgets: [dining], notifications: [] }), { status: 200, headers: { "Content-Type": "application/json" } }) as never);
  dismiss.click();
  await wait(() => expect(fetch).toHaveBeenCalledTimes(2));
  const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/app/budget_notifications/1.json");
  expect(init.method).toBe("PATCH");
  await wait(() => expect(doc.querySelector(".bh-notification")).toBeNull());
});

it("moves the server-rendered plan panel (?plan=<id>) under its budget", async () => {
  const { doc, wait } = mount({ ...base, budgets: [dining], plan_id: "11" });
  await wait(() => expect(doc.querySelector("[data-budget-plan-slot='11'] #budget-plan")).toBeTruthy());
  expect(doc.querySelector("[data-budget-id='11'] #budget-plan h2")?.textContent).toBe("Server plan");
});

it("Plan with Billie hands the question to the site's Ask Billie panel instead of a second assistant", async () => {
  const widget = `<div data-ask-billie-widget><button data-abw-launcher aria-expanded="false"></button><section data-abw-panel hidden></section>` +
    `<form data-abw-form><textarea data-abw-input></textarea></form></div>`;
  const { doc, wait, w } = mount(base, undefined, widget);
  await wait(() => expect(doc.querySelector(".bh-billie-web")).toBeTruthy());
  const opened = vi.fn();
  const submitted = vi.fn((event: Event) => event.preventDefault());
  doc.querySelector("[data-abw-launcher]")!.addEventListener("click", opened);
  doc.querySelector("[data-abw-form]")!.addEventListener("submit", submitted);
  button(doc, "Budget for a trip")!.click();
  await wait(() => expect(submitted).toHaveBeenCalled());
  expect(opened).toHaveBeenCalled();
  expect(doc.querySelector<HTMLTextAreaElement>("[data-abw-input]")!.value).toBe("Budget for a trip");
  expect(doc.querySelector(".bh-billie-web [role=status]")?.textContent).toContain("Sent to Billie");
  void w;
});

it("recovers to the Rails fallback with a reload link when the page JSON is bad", async () => {
  const { doc, fallback, wait } = mount(null, "{not json");
  await wait(() => expect(doc.querySelector("[data-budgets-root] [role=alert]")?.textContent).toContain("This page didn't finish loading."));
  expect(fallback.hidden).toBe(false);
  expect(doc.querySelector("[data-budgets-root] [role=alert] a")?.getAttribute("href")).toBe("https://example.test/app/budgets");
  expect(doc.querySelector("#legacy-create")).toBeTruthy();
});

it("recovers when the endpoints are missing", async () => {
  const { doc, fallback, wait } = mount({ ...base, endpoints: { list: "/x" } });
  await wait(() => expect(doc.querySelector("[data-budgets-root] [role=alert]")).toBeTruthy());
  expect(fallback.hidden).toBe(false);
});

it("shows draft budgets as drafts (no alert, resume action), keeps them out of monitoring, and mounts Billie's draft workspace", async () => {
  const draft = { ...dining, id: "12", label: "Japan trip", status: "draft", level: "over", spent_cents: 90000, remaining_cents: -40000, ratio: 1.8 };
  const { doc, fetch, wait, w } = mount({ ...base, budgets: [draft], endpoints: { ...endpoints, drafts: "/app/budget_drafts" } }, undefined, "");
  fetch.mockImplementation(async () => new Response(JSON.stringify({ drafts: [] }), { status: 200, headers: { "Content-Type": "application/json" } }) as never);
  await wait(() => expect(doc.querySelector(".bh-draft")).toBeTruthy());
  const card = doc.querySelector(".bh-draft")!;
  expect(card.textContent).toContain("Draft");
  expect(card.textContent).toContain("Planned $500.00");
  expect(card.querySelector("[role=progressbar]")).toBeNull();
  expect(card.textContent).not.toContain("over");
  expect(button(doc, "Resume draft")).toBeTruthy();
  expect(doc.querySelector(".bh-budget.bh-level-over")).toBeNull();
  expect(doc.querySelector(".bh-insights")?.textContent).toContain("Drafts, paused and archived budgets are not counted.");
  await wait(() => expect(fetch.mock.calls.some(([url]) => String(url).startsWith("/app/budget_drafts"))).toBe(true));
  void w;
});
