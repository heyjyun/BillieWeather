// @vitest-environment jsdom
// Sidebar categories and display modes (2026-12-02) through the real app shell, synthetic data only:
// Grouped is the default with small category headings, Flat removes the headings without removing or
// reordering entries, the choice is a device setting under Settings › Appearance that applies at once and
// survives a restart, category checkboxes (checked / mixed / unchecked) show or hide a whole category,
// Settings stays fixed and last, Tax is an independent category, and the shared category cases replay
// exactly as on the website (test/models/finance/module_catalog_test.rb).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import initSqlJs from "sql.js";
import {
  arrangeCategories, MODULES, moveCategory, moveModuleInCategory, normalizeDisplayMode, normalizePreferences, PLANNED_MODULE_IDS, sidebarCategories, sidebarModules, type Surface,
} from "@billie/shared-types";
import { fixtureBytes, migrate } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";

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
        db.run("INSERT INTO settings (key, value) VALUES ('database_name', 'Layout book')");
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

const FIXTURE = JSON.parse(readFileSync(join(__dirname, "../../../packages/shared-types/fixtures/module-preference-cases.json"), "utf8")) as {
  category_cases: Array<{ name: string; surface: Surface; preferences: unknown; categories: Array<[string, string[]]> }>;
  move_category_cases: Array<{ name: string; order: string[]; category: string; index: number; result: string[] }>;
};

