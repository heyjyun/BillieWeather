// @vitest-environment jsdom
// The compact AI Assistant Bar shared by Rails and the apps (public/next-steps.mjs).
import { afterEach, expect, it, vi } from "vitest";
import { actionLabel, mountNext, nextSteps, VISIBILITY_EVENT, type AssistantState, type NextFacts } from "../../../public/next-steps.mjs";
import copy from "../../../packages/shared-types/schema/assistant-copy.json";

const en = copy.en as Record<string, string>;
const facts: NextFacts = {accounts:[], transactions:0, statements:0, unclassified:0, duplicates:0, matches:0, budgets:0, months:{}, scheduled:[],
  currency:"USD", forecastReady:false, recent:[], available:["account","import","discover","classify","report","reconcile","budget","recurring","duplicates","matches"]};
const formed = {...facts, accounts:[{id:3, name:"Checking", institution:"Chase", pending:false, archived:false}]};
afterEach(() => { document.body.replaceChildren(); });

function mount(f: NextFacts, state: AssistantState = {}, page = "dashboard") {
  const root = document.createElement("div");
  document.body.append(root);
  const save = vi.fn(async () => undefined);
  const choose = vi.fn();
  mountNext(root, {facts: f, page, state, copy: en, choose, save});
  return {root, save, choose, state};
}
const menuItem = (root: HTMLElement, choice: string) => root.querySelector<HTMLButtonElement>(`[data-choice="${choice}"]`)!;
const flush = () => new Promise(r => setTimeout(r, 0));

it("shows one recommendation in a compact bar with an explicit action and no heading", () => {
  const {root} = mount({...formed, transactions:5, statements:1, unclassified:4, duplicates:2});
  const bars = root.querySelectorAll(".bw-assist");
  expect(bars).toHaveLength(1);
  expect(root.querySelector("h2")).toBeNull();
  expect(root.textContent).not.toContain(en.next);
  expect(bars[0].getAttribute("aria-label")).toBe("AI Assistant");
  // Duplicates outrank classification; only the top one is shown.
  expect(root.querySelector("strong")!.textContent).toBe(en.duplicates);
  expect(root.querySelector(".bw-assist-primary")!.textContent).toBe("Resolve duplicates");
  expect(root.querySelector(".bw-assist-detail")!.textContent).toBe("2");
  expect(root.querySelector<HTMLElement>(".bw-assist-menu")!.hidden).toBe(true);
});

it("names every action for what it opens instead of a generic Review", () => {
  const item = (kind: string, label = kind) => ({kind, label, key: kind, detail: "", target: "", priority: 0});
  expect(actionLabel(item("account"), en)).toBe("Add account");
  expect(actionLabel(item("discover"), en)).toBe("Add account");
  expect(actionLabel(item("import"), en)).toBe("Import statement");
  expect(actionLabel(item("classify"), en)).toBe("Review uncategorized");
  expect(actionLabel(item("reconcile"), en)).toBe("Reconcile balance");
  expect(actionLabel(item("forecast"), en)).toBe("Review cash flow");
  expect(actionLabel(item("recurring"), en)).toBe("Review recurring payments");
  expect(actionLabel(item("budget"), en)).toBe("Set up budget");
  expect(actionLabel(item("budget", "overBudget"), en)).toBe("Review budget");
  for (const locale of Object.keys(copy) as (keyof typeof copy)[]) {
    for (const kind of ["account","import","classify","duplicates","matches","reconcile","budget","report","forecast","recurring"]) {
      expect(actionLabel(item(kind), copy[locale] as Record<string, string>)).not.toBe((copy[locale] as Record<string, string>).reviewAction);
    }
  }
});

it("opens the workflow directly from the primary action", async () => {
  const {root, save, choose} = mount(facts);
  expect(root.querySelector(".bw-assist-primary")!.textContent).toBe("Add account");
  root.querySelector<HTMLButtonElement>(".bw-assist-primary")!.click();
  await flush();
  expect(save).toHaveBeenCalledWith("account", {status: "accepted"});
  expect(choose).toHaveBeenCalledWith(expect.objectContaining({kind: "account"}));
});

