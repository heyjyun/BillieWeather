// @vitest-environment jsdom
// The Settings Center in the apps: every registry section has a renderer, tabs are a keyboard tablist,
// old Settings parts land on their new tab. The app no longer uses the server AI Connections switch
// (hooks/useAiFeature.tsx); the Mac Dev App's device-local switch is tested in aiDevConnections.test.tsx.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SETTINGS_CATEGORIES, SETTINGS_SECTION_DEFINITIONS } from "@billie/shared-types";
import { I18nProvider } from "../src/i18n";
import { categoryForPart, RETIRED_SECTIONS, SECTION_RENDERERS, visibleSections } from "../src/settings/registry";

vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => ({ rules: [], statements: [], transactions: [], store: {}, refresh: vi.fn(), persistent: false }) }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, offline: true, getToken: () => null, savePreferences: vi.fn(), signOut: vi.fn(), signOutOthers: vi.fn() }) }));

afterEach(() => { cleanup(); localStorage.clear(); });

describe("Settings Center registry in the app", () => {
  it("renders every app section of the shared registry and nothing else but retired ids", () => {
    const appSections = SETTINGS_SECTION_DEFINITIONS.filter((section) => section.surfaces.includes("app")).map((section) => section.id).sort();
    for (const id of appSections) expect(SECTION_RENDERERS[id], id).toBeDefined();
    expect(Object.keys(SECTION_RENDERERS).filter((id) => !appSections.includes(id)).every((id) => RETIRED_SECTIONS.includes(id))).toBe(true);
  });

  it("a public build renders nothing for the retired AI Connections switch and adds no developer section", () => {
    expect(visibleSections("features", true).map((section) => section.id)).not.toContain("optional_features");
    expect(visibleSections("features", true).map((section) => section.id)).not.toContain("developer_ai");
  });

  it("sends old Settings parts to their new tab", () => {
    expect(categoryForPart("account")).toBe("account");
    expect(categoryForPart("ai")).toBe("features");
    expect(categoryForPart("database")).toBe("data");
    expect(categoryForPart("sync")).toBe("data");
    expect(categoryForPart("rules")).toBe("transactions");
    expect(categoryForPart("settings-currency")).toBe("transactions");
    expect(categoryForPart("settings-language")).toBe("language");
    expect(categoryForPart(null)).toBe("features");
    expect(categoryForPart("anything-else")).toBe("features");
  });

  it("is a tablist: arrows, Home and End move between the seven tabs and show one tab's sections", async () => {
    const { Settings } = await import("../src/pages/Settings");
    render(<I18nProvider initial="zh-CN"><Settings /></I18nProvider>);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["功能库与侧边栏", "交易与分类规则", "外观与界面", "账户设置", "数据管理", "隐私与权限", "语言"]);
    expect(screen.getByRole("heading", { name: "设置与隐私", level: 1 })).toBeTruthy();
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toHaveLength(1);
    fireEvent.keyDown(tabs[0], { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("语言");
    expect(document.activeElement?.textContent).toBe("语言");
    expect(document.getElementById("settings-language")).toBeTruthy();
    expect(document.getElementById("settings-appearance")).toBeNull();
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "Home" });
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("功能库与侧边栏");
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
    expect(screen.getByRole("tabpanel").dataset.settingsCategory).toBe("appearance");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe("settings-tab-appearance");
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "End" });
    expect(screen.getByRole("tab", { selected: true }).dataset.settingsCategory).toBe(SETTINGS_CATEGORIES.at(-1)!.id);
  });

  it("puts each tab in the app's history, so Back returns to the previous tab", async () => {
    const { Settings } = await import("../src/pages/Settings");
    const go = vi.fn();
    render(<I18nProvider initial="en"><Settings go={go} openModule={() => {}} focus="privacy" /></I18nProvider>);
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Privacy & Permissions");
    fireEvent.click(screen.getByRole("tab", { name: "Language" }));
    expect(go).toHaveBeenCalledWith("settings", "language");
  });
});
