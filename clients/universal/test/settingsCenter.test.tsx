// @vitest-environment jsdom
// The Settings Center in the apps: every registry section has a renderer, tabs are a keyboard tablist,
// old Settings parts land on their new tab, and the AI Connections switch provider (cache, offline, stale).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SETTINGS_CATEGORIES, SETTINGS_SECTION_DEFINITIONS } from "@billie/shared-types";
import { I18nProvider } from "../src/i18n";
import { categoryForPart, SECTION_RENDERERS } from "../src/settings/registry";
import { AiFeatureProvider, aiFeatureCacheKey, useAiFeature } from "../src/hooks/useAiFeature";
import type { AiStatus } from "../src/services/aiStatus";

vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => ({ rules: [], statements: [], transactions: [], store: {}, refresh: vi.fn(), persistent: false }) }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, offline: true, getToken: () => null, savePreferences: vi.fn(), signOut: vi.fn(), signOutOthers: vi.fn() }) }));

afterEach(() => { cleanup(); localStorage.clear(); });

describe("Settings Center registry in the app", () => {
  it("renders every app section of the shared registry and nothing else", () => {
    const appSections = SETTINGS_SECTION_DEFINITIONS.filter((section) => section.surfaces.includes("app")).map((section) => section.id).sort();
    expect(Object.keys(SECTION_RENDERERS).sort()).toEqual(appSections);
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

const status = (feature: AiStatus["feature"]): AiStatus => ({
  managed: { configured: true, plan_name: "Free" }, providers: [], connections: [], feature, usage: { tokens: 0, requests: 0 },
  preferences: { local_only: false, managed_ai_enabled: true, allow_cloud: true, agent_read_only: false, response_locale: null },
});

function Probe() {
  const ai = useAiFeature();
  return <><output data-testid="state">{`${ai.enabled}:${ai.status}`}</output><button type="button" onClick={() => void ai.setEnabled(!ai.enabled)}>flip</button></>;
}

describe("AI Connections switch provider", () => {
  it("reads the account's switch, caches it for offline, and writes with the revision it saw", async () => {
    const load = vi.fn(async () => status({ enabled: false, explicit: false, revision: 0, changedAt: null }));
    const write = vi.fn(async () => ({ ok: true as const, feature: { enabled: true, explicit: true, revision: 1, changedAt: "2026-11-29T21:00:00.000Z" } }));
    render(<AiFeatureProvider accountId="acct" getToken={() => "tok"} offline={false} load={load} write={write}><Probe /></AiFeatureProvider>);
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("false:ready"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "flip" })); });
    expect(write).toHaveBeenCalledWith("tok", true, 0);
    expect(screen.getByTestId("state").textContent).toBe("true:ready");
    expect(JSON.parse(localStorage.getItem(aiFeatureCacheKey("acct"))!)).toMatchObject({ enabled: true, revision: 1 });
    expect(localStorage.getItem(aiFeatureCacheKey("acct"))).not.toMatch(/tok|key|secret/i);
  });

  it("offline, shows the last known state and refuses to change it", async () => {
    localStorage.setItem(aiFeatureCacheKey("acct"), JSON.stringify({ enabled: true, explicit: true, revision: 3, changedAt: null }));
    const write = vi.fn();
    render(<AiFeatureProvider accountId="acct" getToken={() => "tok"} offline load={vi.fn()} write={write}><Probe /></AiFeatureProvider>);
    expect(screen.getByTestId("state").textContent).toBe("true:offline");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "flip" })); });
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByTestId("state").textContent).toBe("true:offline");
  });

  it("a stale write shows the newer state from the server; an older answer never replaces a newer one", async () => {
    const load = vi.fn().mockResolvedValueOnce(status({ enabled: false, explicit: true, revision: 4, changedAt: null }))
      .mockResolvedValue(status({ enabled: false, explicit: true, revision: 2, changedAt: null }));
    const write = vi.fn(async () => ({ ok: false as const, reason: "stale" as const, feature: { enabled: true, explicit: true, revision: 6, changedAt: null } }));
    render(<AiFeatureProvider accountId="acct" getToken={() => "tok"} offline={false} load={load} write={write}><Probe /></AiFeatureProvider>);
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("false:ready"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "flip" })); });
    expect(screen.getByTestId("state").textContent).toBe("true:stale");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByTestId("state").textContent.startsWith("true")).toBe(true);
  });

  it("an older website without the switch is reported, not guessed", async () => {
    render(<AiFeatureProvider accountId="acct" getToken={() => "tok"} offline={false} load={vi.fn(async () => status(null))}><Probe /></AiFeatureProvider>);
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("false:unsupported"));
  });
});
