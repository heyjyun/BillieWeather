// @vitest-environment jsdom
// Resizable, collapsible, hideable sidebar (2026-12-02): three device-local display modes (Expanded,
// resizable 200-420px default 256; Compact/"Icons Only"; Hidden, with a restore button in the header),
// applied at once from Settings › Appearance › Sidebar Appearance, surviving a restart, and never touching
// Feature Library visibility, categories or order (that is a separate, synchronized preference).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import initSqlJs from "sql.js";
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
        db.run("INSERT INTO settings (key, value) VALUES ('database_name', 'Resize book')");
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

function mockAccount() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => String(input).endsWith("/account")
    ? new Response(JSON.stringify({ account: { email: "resize@example.com", nickname: null, locale: "en", time_zone: null, usage_region: "US", registered_at: null, badges: [], owner_id: "12345678-1234-4123-8123-1234567890fe" } }), { status: 200 })
    : new Response(JSON.stringify({ currency: null, version: "0", statement_count: 0, transaction_count: 0, statements: [], transactions: [], next_after_id: null, rules: [], categories: [] }), { status: 200 }));
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); files.clear(); sessionStorage.setItem("billie.token", "tok"); localStorage.setItem("billie.locale", "en"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const click = async (element: HTMLElement) => act(async () => { fireEvent.click(element); });
const app = () => document.querySelector(".bw-app")!;
const nav = () => document.getElementById("bw-nav")!;

async function openSidebarAppearance() {
  await click(within(await screen.findByRole("navigation")).getByRole("button", { name: "Settings" }));
  await click(await screen.findByRole("tab", { name: "Appearance & Interface" }, { timeout: 5000 }));
  return within(await screen.findByRole("radiogroup", { name: "Sidebar mode" }));
}

describe("sidebar display modes", () => {
  it("is Expanded by default, resizable, with the toggle, hide and resize controls present", async () => {
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    expect(app().className).not.toMatch(/is-collapsed|is-hidden/);
    expect(nav().querySelector(".bw-nav-resize")).toBeTruthy();
    expect(within(nav()).getByRole("button", { name: "Hide sidebar" })).toBeTruthy();
  });

  it("switches to Icons Only and Hidden at once from Settings, and back, without touching Feature Library order", async () => {
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    const orderKey = "billie.modules.v1:id:12345678-1234-4123-8123-1234567890fe";
    const before = localStorage.getItem(orderKey);

    const modes = await openSidebarAppearance();
    await click(modes.getByRole("radio", { name: "Icons Only" }));
    expect(app().className).toMatch(/is-collapsed/);
    expect(nav().querySelector(".bw-nav-resize")).toBeNull(); // resizing only applies to Expanded

    await click(modes.getByRole("radio", { name: "Hidden" }));
    await waitFor(() => expect(app().className).toMatch(/is-hidden/));
    expect(localStorage.getItem(orderKey)).toBe(before);

    await click(modes.getByRole("radio", { name: "Expanded" }));
    expect(app().className).not.toMatch(/is-collapsed|is-hidden/);
  });

  it("shows a restore button in the header while Hidden, which brings back the last Expanded/Icons Only mode", async () => {
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    const modes = await openSidebarAppearance();
    await click(modes.getByRole("radio", { name: "Icons Only" }));
    await click(modes.getByRole("radio", { name: "Hidden" }));
    await waitFor(() => expect(app().className).toMatch(/is-hidden/));
    const restore = await screen.findByRole("button", { name: "Show sidebar" });
    await click(restore);
    expect(app().className).toMatch(/is-collapsed/); // the mode saved just before Hidden, not Expanded
    expect(screen.queryByRole("button", { name: "Show sidebar" })).toBeNull();
  });

  it("Cmd/Ctrl+B toggles Expanded/Icons Only and Cmd/Ctrl+Shift+B toggles Hidden, but never while typing", async () => {
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    await act(async () => { fireEvent.keyDown(window, { key: "b", ctrlKey: true }); });
    expect(app().className).toMatch(/is-collapsed/);
    await act(async () => { fireEvent.keyDown(window, { key: "b", ctrlKey: true, shiftKey: true }); });
    await waitFor(() => expect(app().className).toMatch(/is-hidden/));
    await act(async () => { fireEvent.keyDown(window, { key: "b", ctrlKey: true, shiftKey: true }); });
    expect(app().className).toMatch(/is-collapsed/);

    const nickname = (await screen.findByLabelText(/Nickname|Preferred name/)) as HTMLInputElement | null;
    if (nickname) {
      const before = app().className;
      await act(async () => { fireEvent.keyDown(nickname, { key: "b", ctrlKey: true }); });
      expect(app().className).toBe(before); // guarded: focus was in a text field
    }
  });

  it("restores Expanded at the default width and leaves Feature Library preferences alone (Reset Sidebar Layout)", async () => {
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    const orderKey = "billie.modules.v1:id:12345678-1234-4123-8123-1234567890fe";
    const before = localStorage.getItem(orderKey);
    const modes = await openSidebarAppearance();
    await click(modes.getByRole("radio", { name: "Icons Only" }));
    await click(screen.getByRole("button", { name: "Reset Sidebar Layout" }));
    expect(app().className).not.toMatch(/is-collapsed|is-hidden/);
    expect(localStorage.getItem("billie.sidebar.mode")).toBeNull();
    expect(localStorage.getItem("billie.sidebar.width")).toBeNull();
    expect(localStorage.getItem(orderKey)).toBe(before);
  });

  it("survives a restart (device-local, not synchronized)", async () => {
    mockAccount();
    const view = render(<App />);
    await screen.findByRole("navigation");
    const modes = await openSidebarAppearance();
    await click(modes.getByRole("radio", { name: "Icons Only" }));
    view.unmount();

    render(<App />);
    await screen.findByRole("navigation");
    expect(app().className).toMatch(/is-collapsed/);
  });

  it("migrates the old boolean key (billie.sidebar=collapsed) to Icons Only, once, without an explicit mode", async () => {
    localStorage.setItem("billie.sidebar", "collapsed");
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    expect(app().className).toMatch(/is-collapsed/);
  });

  it("the resize handle is an accessible separator with the 200-420 range, hidden in Icons Only/Hidden", async () => {
    mockAccount();
    render(<App />);
    await screen.findByRole("navigation");
    const handle = nav().querySelector(".bw-nav-resize")!;
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuemin")).toBe("200");
    expect(handle.getAttribute("aria-valuemax")).toBe("420");
    expect(Number(handle.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(200);
    // Keyboard resize (no pointer events needed in jsdom): End sets it to the maximum, Home to the minimum.
    await act(async () => { fireEvent.keyDown(handle, { key: "End" }); });
    expect(localStorage.getItem("billie.sidebar.width")).toBe("420");
    await act(async () => { fireEvent.keyDown(handle, { key: "Home" }); });
    expect(localStorage.getItem("billie.sidebar.width")).toBe("200");
    // Double-click restores the default.
    await act(async () => { fireEvent.doubleClick(handle); });
    expect(localStorage.getItem("billie.sidebar.width")).toBe("256");
  });
});