function mockAccount(region = "US") {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => String(input).endsWith("/account")
    ? new Response(JSON.stringify({ account: { email: "layout@example.com", nickname: null, locale: "en", time_zone: null, usage_region: region, registered_at: null, badges: [], owner_id: "12345678-1234-4123-8123-1234567890fe" } }), { status: 200 })
    : new Response(JSON.stringify({ currency: null, version: "0", statement_count: 0, transaction_count: 0, statements: [], transactions: [], next_after_id: null, rules: [], categories: [] }), { status: 200 }));
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); files.clear(); sessionStorage.setItem("billie.token", "tok"); localStorage.setItem("billie.locale", "en"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const click = async (element: HTMLElement) => act(async () => { fireEvent.click(element); });
const nav = () => document.getElementById("bw-nav")!;
const headings = () => [...nav().querySelectorAll(".bw-nav-group-title")].map((node) => node.textContent);
const entries = () => [...nav().querySelectorAll<HTMLElement>("#module-nav [data-module]")].map((node) => node.dataset.module);
const fingerprint = async () => JSON.stringify(await files.get("billieweather.db")!.select("SELECT * FROM transactions ORDER BY id"));

async function openSettings(tab: string) {
  await click(within(await screen.findByRole("navigation")).getByRole("button", { name: "Settings" }));
  await click(await screen.findByRole("tab", { name: tab }, { timeout: 5000 }));
}

describe("shared category rules", () => {
  it.each(FIXTURE.category_cases.map((example) => [example.name, example] as const))("shared case: %s", (_name, example) => {
    const preferences = normalizePreferences(example.preferences);
    const groups = sidebarCategories(preferences, example.surface);
    expect(groups.map((group) => [group.id, group.modules.map((module) => module.id)])).toEqual(example.categories);
    // Flat is the same list without headings.
    expect(sidebarModules(preferences, example.surface)).toEqual(groups.flatMap((group) => group.modules));
  });

  it.each(FIXTURE.move_category_cases.map((example) => [example.name, example] as const))("shared move: %s", (_name, example) => {
    expect(moveCategory(example.order, example.category, example.index)).toEqual(example.result);
  });

  it("moves a feature only inside its category, and keeps features outside the moved set in their slots", () => {
    const order = moveModuleInCategory([], "budgets", 0);
    expect(arrangeCategories(order).find((group) => group.id === "financial")!.modules.map((module) => module.id))
      .toEqual(["budgets", "transactions", "accounts", "fixed_assets", "categories", "recurring"]);
    // Counted among the app's entries only: Fixed Assets (website-only) keeps its slot.
    const app = moveModuleInCategory([], "categories", 0, ["transactions", "accounts", "categories", "budgets", "recurring"]);
    expect(arrangeCategories(app).find((group) => group.id === "financial")!.modules.map((module) => module.id))
      .toEqual(["categories", "transactions", "fixed_assets", "accounts", "budgets", "recurring"]);
    expect(moveModuleInCategory([], "nope", 0)).toEqual(arrangeCategories([]).flatMap((group) => group.modules.map((module) => module.id)));
  });

  it("Grouped is the default display mode; only an explicit 'flat' is Flat", () => {
    for (const value of [undefined, null, "", "grouped", "FLAT", 1, {}]) expect(normalizeDisplayMode(value)).toBe("grouped");
    expect(normalizeDisplayMode("flat")).toBe("flat");
  });

  it("Tax is an independent category; its planned modules are reserved, never listed", () => {
    expect(MODULES.find((module) => module.id === "tax_preparation")).toMatchObject({ group: "tax", defaultSidebarVisible: false });
    expect(MODULES.filter((module) => module.group === "ai_assistant")).toEqual([]);
    expect(PLANNED_MODULE_IDS.tax).toHaveLength(7);
    for (const id of PLANNED_MODULE_IDS.tax) expect(MODULES.some((module) => module.id === id), id).toBe(false);
    expect(MODULES.filter((module) => module.defaultSidebarVisible).map((module) => module.id)).toEqual(["overview", "ai_assistant"]);
  });
});

describe("the app sidebar", () => {
  it("is Grouped by default: small headings above their entries, empty categories left out, Settings fixed last", async () => {
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    await waitFor(() => expect(entries()).toEqual(["overview", "ai_assistant"]));
    expect(headings()).toEqual(["Overview & Intelligence"]);
    const group = nav().querySelector<HTMLElement>('[data-nav-group="intelligence"] > ul')!;
    expect(group.getAttribute("role")).toBe("group");
    expect(group.getAttribute("aria-labelledby")).toBe("nav-group-intelligence");
    // Headings are labels, not buttons: only the entries and Settings are navigation targets.
    expect(within(nav()).queryByRole("button", { name: "Overview & Intelligence" })).toBeNull();
    const settings = within(nav()).getByRole("button", { name: "Settings" });
    expect(settings.closest("#module-nav")).toBeNull();
    expect(settings.closest(".bw-system-nav")).toBeTruthy();
  });

  it("switches to Flat at once from Settings › Appearance, keeps entries and order, and restores the categories when switched back", async () => {
    mockAccount();
    const view = render(<App />);
    await screen.findByRole("navigation");
    await openSettings("Features & Sidebar");
    await click(await screen.findByRole("switch", { name: "Show Reports in the sidebar" }));
    await click(screen.getByRole("button", { name: "Move the Analysis & Forecast category up" }));
    const before = entries();
    expect(before).toEqual(["overview", "ai_assistant", "reports"]);
    expect(headings()).toEqual(["Overview & Intelligence", "Analysis & Forecast"]);
    const order = localStorage.getItem("billie.modules.v1:id:12345678-1234-4123-8123-1234567890fe");

    await openSettings("Appearance & Interface");
    const layout = within(await screen.findByRole("group", { name: "Sidebar layout" }));
    expect(layout.getByRole("radio", { name: /Grouped/ })).toHaveProperty("checked", true);
    await click(layout.getByRole("radio", { name: /Flat/ }));
    expect(headings()).toEqual([]);
    expect(entries()).toEqual(before);
    expect(localStorage.getItem("billie.sidebarLayout")).toBe("flat");
    // The display mode never touches visibility, categories or order.
    expect(localStorage.getItem("billie.modules.v1:id:12345678-1234-4123-8123-1234567890fe")).toBe(order);

    // A restart keeps Flat.
    view.unmount();
    render(<App />);
    await screen.findByRole("navigation");
    await waitFor(() => expect(entries()).toEqual(before));
    expect(headings()).toEqual([]);
    await openSettings("Appearance & Interface");
    await click(within(await screen.findByRole("group", { name: "Sidebar layout" })).getByRole("radio", { name: /Grouped/ }));
    expect(headings()).toEqual(["Overview & Intelligence", "Analysis & Forecast"]);
    expect(localStorage.getItem("billie.sidebarLayout")).toBeNull();
  });

  it("a category checkbox is checked, mixed or unchecked, shows or hides the whole category, and never changes records", async () => {
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    const before = await fingerprint();
    await openSettings("Features & Sidebar");
    const box = (name: string) => screen.getByRole("checkbox", { name: `Show all of ${name} in the sidebar` });
    await waitFor(() => expect(box("Overview & Intelligence").getAttribute("aria-checked")).toBe("true"));
    expect(box("Financial Management").getAttribute("aria-checked")).toBe("false");
    await click(screen.getByRole("switch", { name: "Show Budget in the sidebar" }));
    expect(box("Financial Management").getAttribute("aria-checked")).toBe("mixed");
    await click(box("Financial Management"));
    expect(box("Financial Management").getAttribute("aria-checked")).toBe("true");
    // Fixed Assets is website-only: the app's checkbox covers the app's features.
    expect(entries()).toEqual(["overview", "ai_assistant", "transactions", "accounts", "categories", "budgets", "recurring"]);
    await click(box("Overview & Intelligence"));
    expect(entries()).toEqual(["transactions", "accounts", "categories", "budgets", "recurring"]);
    expect(headings()).toEqual(["Financial Management"]);
    await click(box("Financial Management"));
    expect(entries()).toEqual([]);
    expect(within(nav()).getByRole("button", { name: "Settings" })).toBeTruthy();
    expect(await fingerprint()).toEqual(before);
  });

  it("lists Tax as its own category for every region, opened on the website from the app", async () => {
    for (const region of ["US", "JP", "BR"]) {
      mockAccount(region);
      render(<App />);
      await screen.findByRole("navigation");
      await openSettings("Features & Sidebar");
      const tax = await waitFor(() => document.querySelector<HTMLElement>('[data-module-group="tax"] [data-module="tax_preparation"]')!);
      expect(tax.dataset.availability, region).toBe("unsupported");
      expect(within(tax).getByRole("button", { name: /Open on the website/ })).toBeTruthy();
      // The app cannot show it, so the app sidebar never gets an empty Tax heading.
      expect(nav().querySelector('[data-nav-group="tax"]')).toBeNull();
      cleanup();
      vi.restoreAllMocks();
      localStorage.clear();
      localStorage.setItem("billie.locale", "en");
    }
  });
});
