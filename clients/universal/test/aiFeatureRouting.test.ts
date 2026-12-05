// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/services/ai/contract", async original => ({ ...await original<typeof import("../src/services/ai/contract")>(), DEVELOPER_AI: true }));
const native = vi.hoisted(() => ({ stream: vi.fn(), config: vi.fn() }));
vi.mock("../src/services/ai/registry", async original => ({
  ...await original<typeof import("../src/services/ai/registry")>(),
  providerConfig: native.config, deviceProvider: () => ({ stream: native.stream }),
}));
const managed = vi.hoisted(() => vi.fn());
const development = vi.hoisted(() => vi.fn());
// Developer AI Ledger Access (ledgerAccess.ts): the session token and the server's account answer, mocked.
const verify = vi.hoisted(() => vi.fn());
vi.mock("../src/services/account", async original => ({
  ...await original<typeof import("../src/services/account")>(), developmentRequest: development, fetchAccount: verify,
}));
vi.mock("../src/services/session", async original => ({ ...await original<typeof import("../src/services/session")>(), loadToken: async () => "synthetic-session" }));
vi.mock("../src/services/aiCategorize", () => ({ requestAiCategories: managed }));

import { aiDeviceRouteKey, developerAiLedgerKeyFor, developerAiSwitchKey, type AiProviderId } from "../src/services/ai/contract";
import { clearLedgerAccessCache } from "../src/services/ai/ledgerAccess";
import { classifyFeature, evaluateFixture, evaluateStatistics, forecastHoldout, previewRoute } from "../src/services/ai/featureTasks";
import { executionHistory, readsLedger, restoreManaged, saveDeviceRoute, selectPolicy, resolveFeature, clearProviderRoutes, type Scope } from "../src/services/ai/router";
import { PROVIDER_INFO } from "../src/services/ai/registry";

const owner = "synthetic-owner";
const other = "other-fixture";
function assign(scope: Scope, provider: AiProviderId = "chatgpt") {
  return saveDeviceRoute(owner, { provider, model: "fixture-model", configRevision: "fixture-verification",
    consent: { accepted: true, destination: PROVIDER_INFO[provider].destination },
    tested: { state: "connected", verifiedAt: new Date(0).toISOString() } }, new Date(1), scope);
}
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear(); localStorage.setItem(developerAiSwitchKey, "1");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network"); }));
  native.config.mockResolvedValue({ configRevision: "fixture-verification" });
  verify.mockResolvedValue({ email: "fixture@example.test", ownerId: owner, developmentOperator: true, badges: [] });
  localStorage.setItem(developerAiLedgerKeyFor(owner), "1");
  clearLedgerAccessCache();
});
afterEach(() => { vi.unstubAllGlobals(); });

it("preserves legacy Insight scope and resolves tenant feature, global and managed defaults independently", () => {
  const old = assign("insight");
  expect(localStorage.getItem(aiDeviceRouteKey(owner))).toEqual(JSON.stringify(old));
  expect(resolveFeature(owner, "assistant")).toBe("managed");
  const global = assign("global", "openai");
  expect(resolveFeature(owner, "insight")).toEqual(old);
  expect(resolveFeature(owner, "assistant")).toEqual(global);
  expect(resolveFeature(other, "assistant")).toBe("managed");
  selectPolicy(owner, "assistant", "managed");
  expect(resolveFeature(owner, "assistant")).toBe("managed");
  selectPolicy(owner, "analysis", "disabled");
  expect(() => previewRoute(owner, "analysis")).toThrow(/permission_denied/);
  selectPolicy(owner, "analysis", "inherit");
  expect(resolveFeature(owner, "analysis")).toEqual(global);
  localStorage.setItem(aiDeviceRouteKey(owner), "{invalid");
  expect(resolveFeature(owner, "insight")).toBe("disabled");
  localStorage.removeItem(developerAiSwitchKey);
  expect(resolveFeature(owner, "insight")).toBe("managed");
  localStorage.setItem(developerAiSwitchKey, "1");
  restoreManaged(owner);
  expect(resolveFeature(owner, "analysis")).toBe("managed");
});

it("locks revoked feature assignments even when another personal provider is the default", () => {
  assign("global", "openai"); assign("classification");
  clearProviderRoutes("chatgpt");
  expect(resolveFeature(owner, "classification")).toBe("disabled");
  expect(resolveFeature(owner, "document")).toMatchObject({ provider: "openai" });
});

