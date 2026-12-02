// Tax services of the native app: the API client (src/services/tax/api.ts, server mocked; no network), the
// per-account offline cache (src/services/tax/cache.ts, sql.js), and on-device calculation
// (src/services/tax/engine.ts with packages/tax-knowledge). The snapshot fixture was produced by
// ClientApi::V1::TaxController in the Rails test environment (synthetic user, 2026-06-15).
import { afterEach, expect, it, vi } from "vitest";
import fixture from "./fixtures/snapshot.json";
import { newStore } from "../helpers";
import { sqljsDriver } from "../../src/services/sqljsDriver";
import { askTaxAssistant, classifyTransactions, confirmTaxProposal, createTaxScenario, deleteTaxScenario, fetchTaxSnapshot, parseAssistantReply, saveTaxFacts, TaxApiError } from "../../src/services/tax/api";
import { TaxCache } from "../../src/services/tax/cache";
import { recompute, scenarioChanges } from "../../src/services/tax/engine";
import { parseSnapshot, type TaxSnapshot } from "../../src/services/tax/snapshot";

const snapshot = parseSnapshot(fixture) as TaxSnapshot;
const context = { year: 2026, subject: "tx_primary", locale: "en" };
const respond = (status: number, body: unknown) => vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(body), { status }));
const sent = (spy: ReturnType<typeof respond>, call = 0) => {
  const [url, init] = spy.mock.calls[call] as [string, RequestInit];
  return { url, method: init.method, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined, init };
};
afterEach(() => vi.restoreAllMocks());

it("parses the server's tax-snapshot/1 and refuses anything else", () => {
  expect(snapshot).not.toBeNull();
  expect(snapshot.schema).toBe("tax-snapshot/1");
  expect(parseSnapshot({ ...fixture, schema: "tax-snapshot/2" })).toBeNull();
  expect(parseSnapshot({ ...fixture, review: null })).toBeNull();
  expect(parseSnapshot(null)).toBeNull();
});

it("reads the snapshot with the bearer token and no body, never with cookies", async () => {
  const spy = respond(200, fixture);
  expect((await fetchTaxSnapshot("synthetic-token", context)).revision).toBe(snapshot.revision);
  const request = sent(spy);
  expect(request.url).toBe("http://localhost:3000/api/client/v1/tax?locale=en&year=2026&subject=tx_primary");
  expect(request.method).toBe("GET");
  expect(request.body).toBeUndefined();
  expect(request.headers.Authorization).toBe("Bearer synthetic-token");
  expect(request.init).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" });
});

it("writes send only the person's change and the revision they saw", async () => {
  const spy = respond(200, fixture);
  await saveTaxFacts("t", context, 4, { "filing.status": "single" }, ["prior_year.agi"], true);
  await classifyTransactions("t", context, 4, [12], "business_expense", 50);
  await createTaxScenario("t", context, 4, "extra_wages", "1000", "Raise");
  await deleteTaxScenario("t", context, 4, "tx_abc");
  expect([0, 1, 2, 3].map((call) => [sent(spy, call).method, sent(spy, call).url.replace("http://localhost:3000/api/client/v1/tax", "")])).toEqual([
    ["PATCH", "/facts"], ["PATCH", "/mappings"], ["POST", "/scenarios"], ["DELETE", "/scenarios/tx_abc"]]);
  expect(sent(spy, 0).body).toEqual({ year: 2026, subject: "tx_primary", locale: "en", revision: 4, facts: { "filing.status": "single" }, unknown: ["prior_year.agi"], confirmed: true });
  expect(sent(spy, 1).body).toEqual({ year: 2026, subject: "tx_primary", locale: "en", revision: 4, transaction_ids: [12], tax_class: "business_expense", business_pct: 50 });
  expect(sent(spy, 2).body).toMatchObject({ revision: 4, type: "extra_wages", amount: "1000", name: "Raise" });
});

it("maps server errors: conflict, confirmation with the keys, invalid, not found, offline", async () => {
  respond(409, { error: "conflict" });
  await expect(saveTaxFacts("t", context, 1, {}, [], false)).rejects.toMatchObject({ code: "conflict" });
  vi.restoreAllMocks();
  respond(422, { error: "confirmation_required", keys: ["filing.status"] });
  await expect(saveTaxFacts("t", context, 1, {}, [], false)).rejects.toMatchObject({ code: "confirmation_required", keys: ["filing.status"] });
  vi.restoreAllMocks();
  respond(422, { error: "invalid" });
  await expect(classifyTransactions("t", context, 1, [1], "x", null)).rejects.toMatchObject({ code: "invalid" });
  vi.restoreAllMocks();
  respond(404, { error: "not_found" });
  await expect(classifyTransactions("t", context, 1, [999], "personal", null)).rejects.toMatchObject({ code: "not_found" });
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
  await expect(fetchTaxSnapshot("t", context)).rejects.toEqual(new TaxApiError("offline"));
  vi.restoreAllMocks();
  respond(200, { schema: "something-else" });
  await expect(fetchTaxSnapshot("t", context)).rejects.toMatchObject({ code: "unknown" });
});

