// Developer AI Ledger Access: the authorization boundary for every device-AI execution that carries
// ledger-derived data (services/ai/router.ts#execute). DEVELOPER ONLY: imported by router.ts, which is
// reached only through dynamic imports behind DEVELOPER_AI.
//
// No caller-supplied admin flag is trusted here. Access needs, at the moment of the check:
//   1. a Mac Dev app build (DEVELOPER_AI, replaced at build time);
//   2. the current session token (services/session.ts#loadToken), and a fresh authenticated account
//      answer for it (services/account.ts#fetchAccount, GET /account) with `development_operator: true`.
//      The server derives that flag from `User#developer?` (BILLIE_ADMIN_OWNER_IDS) and sends it only in Rails development;
//   3. the per-account ledger switch on, read for the account the SERVER named, never a caller's key.
// Any failure (no token, offline, network error, non-OK answer, not an operator, other account, switch
// off) refuses with `not_eligible` and a `ledger_*` detail before any ledger data is handed over.
//
// The server answer is cached for LEDGER_ACCESS_TTL_MS per (token, session epoch) for the cheap early
// checks only: router.ts asks with `fresh` right before a provider is called and right before an answer is
// returned, so revocation on the server stops the next send and withholds an answer in flight. The cache is dropped on every token save or clear (sign-in, account
// switch, sign-out, expiry: session.ts bumps its epoch) and by clearLedgerAccessCache().
import { fetchAccount, type Account } from "../account";
import { loadToken, sessionEpoch } from "../session";
import { AiProviderError, DEVELOPER_AI, developerAiLedgerEvent, developerAiLedgerKeyFor } from "./contract";

export const LEDGER_ACCESS_TTL_MS = 30_000;

export type LedgerDenial = "ledger_unavailable" | "ledger_no_session" | "ledger_unverified" | "ledger_not_operator"
  | "ledger_account_mismatch" | "ledger_switch_off";

/** Proof of one successful check. Holds no token. Only valid while its session epoch and cache generation last. */
export interface LedgerGrant { readonly ownerKey: string; readonly epoch: number; readonly generation: number }

const deny = (detail: LedgerDenial) => new AiProviderError("not_eligible", "not_eligible", detail);

/** The same account key the routes and the ledger switch are stored under (components/ai/shared.tsx#useRouteAccount). */
export const ownerKeyOf = (account: Pick<Account, "ownerId" | "email">) => account.ownerId ?? `email:${account.email.trim().toLowerCase()}`;

let generation = 0;
let cached: { token: string; epoch: number; generation: number; ownerKey: string; at: number } | null = null;
let inflight: { token: string; epoch: number; generation: number; promise: Promise<string> } | null = null;

/** Forgets every verification. Pending executions holding an older grant refuse at their next check. */
export function clearLedgerAccessCache() {
  generation += 1;
  cached = null;
  inflight = null;
  try { window.dispatchEvent(new Event(developerAiLedgerEvent)); } catch { /* no window */ }
}

/** Whether the ledger switch is on for this (server-confirmed) account. Default off. */
export function ledgerSwitchOn(ownerKey: string): boolean {
  if (!DEVELOPER_AI || !ownerKey) return false;
  try { return localStorage.getItem(developerAiLedgerKeyFor(ownerKey)) === "1"; } catch { return false; }
}

async function operatorFor(token: string, epoch: number, fresh: boolean): Promise<string> {
  const now = Date.now();
  if (!fresh && cached && cached.token === token && cached.epoch === epoch && cached.generation === generation &&
      now >= cached.at && now - cached.at < LEDGER_ACCESS_TTL_MS) return cached.ownerKey;
  cached = null;
  // A fresh check shares a request already out (it is at most one round trip old).
  if (inflight && inflight.token === token && inflight.epoch === epoch && inflight.generation === generation) return inflight.promise;
  const started = generation;
  const promise = (async () => {
    let fresh: Account;
    try { fresh = await fetchAccount(token); } catch { throw deny("ledger_unverified"); }
    if (fresh?.developmentOperator !== true) throw deny("ledger_not_operator");
    // Signed out, switched account or cleared while the request was out: this answer is for nobody.
    if (sessionEpoch() !== epoch || generation !== started) throw deny("ledger_unverified");
    const ownerKey = ownerKeyOf(fresh);
    cached = { token, epoch, generation, ownerKey, at: Date.now() };
    return ownerKey;
  })();
  inflight = { token, epoch, generation, promise };
  try { return await promise; } finally { if (inflight?.promise === promise) inflight = null; }
}

/**
 * Verifies, against the server, that the signed-in account may let device AI read its ledger now.
 * `expectedOwner`, when given, must be the account the server names (a route or caller for another
 * account is refused); `fresh` skips the cache. Resolves with a grant for `assertLedgerGrant`; rejects with `not_eligible`.
 */
export async function verifyLedgerAccess(expectedOwner?: string, { fresh = false }: { fresh?: boolean } = {}): Promise<LedgerGrant> {
  if (!DEVELOPER_AI) throw deny("ledger_unavailable");
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw deny("ledger_unverified");
  const epoch = sessionEpoch();
  const token = await loadToken().catch(() => null);
  if (!token) throw deny("ledger_no_session");
  if (sessionEpoch() !== epoch) throw deny("ledger_unverified");
  const ownerKey = await operatorFor(token, epoch, fresh);
  const grant: LedgerGrant = { ownerKey, epoch, generation };
  assertLedgerGrant(grant, expectedOwner);
  return grant;
}

/** Synchronous re-check between awaits: same session, cache not cleared, same account, switch still on. */
export function assertLedgerGrant(grant: LedgerGrant | null, expectedOwner?: string) {
  if (!DEVELOPER_AI) throw deny("ledger_unavailable");
  if (!grant || grant.epoch !== sessionEpoch() || grant.generation !== generation) throw deny("ledger_unverified");
  if (expectedOwner !== undefined && expectedOwner !== grant.ownerKey) throw deny("ledger_account_mismatch");
  if (!ledgerSwitchOn(grant.ownerKey)) throw deny("ledger_switch_off");
}
