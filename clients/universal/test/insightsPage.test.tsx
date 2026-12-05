// @vitest-environment jsdom
// AI Insight 2.0 (spec §6, §7): the unified Financial Intelligence Center opens Ask Billie by default
// on entry, and offers a genuinely personalized suggestion (Finance::InsightSuggestion, server-side,
// never an independent AI call) as the floating panel's own compose-box placeholder — gray hint text,
// never auto-submitted, never the actual value, so it can never overwrite anything the person typed.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import initSqlJs from "sql.js";
import { fixtureBytes, migrate } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { resetInsightSuggestionCache } from "../src/services/insightSuggestion";

const files = new Map<string, ReturnType<typeof sqljsDriver>>();
vi.mock("../src/services/platform", async () => {
  const SQL = await initSqlJs();
  return {
    isTauri: () => false,
    openDatabase: async (file = "billieweather.db") => {
      if (!files.has(file)) {
        const db = new SQL.Database();
        migrate(db);
        db.run("INSERT INTO settings (key, value) VALUES ('owner_account_id', 'id:12345678-1234-4123-8123-1234567890fe')");
        db.run("INSERT INTO settings (key, value) VALUES ('database_name', 'Library book')");
        const driver = sqljsDriver(db);
        const [{ FinanceStore }, { importFile }] = await Promise.all([import("../src/services/store"), import("../src/services/importFile")]);
        await importFile(new FinanceStore(driver), fixtureBytes("basic-amount.csv"), "basic-amount.csv", "USD");
        files.set(file, driver);
      }
      return { driver: files.get(file)!, persistent: true };
    },
    deviceName: async () => "Mac",
    deviceIdentity: async () => null,
    saveFile: async () => true,
    listSnapshots: async () => [],
  };
});

const { default: App } = await import("../src/App");

function mockAccount(suggestion: string | null = "I have 3 uncategorized transactions — can you help me sort them out?") {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/account")) {
      return new Response(JSON.stringify({ account: { email: "library@example.com", nickname: null, locale: "en", time_zone: null, usage_region: "US", registered_at: null, badges: [], owner_id: "12345678-1234-4123-8123-1234567890fe" } }), { status: 200 });
    }
    if (url.includes("/insights/suggestion")) {
      return suggestion === null ? new Response(JSON.stringify({ suggestion: null }), { status: 200 }) : new Response(JSON.stringify({ suggestion }), { status: 200 });
    }
    if (url.includes("/api/client/v1/insights?")) {
      return new Response(JSON.stringify({ cards: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ currency: null, version: "0", statement_count: 0, transaction_count: 0, statements: [], transactions: [], next_after_id: null, rules: [], categories: [] }), { status: 200 });
  });
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); files.clear(); resetInsightSuggestionCache(); sessionStorage.setItem("billie.token", "tok"); localStorage.setItem("billie.locale", "en"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// Not screen.findByRole("navigation"): the Financial Intelligence Center's own "Insights views" tabs
// are a second <nav> landmark while on that page, which makes a bare role query ambiguous. #bw-nav is
// the app shell's one sidebar (App.tsx), regardless of which page is showing.
const sidebar = async () => within(await waitFor(() => {
  const nav = document.getElementById("bw-nav");
  if (!nav) throw new Error("sidebar not mounted yet");
  return nav;
}));
const click = async (element: HTMLElement) => act(async () => { fireEvent.click(element); });
const launcher = () => document.querySelector(".abw-launcher") as HTMLElement;
const composeBox = () => document.querySelector("#abw-question") as HTMLTextAreaElement;

it("opens Ask Billie by default on entering AI Insight", async () => {
  mockAccount();
  render(<App />);
  await waitFor(() => expect(launcher().getAttribute("aria-expanded")).toBe("false"));
  await click((await sidebar()).getByRole("button", { name: "AI Insight" }));
  await screen.findByRole("heading", { name: "AI Insight", level: 1 });
  await waitFor(() => expect(launcher().getAttribute("aria-expanded")).toBe("true"));
});

it("does not fight back open after the person dismisses it during the same visit", async () => {
  mockAccount();
  render(<App />);
  await click((await sidebar()).getByRole("button", { name: "AI Insight" }));
  await waitFor(() => expect(launcher().getAttribute("aria-expanded")).toBe("true"));
  await click(screen.getByRole("button", { name: "Minimize" }));
  expect(launcher().getAttribute("aria-expanded")).toBe("false");
  // Switching tabs inside the same AI Insight visit must not reopen it.
  await click(screen.getByRole("button", { name: "History" }));
  expect(launcher().getAttribute("aria-expanded")).toBe("false");
});

it("shows the personalized suggestion as the floating panel's own placeholder, never a second chat UI", async () => {
  mockAccount("I have 3 uncategorized transactions — can you help me sort them out?");
  render(<App />);
  await click((await sidebar()).getByRole("button", { name: "AI Insight" }));
  await waitFor(() => expect(composeBox().getAttribute("placeholder")).toBe("I have 3 uncategorized transactions — can you help me sort them out?"));
  // Never pre-filled as the actual value: always empty, always editable, never overwriting anything typed.
  expect(composeBox().value).toBe("");
  fireEvent.change(composeBox(), { target: { value: "My own question" } });
  expect(composeBox().value).toBe("My own question");
  expect(composeBox().getAttribute("placeholder")).toBe("I have 3 uncategorized transactions — can you help me sort them out?");
});

it("falls back to the default placeholder when the server has no personalized signal yet", async () => {
  mockAccount(null);
  render(<App />);
  await click((await sidebar()).getByRole("button", { name: "AI Insight" }));
  await waitFor(() => expect(launcher().getAttribute("aria-expanded")).toBe("true"));
  expect(composeBox().getAttribute("placeholder")).toBe("Ask a question…");
});

it("clears AI Insight's placeholder once the person leaves the page", async () => {
  mockAccount("I have 3 uncategorized transactions — can you help me sort them out?");
  render(<App />);
  await click((await sidebar()).getByRole("button", { name: "AI Insight" }));
  await waitFor(() => expect(composeBox().getAttribute("placeholder")).toBe("I have 3 uncategorized transactions — can you help me sort them out?"));
  await click((await sidebar()).getByRole("button", { name: "Financial Overview" }));
  expect(composeBox().getAttribute("placeholder")).toBe("Ask a question…");
});
