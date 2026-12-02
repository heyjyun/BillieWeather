// @vitest-environment jsdom
// Appearance preferences (theme, sidebar mode/width) stay on this device: they change <html data-theme>
// and localStorage only, never the account or the network.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../src/i18n";
import {
  applyTheme, resetSidebarLayout, savedSidebarMode, savedSidebarWidth, savedTheme, saveSidebarMode, saveSidebarWidth, setTheme,
  SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN,
} from "../src/services/theme";

const savePreferences = vi.fn();
vi.mock("../src/hooks/useAccount", () => ({
  useAccount: () => ({ account: { email: "a@example.com", nickname: "", usageRegion: "US", registeredAt: null }, offline: false, signOut: vi.fn(), savePreferences }),
}));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => ({ store: {}, refresh: vi.fn(), rules: [] }) }));
const { Settings } = await import("../src/pages/Settings");

beforeEach(() => { localStorage.clear(); document.documentElement.removeAttribute("data-theme"); });
afterEach(cleanup);

describe("theme preference", () => {
  it("defaults to the system theme and ignores unknown stored values", () => {
    expect(savedTheme()).toBe("system");
    localStorage.setItem("billie.theme", "neon");
    expect(savedTheme()).toBe("system");
    applyTheme(savedTheme());
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("forces light or dark and returns to the system setting", () => {
    setTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("billie.theme")).toBe("dark");
    setTheme("system");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(localStorage.getItem("billie.theme")).toBeNull();
  });

  it("is chosen in Settings (Traditional Chinese) without saving anything to the account or network", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<I18nProvider initial="zh-TW"><Settings focus="appearance" /></I18nProvider>);
    const group = screen.getByRole("radiogroup", { name: "主題" });
    expect(screen.getByRole("radio", { name: "跟隨系統" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "深色" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("radio", { name: "深色" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "淺色" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(group).toBeTruthy();
    expect(savePreferences).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("sidebar preference", () => {
  it("defaults to Expanded and remembers Compact/Hidden on this device", () => {
    expect(savedSidebarMode()).toBe("expanded");
    saveSidebarMode("compact");
    expect(savedSidebarMode()).toBe("compact");
    saveSidebarMode("hidden");
    expect(savedSidebarMode()).toBe("hidden");
    saveSidebarMode("expanded");
    expect(localStorage.getItem("billie.sidebar.mode")).toBe("expanded");
  });

  it("reads the old boolean key once, as Compact, without ever writing it again", () => {
    localStorage.setItem("billie.sidebar", "collapsed");
    expect(savedSidebarMode()).toBe("compact");
    saveSidebarMode("expanded");
    expect(localStorage.getItem("billie.sidebar")).toBeNull();
  });

  it("clamps a saved width to the 200-420 range and defaults to 256", () => {
    expect(savedSidebarWidth()).toBe(SIDEBAR_WIDTH_DEFAULT);
    saveSidebarWidth(600);
    expect(savedSidebarWidth()).toBe(SIDEBAR_WIDTH_MAX);
    saveSidebarWidth(10);
    expect(savedSidebarWidth()).toBe(SIDEBAR_WIDTH_MIN);
    saveSidebarWidth(300);
    expect(savedSidebarWidth()).toBe(300);
  });

  it("Reset Sidebar Layout restores Expanded at the default width, without touching Feature Library keys", () => {
    localStorage.setItem("billie.sidebarOrder", "custom-order-not-touched");
    saveSidebarMode("compact");
    saveSidebarWidth(400);
    resetSidebarLayout();
    expect(savedSidebarMode()).toBe("expanded");
    expect(savedSidebarWidth()).toBe(SIDEBAR_WIDTH_DEFAULT);
    expect(localStorage.getItem("billie.sidebarOrder")).toBe("custom-order-not-touched");
  });
});
