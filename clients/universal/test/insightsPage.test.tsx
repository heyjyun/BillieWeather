// @vitest-environment jsdom
// AI Insight 2.0 (spec §6, §7): the unified Financial Intelligence Center opens Ask Billie by default
// on entry, and offers a genuinely personalized suggestion (Finance::InsightSuggestion, server-side,
// never an independent AI call) as the chat's placeholder — shown as a gray placeholder/banner, never
// auto-submitted and never overwriting anything the person typed.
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

const sidebar = async () => within(await screen.findByRole("navigation"));
const click = async (element: HTMLElement) => act(async () => { fireEvent.click(element); });
// The floating launcher's accessible name ("Ask Billie") collides with the suggestion banner's own
// link of the same name, so it is found by its distinct class instead of a role query.
const launcher = () => document.querySelector(".abw-launcher") as HTMLElement;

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

it("shows the personalized suggestion as a banner with a link into Ask Billie, never auto-submitted", async () => {
  mockAccount("I have 3 uncategorized transactions — can you help me sort them out?");
  render(<App />);
  await click((await sidebar()).getByRole("button", { name: "AI Insight" }));
  const text = await screen.findByText("I have 3 uncategorized transactions — can you help me sort them out?");
  const banner = text.closest(".fic-suggestion") as HTMLElement;
  expect(banner).toBeTruthy();
  // It is a link into the real Ask Billie panel, not a second chat implementation.
  expect(within(banner).getByRole("button", { name: "Ask Billie" })).toBeTruthy();
});

it("shows no suggestion banner when the server has no personalized signal yet", async () => {
  mockAccount(null);
  render(<App />);
  await click((await sidebar()).getByRole("button", { name: "AI Insight" }));
  await screen.findByRole("heading", { name: "AI Insight", level: 1 });
  await waitFor(() => expect(launcher().getAttribute("aria-expanded")).toBe("true"));
  expect(document.querySelector(".fic-suggestion")).toBeNull();
});
