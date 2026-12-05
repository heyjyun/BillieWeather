// @vitest-environment jsdom
// Public builds (Web, Stable): VITE_BILLIE_DEVELOPER_AI is unset, so DEVELOPER_AI is false and Developer AI
// Ledger Access refuses before it reads a token, asks the server or reads a switch. Bundle exclusion
// itself is checked on real build output by scripts/developer-ai-scan.mjs (ops/release-build.sh).
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ loadToken: vi.fn(async () => "synthetic-token"), fetchAccount: vi.fn() }));
vi.mock("../src/services/session", async (original) => ({ ...(await original<typeof import("../src/services/session")>()), loadToken: calls.loadToken }));
vi.mock("../src/services/account", async (original) => ({ ...(await original<typeof import("../src/services/account")>()), fetchAccount: calls.fetchAccount }));

const { DEVELOPER_AI, developerAiLedgerKeyFor } = await import("../src/services/ai/contract");
const { ledgerSwitchOn, verifyLedgerAccess, assertLedgerGrant } = await import("../src/services/ai/ledgerAccess");
const { clearSession, saveToken, sessionEpoch } = await import("../src/services/session");

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.clearAllMocks(); });

it("is compiled out of public builds: the flag is false without VITE_BILLIE_DEVELOPER_AI=1", async () => {
  expect(import.meta.env.VITE_BILLIE_DEVELOPER_AI).not.toBe("1");
  expect(DEVELOPER_AI).toBe(false);
  localStorage.setItem(developerAiLedgerKeyFor("owner-1"), "1");
  expect(ledgerSwitchOn("owner-1")).toBe(false);
  await expect(verifyLedgerAccess("owner-1")).rejects.toMatchObject({ code: "not_eligible", detail: "ledger_unavailable" });
  expect(() => assertLedgerGrant({ ownerKey: "owner-1", epoch: sessionEpoch(), generation: 0 })).toThrow(/not_eligible/);
  expect(calls.loadToken).not.toHaveBeenCalled();
  expect(calls.fetchAccount).not.toHaveBeenCalled();
});

it("every token save or clear starts a new session epoch", async () => {
  const start = sessionEpoch();
  await saveToken("synthetic-token");
  expect(sessionEpoch()).toBe(start + 1);
  await clearSession();
  expect(sessionEpoch()).toBe(start + 2);
});
