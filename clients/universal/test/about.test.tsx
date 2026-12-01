// @vitest-environment jsdom
// About BillieWeather (src/settings/AboutSection.tsx): labels from the shared registry, values from the build and
// the server, developer diagnostics only when the server sends them. Native shell and server are mocked.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ABOUT_LABELS, SETTINGS_SECTION_DEFINITIONS } from "@billie/shared-types";
import { I18nProvider } from "../src/i18n";

const about = vi.hoisted(() => ({ build: null as unknown, server: null as unknown }));
vi.mock("../src/services/about", async (original) => ({
  ...(await original<typeof import("../src/services/about")>()),
  appBuild: vi.fn(async () => about.build),
  serverRelease: vi.fn(async () => { if (!about.server) throw new Error("offline"); return about.server; }),
}));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => ({ lastChecked: null }) }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ status: "signed_in", getToken: () => "synthetic-token" }) }));

const { AboutSection } = await import("../src/settings/AboutSection");
const { compatible } = await import("../src/services/about");
afterEach(() => { cleanup(); vi.clearAllMocks(); about.build = null; about.server = null; });

const show = () => render(<I18nProvider><AboutSection /></I18nProvider>);
const server = { version: "0.9.0", revision: "6812bd00b0f01bdcce4579ac263601fedacd2d02", environment: "development",
  api_contract: "client/v1", feature_catalog: 5, settings_registry: 1 };

it("is a section of Account Settings on the website and in the apps, labelled in every locale", () => {
  expect(SETTINGS_SECTION_DEFINITIONS.find((section) => section.id === "about")).toMatchObject({ category: "account", scope: "environment" });
  for (const text of [ABOUT_LABELS.title, ...Object.values(ABOUT_LABELS.fields), ...Object.values(ABOUT_LABELS.environments)]) {
    for (const locale of ["en", "zh-CN", "zh-TW", "ja", "ko", "es"] as const) expect(text[locale]).toBeTruthy();
  }
});

it("shows this build and the compatible server it talks to", async () => {
  about.build = { version: "0.9.0", build: "318", commit: "6812bd00b0f01bdcce4579ac263601fedacd2d02", environment: "development", platform: "macos", arch: "aarch64" };
  about.server = server;
  show();
  expect(await screen.findByText("318")).toBeTruthy();
  expect(screen.getByText("macOS (aarch64)")).toBeTruthy();
  expect(screen.getByText("Development")).toBeTruthy();
  expect(screen.getByText("6812bd00b0f0")).toBeTruthy();
  const { serverRelease } = await import("../src/services/about");
  expect(serverRelease).not.toHaveBeenCalled(); // opening Settings sends no request
  fireEvent.click(screen.getByRole("button", { name: "Check server" }));
  expect(await screen.findByText("0.9.0 · 6812bd00b0f0 · Compatible")).toBeTruthy();
  expect(screen.queryByText("Developer diagnostics")).toBeNull();
});

it("says what is unavailable instead of inventing values, and flags an incompatible contract", async () => {
  show();
  await waitFor(() => expect(screen.getAllByText("Not available").length).toBeGreaterThan(3));
  expect(screen.getByText("Web preview")).toBeTruthy();
  expect(compatible({ api_contract: "client/v2" })).toBe(false);
});

it("lists developer diagnostics only when the server includes them", async () => {
  about.server = { ...server, developer: { schema_migration: "20261201000100", knowledge_engine: "1.0.0", knowledge_schema: 1,
    baie: [{ tier: "S2", family: "flash-lite", model: "gemini-3.1-flash-lite", enabled: false, configured: false }] } };
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Check server" }));
  expect(await screen.findByText("Developer diagnostics")).toBeTruthy();
  expect(screen.getByText("20261201000100")).toBeTruthy();
  expect(screen.getByText("gemini-3.1-flash-lite · disabled · no key")).toBeTruthy();
});