it("keeps Later, Dismiss and Hide distinct, and leaves no empty bar behind", async () => {
  const f = {...formed, transactions:5, statements:1, unclassified:4};
  const later = mount(f);
  later.root.querySelector<HTMLButtonElement>(".bw-assist-close")!.click();
  expect(later.root.querySelector<HTMLElement>(".bw-assist-menu")!.hidden).toBe(false);
  expect(document.activeElement).toBe(menuItem(later.root, "later"));
  menuItem(later.root, "later").click();
  await flush();
  expect(later.save).toHaveBeenCalledWith("classify", expect.objectContaining({status: "deferred", until: expect.any(Number)}));
  expect(later.root.children).toHaveLength(0);
  // Snoozed, not gone: it comes back once the week has passed.
  const until = (later.state.classify as {until: number}).until;
  expect(nextSteps(f, "dashboard", later.state, until + 1)[0].kind).toBe("classify");

  document.body.replaceChildren();
  const dismissed = mount(f);
  menuItem(dismissed.root, "dismiss").click();
  await flush();
  expect(dismissed.save).toHaveBeenCalledWith("classify", {status: "dismissed"});
  expect(nextSteps(f, "dashboard", dismissed.state, Date.now() + 30 * 86400000)).toEqual([]);

  document.body.replaceChildren();
  const heard = vi.fn();
  window.addEventListener(VISIBILITY_EVENT, heard);
  const hidden = mount({...f, duplicates: 1});
  menuItem(hidden.root, "hideBar").click();
  await flush();
  window.removeEventListener(VISIBILITY_EVENT, heard);
  expect(hidden.save).toHaveBeenCalledWith("enabled", false);
  expect(hidden.state.enabled).toBe(false);
  expect(hidden.root.children).toHaveLength(0);
  expect((heard.mock.calls[0][0] as CustomEvent).detail).toEqual({enabled: false});
  // Hiding the bar silences every recommendation until it is turned back on.
  expect(nextSteps({...f, duplicates: 3}, "dashboard", hidden.state)).toEqual([]);
});

it("closes its menu with Escape and moves through choices with the arrow keys", () => {
  const {root} = mount(facts);
  const toggle = root.querySelector<HTMLButtonElement>(".bw-assist-close")!;
  expect(toggle.getAttribute("aria-label")).toBe("More options");
  toggle.click();
  const menu = root.querySelector<HTMLElement>(".bw-assist-menu")!;
  menu.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowDown", bubbles: true}));
  expect(document.activeElement).toBe(menuItem(root, "dismiss"));
  menu.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowUp", bubbles: true}));
  menu.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowUp", bubbles: true}));
  expect(document.activeElement).toBe(menuItem(root, "hideBar"));
  menu.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
  expect(menu.hidden).toBe(true);
  expect(document.activeElement).toBe(toggle);
});

it("renders nothing when there is nothing actionable or the bar is off", () => {
  expect(mount(formed, {}, "accounts").root.children.length).toBeGreaterThan(0); // import suggestion
  document.body.replaceChildren();
  const complete = {...formed, transactions: 3, statements: 1, latest: new Date().toISOString().slice(0, 10)};
  expect(mount(complete).root.children).toHaveLength(0);
  expect(mount(facts, {enabled: false}).root.children).toHaveLength(0);
  expect(mount(facts, {account: {status: "dismissed"}}).root.children).toHaveLength(0);
});

it("keeps the assistant page's question box and lists up to three actions with explicit labels", () => {
  const {root} = mount({...formed, transactions:5, statements:1, unclassified:4, duplicates:2}, {}, "assistant");
  expect(root.querySelector("form input")).toBeTruthy();
  expect(root.querySelector("h2")!.textContent).toBe(en.next);
  const labels = [...root.querySelectorAll(".bw-heading-actions .bw-button")].map(b => b.textContent);
  expect(labels).toEqual(["Resolve duplicates", "Review uncategorized"]);
});
