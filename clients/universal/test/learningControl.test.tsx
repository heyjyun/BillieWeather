// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LearningControlCenter } from "../src/components/ai/LearningControlCenter";
import { evaluateCandidates, type LearningState } from "../src/services/ai/learningControl";

const fixture = vi.hoisted(() => ({ request: vi.fn(), provider: vi.fn(), route: vi.fn() }));
vi.mock("../src/services/account", async original => ({
  ...await original<typeof import("../src/services/account")>(), developmentRequest: fixture.request,
}));
vi.mock("../src/components/ai/shared", () => ({ useRouteAccount: () => "fixture-owner", useDeviceRoute: fixture.route }));
vi.mock("../src/services/ai/featureTasks", () => ({ evaluateFixture: fixture.provider, destination: () => "synthetic test connection" }));
const base: LearningState = {
  scope: "tenant", mode: "collecting", learning_interval_seconds: 2592000, cloud_fallback_enabled: true, knowledge_version: 9,
  last_processed_evidence_cursor: 15, last_successful_local_learning_at: null, last_successful_cloud_learning_at: null,
  last_successful_learning_at: null, next_cloud_learning_due_at: null, active_learning_run_id: null, active_learning_source: null,
  learning_lease_expires_at: null, pending_evidence: 2, evidence: { corrected: 2 }, history: [],
  candidates: [{ version: 5, evidence_count: 3, state: "validated" }, { version: 7, evidence_count: 1, state: "shadow" }],
  metrics: { s0_coverage_delta: null, external_inference_reduction: null, local_cost_micros: 0, cloud_cost_micros: null },
};
beforeEach(() => {
  vi.resetAllMocks(); fixture.route.mockReturnValue(null);
  fixture.request.mockImplementation(async (path, { body }) => {
    const pending = path.endsWith("/start") || path.endsWith("/heartbeat");
    return { ...base, scope: body?.scope ?? (path.endsWith("global") ? "global" : "tenant"),
      ...(path.endsWith("/start") ? { request_run_id: "fixture-run", request_run_status: "running" } : {}),
      active_learning_run_id: pending ? "fixture-run" : null, active_learning_source: pending ? "local" : null };
  });
});
afterEach(cleanup);

async function open() {
  render(<LearningControlCenter token="test-session" />);
  fireEvent.click(screen.getByText("Learning Control Center"));
  await screen.findByRole("button", { name: "Start local learning" });
}

it("opens an identified failed cloud run for local review without a provider call", async () => {
  const failed = "d12e0f60-35ea-42d0-9f4b-6898ced96660";
  fixture.request.mockResolvedValue({...base, replayable_cloud_run_id: failed});
  await open();
  fireEvent.click(screen.getByRole("button", {name: "Review failed cloud run locally"}));
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith("/learning/start", expect.objectContaining({
    body: {scope: "tenant", request_id: expect.any(String), replay_of: failed},
  })));
  expect(fixture.provider).not.toHaveBeenCalled();
});

it("claims once and submits strictly the frozen version references with deterministic accounting", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Start local learning" }));
  await screen.findByRole("heading", { name: "Local candidate review" });
  const command = fixture.request.mock.calls.find(([path]) => path === "/learning/start");
  expect(command?.[1].body.request_id).toMatch(/^[0-9a-f-]{36}$/);
  fireEvent.change(screen.getByLabelText("Observation to nominate"), { target: { value: "pattern/net_outflow" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit for validation" }));
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith("/learning/complete", {
    method: "POST", token: "test-session", body: { scope: "tenant", run_id: "fixture-run", accounting: "deterministic",
      proposal: { action: "validate_candidates", versions: [5, 7], pattern: "pattern/net_outflow" } },
  }));
  expect(fixture.provider).not.toHaveBeenCalled();
});

it("attributes attempted personal review conservatively and never sends the tenant snapshot", async () => {
  fixture.route.mockReturnValue({ provider: "codex", model: "fixture", configRevision: "1" });
  fixture.provider.mockRejectedValue(new Error("Synthetic provider error"));
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Start local learning" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review synthetic cases with this connection" }));
  expect(await screen.findByText("Personal fixture evaluation failed or the connection changed.")).toBeTruthy();
  expect(fixture.request).toHaveBeenCalledWith("/learning/heartbeat", { method: "POST", token: "test-session",
    body: { scope: "tenant", run_id: "fixture-run", accounting: "personal_unmetered" } });
  const marker = fixture.request.mock.calls.findIndex(([path]) => path === "/learning/heartbeat");
  expect(fixture.request.mock.invocationCallOrder[marker]).toBeLessThan(fixture.provider.mock.invocationCallOrder[0]);
  expect(fixture.provider.mock.calls[0]).toEqual(["fixture-owner", expect.any(String), null, expect.any(AbortSignal), "learning"]);
  fireEvent.click(screen.getByRole("button", { name: "Submit for validation" }));
  await waitFor(() => expect(fixture.request).toHaveBeenCalledWith("/learning/complete", expect.objectContaining({
    body: expect.objectContaining({ accounting: "personal_unmetered" }),
  })));
});

it("shows reviewed merchant and category only in the global candidate table", async () => {
  const candidates = [{ version: 5, state: "candidate", evidence_count: 2, public_merchant: "Catalog fixture", category_key: "groceries" }];
  fixture.request.mockImplementation(async path => ({ ...base, scope: path.endsWith("global") ? "global" : "tenant", candidates }));
  await open();
  fireEvent.click(screen.getByText("Evidence and candidates (1)"));
  expect(screen.queryByText("Catalog fixture")).toBeNull();
  fireEvent.change(screen.getByLabelText("Learning scope"), { target: { value: "global" } });
  fireEvent.click(await screen.findByText("Evidence and candidates (1)"));
  expect(screen.getByRole("columnheader", { name: "Public merchant" })).toBeTruthy();
  expect(screen.getByText("Catalog fixture")).toBeTruthy();
  expect(screen.getByText("groceries")).toBeTruthy();
  expect(fixture.provider).not.toHaveBeenCalled();
});

it("refuses malformed or oversized version snapshots", () => {
  expect(() => evaluateCandidates([...base.candidates, ...base.candidates])).toThrow();
  expect(() => evaluateCandidates([{ version: 1.5, state: "shadow", evidence_count: 0 }])).toThrow();
  expect(() => evaluateCandidates(Array.from({ length: 33 }, (_, n) => ({ version: n + 1, state: "candidate", evidence_count: 1 })))).toThrow();
});