describe("reviewed financial tasks", () => {
  const items = [{ key: "1", text: "Fixture Cafe", direction: "out" as const }];
  it("requires the same destination reviewed before submission, including master OFF", async () => {
    assign("document");
    const preview = previewRoute(owner, "document");
    localStorage.removeItem(developerAiSwitchKey);
    await expect(classifyFeature(owner, "document", preview.revision, "mock-session", items, ["Food"])).rejects.toThrow(/consent_required/);
    expect(native.stream).not.toHaveBeenCalled(); expect(managed).not.toHaveBeenCalled();
  });
  it("sends only bounded labels and directions and accepts only known category choices and unique keys", async () => {
    assign("rules");
    const preview = previewRoute(owner, "rules");
    const run = () => classifyFeature(owner, "rules", preview.revision, "mock-session", items, ["Food"]);
    native.stream.mockResolvedValueOnce({ text: JSON.stringify({ assignments: [{ key: "1", category: "Food" }] }) });
    expect(await run()).toEqual([{ key: "1", category: "Food" }]);
    expect(JSON.parse(native.stream.mock.calls[0][0].input[0].content)).toEqual({ items, categories: ["Food"] });
    expect(JSON.stringify(native.stream.mock.calls)).not.toContain("mock-session");
    native.stream.mockResolvedValueOnce({ text: JSON.stringify({ assignments: [{ key: "1", category: "Other" }] }) });
    await expect(run()).rejects.toThrow(/invalid_response/);
    native.stream.mockResolvedValueOnce({ text: JSON.stringify({ assignments: [{ key: "1", category: "Food" }, { key: "1", category: "Food" }] }) });
    await expect(run()).rejects.toThrow(/invalid_response/);
    await expect(classifyFeature(owner, "rules", preview.revision, "mock-session", [{ ...items[0], text: "john@example.test" }], ["Food"])).rejects.toThrow(/invalid_response/);
    expect(native.stream).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(executionHistory(owner))).not.toContain("Fixture Cafe");
    expect(executionHistory(owner)[0].status).toBe("invalid_response");
    expect(managed).not.toHaveBeenCalled();
  });
  it("classification, rules and receipt fields are not Ledger Access: minimized labels go after the per-call preview, without the ledger switch", async () => {
    // Only conversation tasks (which send the financial summary) need the operator check and the ledger switch.
    expect(["classification", "rules", "document"].map((f) => readsLedger(f as never))).toEqual([false, false, false]);
    expect(["insight", "assistant", "forecast"].map((f) => readsLedger(f as never))).toEqual([true, true, true]);
    verify.mockResolvedValue({ email: "fixture@example.test", ownerId: owner, badges: [] }); // not an operator
    localStorage.removeItem(developerAiLedgerKeyFor(owner));
    assign("rules");
    const preview = previewRoute(owner, "rules");
    native.stream.mockResolvedValueOnce({ text: JSON.stringify({ assignments: [{ key: items[0].key, category: "Food" }] }) });
    await expect(classifyFeature(owner, "rules", preview.revision, "mock-session", items, ["Food"])).resolves.toEqual([{ key: items[0].key, category: "Food" }]);
    expect(verify).not.toHaveBeenCalled(); expect(managed).not.toHaveBeenCalled();
    // Their own gates still hold: a destination changed since the preview is refused before anything is sent.
    assign("rules", "openai");
    await expect(classifyFeature(owner, "rules", preview.revision, "mock-session", items, ["Food"])).rejects.toThrow(/consent_required/);
    expect(native.stream).toHaveBeenCalledTimes(1);
  });
  it("cancels an in-flight device answer on revocation and never reroutes it", async () => {
    assign("classification");
    const preview = previewRoute(owner, "classification");
    native.stream.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
    }));
    const pending = classifyFeature(owner, "classification", preview.revision, "", items, ["Food"]);
    await vi.waitFor(() => expect(native.stream).toHaveBeenCalledOnce());
    selectPolicy(owner, "classification", "managed");
    await expect(pending).rejects.toThrow();
    expect(managed).not.toHaveBeenCalled();
  });
});

it("exposes CLI execution solely through the native fixed synthetic fixture and bounds its proposal", async () => {
  expect(() => assign("global", "codex")).toThrow(/unsupported_capability/);
  expect(() => assign("classification", "claude_code")).toThrow(/unsupported_capability/);
  assign("evaluation", "codex");
  const preview = previewRoute(owner, "evaluation");
  const cases = [{ id: "a", category: "Food & dining" }, { id: "b", category: "Transfers" }, { id: "c", category: "Uncategorized" }];
  native.stream.mockResolvedValueOnce({ text: JSON.stringify({ cases, proposal: "review_merchant" }) });
  await expect(evaluateFixture(owner, preview.revision, null)).resolves.toEqual({ correct: 3, total: 3, proposal: "review_merchant" });
  expect(native.stream.mock.calls[0][0]).toMatchObject({ input: [], instructions: "", task: "fixture_evaluation" });
  native.stream.mockResolvedValueOnce({ text: JSON.stringify({ cases, proposal: "change_source" }) });
  await expect(evaluateFixture(owner, preview.revision, null)).rejects.toThrow(/invalid_response/);
  expect(managed).not.toHaveBeenCalled();
});

