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
const shell = vi.hoisted(() => ({ tauri: false }));
vi.mock("../src/services/platform", async (original) => ({ ...(await original<typeof import("../src/services/platform")>()), isTauri: () => shell.tauri }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => ({ lastChecked: null }) }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ status: "signed_in", getToken: () => "synthetic-token" }) }));

const { AboutSection } = await import("../src/settings/AboutSection");
const { compatible } = await import("../src/services/about");
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); about.build = null; about.server = null; shell.tauri = false; });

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

describe("Open-source licences (OCR third-party notices)", () => {
  it("links the bundled notices in every locale; a browser opens the file itself and nothing is fetched", async () => {
    for (const locale of ["en", "zh-CN", "zh-TW", "ja", "ko", "es"] as const) expect(ABOUT_LABELS.fields.licences[locale]).toBeTruthy();
    const fetcher = vi.spyOn(globalThis, "fetch");
    show();
    const link = await screen.findByRole("link", { name: "Open-source licences" });
    expect(link.getAttribute("href")).toBe("/ocr/THIRD_PARTY_NOTICES.txt");
    expect(link.getAttribute("rel")).toBe("noopener");
    fireEvent.click(link);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("in the apps the notices open in place, in a frame of the app's own files (a link would leave the app)", async () => {
    shell.tauri = true;
    const fetcher = vi.spyOn(globalThis, "fetch");
    show();
    expect(document.querySelector("iframe")).toBeNull(); // opening Settings loads nothing
    fireEvent.click(await screen.findByRole("link", { name: "Open-source licences" }));
    const frame = await screen.findByTitle("Open-source licences");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("src")).toBe("/ocr/THIRD_PARTY_NOTICES.txt");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("the notices file ships in the client's public folder with the worker libraries' licences", async () => {
    const { readFileSync, lstatSync, realpathSync } = await import("node:fs");
    const { join } = await import("node:path");
    const text = readFileSync(join(__dirname, "../public/ocr/THIRD_PARTY_NOTICES.txt"), "utf8");
    for (const name of ["bmp-js 0.1.0", "idb-keyval 6.3.0", "is-url 1.2.4", "regenerator-runtime 0.13.11", "wasm-feature-detect 1.10.0", "zlibjs 0.3.1"]) expect(text).toContain(name);
    // The website serves the same file at the same path (Rails public/ symlink, one copy of the text).
    const web = join(__dirname, "../../../public/ocr/THIRD_PARTY_NOTICES.txt");
    expect(lstatSync(web).isSymbolicLink()).toBe(true);
    expect(realpathSync(web)).toBe(realpathSync(join(__dirname, "../public/ocr/THIRD_PARTY_NOTICES.txt")));
  });
});