it("Billie: sends the typed text, year, taxpayer, language and the explicit consent flag; reads every reply kind", async () => {
  const spy = respond(200, { kind: "clarification", question: "Which year?" });
  expect(await askTaxAssistant("t", context, "  How much do I owe?  ", false)).toEqual({ kind: "clarification", question: "Which year?" });
  expect(sent(spy).url).toBe("http://localhost:3000/api/client/v1/tax/assistant");
  expect(sent(spy).body).toEqual({ text: "  How much do I owe?  ", year: 2026, subject: "tx_primary", locale: "en", ai_consent: false });
  expect(parseAssistantReply({ kind: "unsupported", message: "No" })).toEqual({ kind: "unsupported", message: "No" });
  expect(parseAssistantReply({ kind: "answer", answer: { text: "About 11,285 USD", status: "estimate" } })).toMatchObject({ kind: "answer", answer: { lines: [], sources: [], missing: [] } });
  expect(() => parseAssistantReply({ kind: "proposal", proposal: { id: "p", items: "no" } })).toThrow(TaxApiError);
  vi.restoreAllMocks();
  respond(403, { error: "ai_not_allowed" });
  await expect(askTaxAssistant("t", context, "x", true)).rejects.toMatchObject({ code: "ai_not_allowed" });
  vi.restoreAllMocks();
  respond(429, { error: "rate_limited" });
  await expect(askTaxAssistant("t", context, "x", false)).rejects.toMatchObject({ code: "rate_limited" });
});

it("Billie: confirming sends the revision and each item's edited value and selection", async () => {
  const spy = respond(200, { kind: "applied", summary: "Profile updated", revision: 9 });
  const proposal = { id: "tp_1", action: "profile.update" as const, summary: "s", revision: 8, items: [] };
  expect(await confirmTaxProposal("t", proposal, [{ ref: "a", value: "single", selected: true }, { ref: "b", value: true, selected: false }])).toEqual({ summary: "Profile updated", revision: 9 });
  expect(sent(spy).url).toBe("http://localhost:3000/api/client/v1/tax/assistant/tp_1/confirm");
  expect(sent(spy).body).toEqual({ revision: 8, items: [{ ref: "a", value: "single", selected: true }, { ref: "b", value: true, selected: false }] });
});

it("caches the last snapshot per account and year in the account's own database; other owners and damaged rows are ignored", async () => {
  const { db } = await newStore();
  try {
    const driver = sqljsDriver(db);
    const mine = new TaxCache(driver, "owner-a");
    expect(await mine.load(null)).toBeNull();
    await mine.save(snapshot, "2026-06-15T15:00:00.000Z");
    expect(await mine.load(2026)).toEqual({ snapshot, savedAt: "2026-06-15T15:00:00.000Z" });
    expect((await mine.load(null))?.snapshot.year).toBe(2026);
    expect(await mine.load(2025)).toBeNull();
    expect(await new TaxCache(driver, "owner-b").load(2026)).toBeNull();
    expect(await new TaxCache(driver, "owner-b").load(null)).toBeNull();
    db.run("UPDATE settings SET value = '{broken' WHERE key = 'tax_snapshot:2026'");
    expect(await mine.load(2026)).toBeNull();
    await mine.clear();
    expect(db.exec("SELECT count(*) FROM settings WHERE key LIKE 'tax_snapshot:%'")[0].values[0][0]).toBe(0);
  } finally { db.close(); }
});

it("recomputes the server's estimate on the device with the same rule pack, and what-if values", () => {
  const local = recompute(snapshot.engine)!;
  expect(local.total_tax).toBe(snapshot.assessment.results!.total_tax);
  expect(local.steps.map((step) => [step.code, step.amount])).toEqual(snapshot.assessment.steps.map((step) => [step.code, step.amount]));
  const raise = recompute(snapshot.engine, { wages: "70000.00" })!;
  expect(Number(raise.total_tax)).toBeGreaterThan(Number(local.total_tax));
  expect(recompute(snapshot.engine, { wages: "-5" })).toBeNull();
  expect(recompute({ ...snapshot.engine, rule_pack: { ...snapshot.engine.rule_pack!, version: "1999.9" } })).toBeNull();
  expect(recompute({ ...snapshot.engine, calculable: false })).toBeNull();
  expect(recompute({ ...snapshot.engine, filing_status: "qualifying_surviving_spouse" })).toBeNull();
});

it("previews a scenario locally exactly as the server compared it", () => {
  const saved = snapshot.scenarios[0];
  const changes = scenarioChanges(snapshot, saved.type, saved.amount)!;
  expect(changes).toEqual({ seNet: "17000.00" });
  const after = recompute(snapshot.engine, changes)!;
  expect(after.total_tax).toBe(saved.tax_after);
  expect(scenarioChanges(snapshot, "asset_sale", "100")).toBeNull();
});
