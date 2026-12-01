// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deleteDevelopmentLayerKey, layerKeychain, listDevelopmentLayers, saveDevelopmentLayer } from "../src/services/ai/backendRegistry";
import { developerAiSwitchKey } from "../src/services/ai/contract";

const fixture = vi.hoisted(() => ({ invoke: vi.fn(), request: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fixture.invoke }));
vi.mock("../src/services/account", () => ({ developmentRequest: fixture.request }));
vi.mock("../src/services/platform", () => ({ isTauri: () => true }));
vi.mock("../src/services/ai/contract", async original => ({ ...await original<typeof import("../src/services/ai/contract")>(), DEVELOPER_AI: true }));
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
afterEach(() => { localStorage.clear(); });

it("only sends reviewed fields to the tier-specific Development backend path", async () => {
  const settings = { model: "fixture", family: "decision" as const, enabled: false, project: "", requests_per_minute: 60, monthly_requests: 0, monthly_tokens: 0, monthly_cost_micros: 0 };
  const responseShape = { ...settings, source: "backend", metrics: { ignored: 1 }, secret: "never-load-from-model-state" };
  await listDevelopmentLayers("session");
  await saveDevelopmentLayer("session", "S1", responseShape);
  await saveDevelopmentLayer("session", "S1", responseShape, "synthetic-input");
  await deleteDevelopmentLayerKey("session", "S3");
  expect(fixture.request.mock.calls).toEqual([
    ["/credential_registry", { method: "GET", token: "session" }],
    ["/credential_registry/layers/S1", { method: "PUT", token: "session", body: settings }],
    ["/credential_registry/layers/S1", { method: "PUT", token: "session", body: { ...settings, secret: "synthetic-input" } }],
    ["/credential_registry/S3", { method: "DELETE", token: "session" }],
  ]);
  expect(fixture.invoke).not.toHaveBeenCalled();
});

it("sends a manually entered Mac key solely to its guarded native tier slot", async () => {
  await expect(layerKeychain("S2", "save", "synthetic-input")).rejects.toThrow(/unavailable/);
  expect(fixture.invoke).not.toHaveBeenCalled();
  localStorage.setItem(developerAiSwitchKey, "1");
  await layerKeychain("S2", "save", "synthetic-input");
  await layerKeychain("S2", "status");
  await layerKeychain("S2", "remove");
  expect(fixture.invoke.mock.calls).toEqual([
    ["baie_layer_keychain_save", { tier: "S2", secret: "synthetic-input" }],
    ["baie_layer_keychain_status", { tier: "S2" }], ["baie_layer_keychain_remove", { tier: "S2" }],
  ]);
  expect(fixture.request).not.toHaveBeenCalled();
});
