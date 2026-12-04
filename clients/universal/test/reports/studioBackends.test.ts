// The two ReportsBackend implementations of the Reports Studio shell (workstream A): the website's JSON
// backend (fake fetch: no network) and the desktop local backend (local facts and persistence mocked here;
// workstreams B and D test those against sql.js). Plus useReport's facts cache key and data key.
import { studio } from "@billie/reporting";
import { ReportsBackendError } from "../../src/reports/backend";
import { dataKey, windowKey } from "../../src/reports/useReport";
import { createWebReportsBackend, withUuid, type ReportsEndpoints } from "../../web/reportsBackend";
import { facts } from "./studioFixtures";

const local = vi.hoisted(() => ({
  buildLocalFacts: vi.fn(),
  store: {
    listReports: vi.fn(async () => []), recordExport: vi.fn(async () => undefined),
    saveReport: vi.fn(async (input: unknown) => ({ ...(input as object), uuid: "u1", revision: 1, updatedAt: "2026-12-03T00:00:00Z", lastOpenedAt: null })),
    deleteReport: vi.fn(async () => undefined),
    listSnapshots: vi.fn(async () => []),
  },
  sync: { push: vi.fn(), pull: vi.fn(), sync: vi.fn(async () => undefined) },
}));
vi.mock("../../src/reports/localFacts", () => ({ buildLocalFacts: local.buildLocalFacts }));
vi.mock("../../src/reports/localStore", () => ({ createLocalReportStore: () => local.store }));
vi.mock("../../src/reports/sync", () => ({ createReportsSync: () => local.sync }));

import { createLocalBackend, featuresFromFacts } from "../../src/reports/localBackend";

const endpoints: ReportsEndpoints = {
  facts: "/app/reports/facts", preferences: "/app/reports/preferences", saved: "/app/reports/saved", savedItem: "/app/reports/saved/__UUID__",
  snapshots: "/app/reports/snapshots", snapshot: "/app/reports/snapshots/__UUID__", exports: "/app/reports/exports",
  resolve: "/app/reports/resolve", commentary: "/app/reports/commentary", signals: "/app/reports/signals",
};

function web(responses: Array<{ status: number; body?: unknown }>, ai = false) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const next = responses.shift() ?? { status: 200, body: {} };
    return new Response(next.status === 204 ? null : JSON.stringify(next.body ?? {}), { status: next.status, headers: { "Content-Type": "application/json" } });
  });
  const backend = createWebReportsBackend({ endpoints, today: "2026-12-03", locale: "ja", features: ["budgets"], ai, fetch: fetchMock as unknown as typeof fetch, csrf: () => "token-1", download: () => true });
  return { backend, calls };
}