it("uses only built-in merchant fixtures for the managed evaluation", async () => {
  managed.mockResolvedValue([{ key: "1", category: "Food & dining" }]);
  const preview = previewRoute(owner, "evaluation");
  localStorage.removeItem(developerAiLedgerKeyFor(owner));
  const result = await evaluateFixture(owner, preview.revision, "mock-session");
  // Synthetic research fixtures carry no ledger data: no ledger switch or operator check is involved.
  expect(verify).not.toHaveBeenCalled();
  expect(result).toEqual({ correct: 1, total: 3, proposal: null });
  expect(managed.mock.calls[0][1].map((row: { text: string }) => row.text)).toEqual([
    "Coffee purchase", "Transfer between own accounts", "Ambiguous merchant",
  ]);
  expect(native.stream).not.toHaveBeenCalled();
});

it.each(["optimization", "learning"] as const)("binds the %s action to its independent fixture-only CLI assignment", async feature => {
  assign("evaluation", "openai");
  assign(feature, "claude_code");
  const preview = previewRoute(owner, feature);
  const cases = [{ id: "a", category: "Food & dining" }, { id: "b", category: "Transfers" }, { id: "c", category: "Uncategorized" }];
  native.stream.mockResolvedValue({ text: JSON.stringify({ cases, proposal: "review_transfer" }) });
  const result = await evaluateFixture(owner, preview.revision, null, undefined, feature);
  expect(result).toEqual({ correct: 3, total: 3, proposal: "review_transfer" });
  expect(native.stream.mock.calls[0][0]).toMatchObject({ feature, task: "fixture_evaluation", instructions: "", input: [] });
  expect(executionHistory(owner)[0]).toMatchObject({ feature, provider: "claude_code" });
});

it("uses the shared built-in holdout and returns a scored method and signal for statistics", async () => {
  assign("statistics", "openai");
  const preview = previewRoute(owner, "statistics");
  native.stream.mockResolvedValue({ text: JSON.stringify({ method: "compare_periods", signal: "underforecast" }) });
  const result = await evaluateStatistics(owner, preview.revision, "synthetic-session");
  expect(result).toEqual({ method: "compare_periods", signal: "underforecast", observed: "underforecast", matched: true });
  const req = native.stream.mock.calls[0][0];
  expect(req.feature).toBe("statistics");
  expect(req.input).toHaveLength(1);
  const fixture = JSON.parse(req.input[0].content);
  const errors = fixture.months.map((row: { baseline: number; actual: number }) => row.baseline - row.actual);
  expect(forecastHoldout.observations).toBe(errors.length);
  expect(forecastHoldout.mae_minor).toBe(errors.reduce((sum: number, e: number) => sum + Math.abs(e), 0) / errors.length);
  expect(forecastHoldout.bias_minor).toBe(errors.reduce((sum: number, e: number) => sum + e, 0) / errors.length);
  expect(forecastHoldout).toMatchObject({ dataset: "synthetic-forecast-v1", observations: 12, mae_minor: 290, bias_minor: -220 });
  expect(req.input[0].content).not.toContain("synthetic-session");
  expect(development).not.toHaveBeenCalled();
});

it("pins the statistics task discriminator at the CLI boundary and rejects out-of-schema responses", async () => {
  assign("statistics", "codex");
  const preview = previewRoute(owner, "statistics");
  native.stream.mockResolvedValueOnce({ text: JSON.stringify({ method: "review_baseline", signal: "mixed" }) });
  expect((await evaluateStatistics(owner, preview.revision, null)).matched).toBe(false);
  expect(native.stream.mock.calls[0][0]).toMatchObject({ feature: "statistics", task: "fixture_statistics", instructions: "", input: [] });
  native.stream.mockResolvedValueOnce({ text: JSON.stringify({ method: "modify_rule", signal: "overforecast" }) });
  await expect(evaluateStatistics(owner, preview.revision, null)).rejects.toThrow(/invalid_response/);
  native.stream.mockResolvedValueOnce({ text: JSON.stringify({ method: "review_baseline", signal: "underforecast", data: "ignored?" }) });
  await expect(evaluateStatistics(owner, preview.revision, null)).rejects.toThrow(/invalid_response/);
});

it("sends only an allowlisted dataset name to the managed statistics endpoint, after preview", async () => {
  const preview = previewRoute(owner, "statistics");
  development.mockResolvedValue({ method: "review_baseline", signal: "underforecast" });
  expect(await evaluateStatistics(owner, preview.revision, "mock-session")).toMatchObject({ matched: true });
  expect(development).toHaveBeenCalledExactlyOnceWith("/intelligence/evaluate", {
    method: "POST", token: "mock-session", body: { consent: true, dataset: "synthetic-forecast-v1" },
  });
  assign("statistics", "codex");
  await expect(evaluateStatistics(owner, preview.revision, "mock-session")).rejects.toThrow(/consent_required/);
  expect(native.stream).not.toHaveBeenCalled();
});

it("derives a bounded review suggestion from managed classification misses for developer learning", async () => {
  const preview = previewRoute(owner, "learning");
  managed.mockResolvedValue([{ key: "1", category: "Food & dining" }]);
  expect(await evaluateFixture(owner, preview.revision, "mock", undefined, "learning")).toEqual({
    total: 3, correct: 1, proposal: "review_transfer",
  });
});
