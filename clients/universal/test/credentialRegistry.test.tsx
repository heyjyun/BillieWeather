// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { CredentialRegistry } from "../src/components/ai/CredentialRegistry";
import { deleteDevelopmentLayerKey, layerKeychain, listDevelopmentLayers, saveDevelopmentLayer,
  type DevelopmentRegistry, type LayerStats } from "../src/services/ai/backendRegistry";

vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ getToken: () => "test-session", offline: false }) }));
vi.mock("../src/services/ai/backendRegistry", () => ({
  listDevelopmentLayers: vi.fn(), saveDevelopmentLayer: vi.fn(), deleteDevelopmentLayerKey: vi.fn(), layerKeychain: vi.fn(),
}));
const stats: LayerStats = {
  estimated_billing_units: {}, token_reports: 0, cost_estimates: 0,
  attempts: 0, quota_exhausted: 0, actual_cost_reports: 0, failure_rate: null,
  requests: 0, successes: 0, failures: 0, blocked: 0, rate_limited: 0, success_rate: null,
  input_tokens: null, output_tokens: null, estimated_tokens: null, estimated_cost_micros: null, actual_cost_micros: null,
  latency_ms: { mean: null, p50: null, p95: null, p99: null }, billing_units: {}, mean_confidence: null,
  validated_outcomes: 0, classification_accuracy: null, learning_promotions: 0,
};
const initial: DevelopmentRegistry = { live_enabled: false, systems: (["S1", "S2", "S3"] as const).map(tier => ({
  tier, provider: tier === "S1" ? "typesafe" : "gemini", reference: "BAIE_" + tier + (tier === "S1" ? "_JEV" : "_GEMINI") + "_API_KEY",
  family: tier === "S1" ? "jev" : tier === "S2" ? "flash-lite" : "flash", model: "", project: "", enabled: false,
  requests_per_minute: 60, monthly_requests: 0, monthly_tokens: 0, monthly_cost_micros: 0, configured: tier === "S3", source: "backend",
  metrics: { days: 90, live: stats, simulated: { ...stats, requests: 8, successes: 8, estimated_billing_units: { decisions: 12 } },
    history: [{ date: "2026-11-01", simulated: true, requests: 8, s0_decisions: 9, learned_decisions: 2, external_decisions: 3,
      learning_promotions: 1, input_tokens: 17, output_tokens: 5, estimated_cost_micros: 210, actual_cost_micros: null }] },
})) };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listDevelopmentLayers).mockResolvedValue(initial);
  vi.mocked(saveDevelopmentLayer).mockResolvedValue(initial);
  vi.mocked(deleteDevelopmentLayerKey).mockResolvedValue(initial);
  vi.mocked(layerKeychain).mockResolvedValue({ configured: false });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network disabled"); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openRegistry() {
  render(<CredentialRegistry />);
  fireEvent.click(screen.getByText("Development credentials and intelligence layers"));
  await screen.findByRole("heading", { name: "S1 — Decision Intelligence" });
}

it("shows three fixed providers, blank secrets and separate live and simulated metrics", async () => {
  await openRegistry();
  expect(screen.getAllByRole("region").length).toBe(3);
  expect(screen.getAllByLabelText<HTMLInputElement>("Managed backend API key").map(input => input.value)).toEqual(["", "", ""]);
  expect(screen.getAllByLabelText<HTMLInputElement>("Mac Keychain API key").map(input => input.value)).toEqual(["", "", ""]);
  const s2 = within(screen.getByRole("region", { name: /S2/ }));
  expect(s2.getByText("BAIE_S2_GEMINI_API_KEY")).toBeTruthy();
  const report = s2.getByText(/Usage and cost/);
  fireEvent.click(report);
  expect(s2.getByRole("columnheader", { name: "Live" })).toBeTruthy();
  expect(s2.getByRole("columnheader", { name: "Simulated" })).toBeTruthy();
  const totals = s2.getByRole("rowheader", { name: "Requests" }).parentElement!;
  expect(within(totals).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["0", "8"]);
  const units = s2.getByRole("rowheader", { name: "Estimated billing units" }).parentElement!;
  expect(within(units).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["Unavailable", "decisions: 12"]);
  fireEvent.click(s2.getByText("Daily history"));
  const day = s2.getByRole("rowheader", { name: "2026-11-01" }).parentElement!;
  expect(within(day).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["Simulated", "8", "9", "2", "3", "1", "17", "5", "$0.00021", "Unavailable"]);
  expect(saveDevelopmentLayer).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it("saves only one backend key, binds S3 family, model and project, and makes no provider request", async () => {
  await openRegistry();
  const s3 = within(screen.getByRole("region", { name: /S3/ }));
  fireEvent.change(s3.getByLabelText("Model family"), { target: { value: "pro" } });
  fireEvent.change(s3.getByLabelText("Provider model identifier"), { target: { value: "fixture-pro" } });
  fireEvent.change(s3.getByLabelText("Google Cloud project ID"), { target: { value: "fixture-dev" } });
  const password = s3.getByLabelText<HTMLInputElement>("Managed backend API key");
  fireEvent.change(password, { target: { value: "synthetic-secret" } });
  fireEvent.click(s3.getByRole("button", { name: "Save S3 backend settings" }));
  expect(await screen.findByText("S3 backend settings saved.")).toBeTruthy();
  expect(saveDevelopmentLayer).toHaveBeenCalledExactlyOnceWith("test-session", "S3", {
    model: "fixture-pro", family: "pro", project: "fixture-dev", enabled: false, requests_per_minute: 60, monthly_requests: 0, monthly_tokens: 0, monthly_cost_micros: 0,
  }, "synthetic-secret");
  expect(password.value).toBe("");
  expect(document.body.textContent).not.toContain("synthetic-secret");
  expect(JSON.stringify(localStorage)).not.toContain("synthetic-secret");
  expect(JSON.stringify(sessionStorage)).not.toContain("synthetic-secret");
  expect(vi.mocked(layerKeychain).mock.calls.every(([, action]) => action === "status")).toBe(true);
  expect(globalThis.fetch).not.toHaveBeenCalled();
  fireEvent.click(s3.getByRole("button", { name: "Delete S3 backend key" }));
  await waitFor(() => expect(deleteDevelopmentLayerKey).toHaveBeenCalledExactlyOnceWith("test-session", "S3"));
});

it("keeps the local Keychain action separate from backend storage", async () => {
  await openRegistry();
  const s1 = within(screen.getByRole("region", { name: /S1/ }));
  fireEvent.click(s1.getByText(/Mac Keychain ·/));
  const field = s1.getByLabelText<HTMLInputElement>("Mac Keychain API key");
  fireEvent.change(field, { target: { value: "synthetic-local" } });
  vi.mocked(layerKeychain).mockResolvedValueOnce({ configured: true });
  fireEvent.click(s1.getByRole("button", { name: "Save to Mac Keychain" }));
  await s1.findByText("Saved in this Mac’s Keychain.");
  expect(layerKeychain).toHaveBeenCalledWith("S1", "save", "synthetic-local");
  expect(field.value).toBe("");
  fireEvent.click(s1.getByRole("button", { name: "Delete Mac Keychain key" }));
  await waitFor(() => expect(layerKeychain).toHaveBeenCalledWith("S1", "remove", undefined));
  expect(saveDevelopmentLayer).not.toHaveBeenCalled();
  expect(deleteDevelopmentLayerKey).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