describe("web ReportsBackend", () => {
  it("fetches facts for a window and omits start for all history", async () => {
    const { backend, calls } = web([{ status: 200, body: facts() }, { status: 200, body: facts() }]);
    expect((await backend.facts({ start: "2026-01-01", end: "2026-12-03" })).schema).toBe("billie-report-facts/1");
    await backend.facts({ start: null, end: "2026-12-03" });
    expect(calls.map((call) => call.url)).toEqual(["/app/reports/facts?end=2026-12-03&start=2026-01-01", "/app/reports/facts?end=2026-12-03"]);
    expect(calls[0].init.credentials).toBe("same-origin");
    expect(backend.today()).toBe("2026-12-03");
    expect(backend.locale()).toBe("ja");
    expect(await backend.features()).toEqual(["budgets"]);
  });

  it("sends writes as JSON with the CSRF token", async () => {
    const { backend, calls } = web([{ status: 200, body: { preferences: null } }]);
    await backend.savePreferences({ period: { preset: "this_month" }, comparison: "none", currency: "base", hiddenSections: [] });
    expect(calls[0].init.method).toBe("PUT");
    expect((calls[0].init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("token-1");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ preferences: { period: { preset: "this_month" }, comparison: "none", currency: "base", hiddenSections: [] } });
  });

  it("creates with POST and updates with PATCH and the revision; 409 is a conflict", async () => {
    const definition = studio.definitionFromTemplate("monthly_financial_report");
    const saved = { uuid: "u-1", kind: "report", status: "saved", title: "Mine", origin: "manual", templateKey: null, definition, revision: 0, updatedAt: "x", lastOpenedAt: null };
    const { backend, calls } = web([{ status: 201, body: { report: saved } }, { status: 200, body: { report: { ...saved, revision: 1 } } }, { status: 409, body: { error: "conflict" } }]);
    const input = { kind: "report" as const, status: "saved" as const, title: "Mine", origin: "manual" as const, templateKey: null, definition };
    expect((await backend.saveReport(input)).uuid).toBe("u-1");
    expect((await backend.saveReport({ ...input, uuid: "u-1", revision: 0 })).revision).toBe(1);
    await expect(backend.saveReport({ ...input, uuid: "u-1", revision: 0 })).rejects.toMatchObject({ code: "conflict" });
    expect(calls.map((call) => `${call.init.method} ${call.url}`)).toEqual(["POST /app/reports/saved", "PATCH /app/reports/saved/u-1", "PATCH /app/reports/saved/u-1"]);
    expect(JSON.parse(String(calls[1].init.body)).revision).toBe(0);
  });

  it("maps HTTP failures to typed errors", async () => {
    const { backend } = web([{ status: 404 }, { status: 422 }, { status: 503 }, { status: 500 }]);
    await expect(backend.snapshot("nope")).rejects.toMatchObject({ code: "not_found" });
    await expect(backend.recordExport({ title: "t", format: "pdf", scope: "report", filename: "t.pdf", byteSize: 1, status: "completed", reportUuid: null, snapshotUuid: null, sha256: null })).rejects.toMatchObject({ code: "invalid" });
    await expect(backend.facts({ start: null, end: "2026-12-03" })).rejects.toMatchObject({ code: "unavailable" });
    await expect(backend.listExports()).rejects.toBeInstanceOf(ReportsBackendError);
    const offline = createWebReportsBackend({ endpoints, today: "2026-12-03", locale: "en", features: [], ai: false, fetch: (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch });
    await expect(offline.listReports()).rejects.toMatchObject({ code: "network" });
  });

  it("deletes a snapshot by uuid and escapes it", async () => {
    const { backend, calls } = web([{ status: 204 }]);
    await backend.deleteSnapshot("a/b");
    expect(calls[0].url).toBe("/app/reports/snapshots/a%2Fb");
    expect(withUuid("/x/__UUID__", "u")).toBe("/x/u");
  });

  it("offers AI generation and commentary only when the server has them", async () => {
    expect(web([]).backend.commentary).toBeUndefined();
    expect(web([]).backend.generateDefinition).toBeUndefined();
    const { backend, calls } = web([{ status: 200, body: { text: "Steady.", layer: "S2" } }, { status: 503 }], true);
    const definition = studio.definitionFromTemplate("general_financial_report");
    expect(await backend.commentary!({ definition, result: {} as studio.ReportResult, locale: "en" })).toEqual({ text: "Steady.", layer: "S2" });
    expect(await backend.commentary!({ definition, result: {} as studio.ReportResult, locale: "en" })).toBeNull();
    expect(calls[0].url).toBe("/app/reports/commentary");
  });

  it("never throws from a learning signal", async () => {
    const { backend } = web([{ status: 500 }]);
    expect(() => backend.signal("report_exported", { format: "pdf" })).not.toThrow();
  });
});

describe("local ReportsBackend", () => {
  function memoryStorage() {
    const data = new Map<string, string>();
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, data };
  }
  const store = { sql: {} } as never;

  it("builds facts from the local store for the window", async () => {
    local.buildLocalFacts.mockResolvedValueOnce(facts());
    const backend = createLocalBackend({ store, locale: () => "en", today: () => "2026-12-03", now: () => "2026-12-03T00:00:00Z", storage: null });
    await backend.facts({ start: "2026-01-01", end: "2026-12-03" });
    expect(local.buildLocalFacts).toHaveBeenCalledWith(store, { start: "2026-01-01", end: "2026-12-03" }, { today: "2026-12-03", generatedAt: "2026-12-03T00:00:00Z" });
    local.buildLocalFacts.mockRejectedValueOnce(new Error("sqlite"));
    await expect(backend.facts({ start: null, end: "2026-12-03" })).rejects.toMatchObject({ code: "failed" });
  });

  it("keeps preferences per book in local settings", async () => {
    const storage = memoryStorage();
    const one = createLocalBackend({ store, locale: () => "en", bookId: "book-1", storage });
    const two = createLocalBackend({ store, locale: () => "en", bookId: "book-2", storage });
    expect(await one.preferences()).toBeNull();
    await one.savePreferences({ period: { preset: "last_year" }, comparison: "previous_year", currency: "base", hiddenSections: ["major_changes"] });
    expect((await createLocalBackend({ store, locale: () => "en", bookId: "book-1", storage }).preferences())?.period).toEqual({ preset: "last_year" });
    expect(await two.preferences()).toBeNull();
  });

  it("delegates saved reports and export history to the local store, files to the platform", async () => {
    const save = vi.fn(async () => false);
    const backend = createLocalBackend({ store, locale: () => "en", storage: null, save });
    await backend.listReports();
    expect(local.store.listReports).toHaveBeenCalled();
    expect(await backend.saveFile("a.pdf", new Uint8Array([1]), "application/pdf")).toBe(false);
    expect(save).toHaveBeenCalledWith("a.pdf", new Uint8Array([1]), "application/pdf");
    expect(backend.commentary).toBeUndefined();
    expect(backend.generateDefinition).toBeUndefined();
  });

  it("derives available features from the data", () => {
    expect(featuresFromFacts(facts({ accounts: [{ id: "a", name: "A", institution: null, side: "asset", type: "checking", balance: 1, originalCurrency: "USD" }], balances: [{ on: "2026-11-30", assets: 1, liabilities: 0, netWorth: 1, missing: 0 }], features: ["projects"] })).sort())
      .toEqual(["accounts", "balances", "projects"]);
  });

  it("syncs once on creation, again after saving or deleting a report, and on an explicit resync()", async () => {
    local.sync.sync.mockClear();
    const backend = createLocalBackend({ store, locale: () => "en", storage: null, getToken: () => "tok" });
    expect(local.sync.sync).toHaveBeenCalledTimes(1);
    await backend.saveReport({ kind: "report", status: "saved", title: "T", templateKey: null, definition: studio.definitionFromTemplate("spending_breakdown"), origin: "manual" });
    expect(local.sync.sync).toHaveBeenCalledTimes(2);
    await backend.deleteReport("u1");
    expect(local.sync.sync).toHaveBeenCalledTimes(3);
    backend.resync?.();
    expect(local.sync.sync).toHaveBeenCalledTimes(4);
  });

  it("never syncs after a snapshot change (snapshots are local history only)", async () => {
    local.sync.sync.mockClear();
    const backend = createLocalBackend({ store, locale: () => "en", storage: null, getToken: () => "tok" });
    expect(local.sync.sync).toHaveBeenCalledTimes(1);
    await backend.listSnapshots();
    expect(local.sync.sync).toHaveBeenCalledTimes(1);
  });
});

describe("useReport keys", () => {
  it("ignores visualization and title changes in the data key", () => {
    const a = studio.definitionFromTemplate("spending_breakdown");
    const b = structuredClone(a);
    const chart = b.blocks.find((block) => block.type === "chart")!;
    if (chart.type === "chart") { chart.visualization = { type: "bar" }; chart.title = "Renamed"; }
    b.title = "Another title";
    expect(dataKey(b)).toBe(dataKey(a));
    b.period = { preset: "this_month" };
    expect(dataKey(b)).not.toBe(dataKey(a));
    expect(windowKey({ start: null, end: "2026-12-03" })).toBe("*..2026-12-03");
  });
});
