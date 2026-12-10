import {
  currencyExponent,
  decimalToMinor,
  minorToDecimalString,
} from "@billie/finance-core";
import {
  fetchCloudLoans,
  LoanAllocationResponseError,
  sendCloudAllocation,
  type AllocationCommand,
  type CloudPendingLoan,
} from "./cloudLoanAllocations";
import { randomId } from "./ids";
import type { FinanceStore } from "./store";

type QueueRow = {
  card: CloudPendingLoan;
  command: AllocationCommand;
  /**
   * - "queued": waiting for delivery (possibly after a failed try: see `attempts`, `retry_at`).
   * - "conflict": the website refused this command as sent (a 4xx). It can only be discarded and reviewed again.
   * - "held": the website kept failing (5xx or an unreadable receipt) MAX_SERVER_ATTEMPTS times. Nothing is known
   *   to be wrong with the command, so it is never discarded for the person: they can send it again
   *   (`requeueCloudLoan`; the client_key makes a replay safe) or discard it. It is skipped by automatic delivery.
   */
  state: "queued" | "conflict" | "held";
  /** Why a command left the queue: `http_<status>` (conflict) or `server_error` (held). */
  reason?: string;
  /** Deliveries the server failed (5xx or an unreadable receipt); bounded by MAX_SERVER_ATTEMPTS. */
  attempts?: number;
  /** Automatic delivery does not try this command again before this time (ISO 8601); a manual retry does. */
  retry_at?: string;
};
/** A command the server keeps failing is set aside ("held") after this many tries. */
export const MAX_SERVER_ATTEMPTS = 5;
/** After this many server failures in a row the website itself is failing: the run ends without spending
 * an attempt on every other command. */
export const MAX_CONSECUTIVE_SERVER_FAILURES = 2;
/** Wait before the next automatic try of a command the server failed: 30 s, 1 min, 2 min, 4 min (capped at 15 min). */
export const retryDelayMs = (attempts: number) => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 900_000);
/**
 * How a failed delivery is handled:
 * - "stop": the network, an expired login (401), a timeout or rate limit (408/425/429). Nothing is wrong with
 *   the command; every command after it would fail the same way. It stays queued, no attempt is counted and the
 *   run ends.
 * - "server": a 5xx or an unreadable receipt. Retried later (the client_key makes a replay safe) and counted;
 *   the commands after it are still delivered in the same run.
 * - "conflict": any other 4xx (400, 403, 404, 409, 413, 422, ...). The server will never accept this command
 *   as sent; it becomes a conflict the person can discard, and the rest of the queue is still delivered.
 */
function failureKind(error: unknown): "stop" | "server" | "conflict" {
  if (error instanceof LoanAllocationResponseError) {
    if ([401, 408, 425, 429].includes(error.status)) return "stop";
    if (error.status >= 500) return "server";
    if (error.status >= 400) return "conflict";
    return "server";
  }
  if (error instanceof SyntaxError || (error instanceof Error && error.message === "invalid_cloud_loan_receipt")) return "server";
  return "stop";
}
const prefix = (owner: string) =>
  "cloud_loan_allocation:" + encodeURIComponent(owner) + ":";
const cache = (owner: string) => prefix(owner) + "review";
const key = (owner: string, id: number) => prefix(owner) + "command:" + id;
async function assertOwner(store: FinanceStore, owner: string) {
  if (!owner || (await store.owner()) !== owner)
    throw new Error("wrong_cloud_book");
}
export async function queuedCloudLoans(store: FinanceStore, owner: string) {
  await assertOwner(store, owner);
  const root = prefix(owner) + "command:";
  const rows = await store.sql.select<{ value: string }>(
    "SELECT value FROM settings WHERE substr(key,1,?)=? ORDER BY key",
    [root.length, root],
  );
  const cached = await store.ledger.setting(cache(owner));
  return {
    cards: cached ? (JSON.parse(cached) as CloudPendingLoan[]) : [],
    queue: rows.map((row) => JSON.parse(row.value) as QueueRow),
  };
}
export async function refreshCloudLoans(
  store: FinanceStore,
  owner: string,
  token: string,
) {
  await assertOwner(store, owner);
  const cards = await fetchCloudLoans(token, owner);
  await store.sql.execute(
    "INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key='owner_account_id' AND value=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [cache(owner), JSON.stringify(cards), owner],
  );
  return queuedCloudLoans(store, owner);
}
export function remainingCloudPrincipal(
  card: CloudPendingLoan,
  interest: string,
  fees?: string,
  escrow?: string,
): string | null {
  const exponent = currencyExponent(card.currency);
  const total = decimalToMinor(card.payment, exponent);
  if (!total.ok || !interest) return null;
  let remaining = total.minor;
  for (const value of [interest, fees || "0", escrow || "0"]) {
    if (!/^\d{1,13}(?:\.\d{1,4})?$/.test(value)) return null;
    const part = decimalToMinor(value, exponent);
    // The Website repayment recorder currently persists at most two fraction digits.
    if (!part.ok || !decimalToMinor(value, Math.min(exponent, 2)).ok)
      return null;
    remaining -= part.minor;
  }
  return remaining >= 0 ? minorToDecimalString(remaining, exponent) : null;
}
export async function enqueueCloudLoan(
  store: FinanceStore,
  owner: string,
  card: CloudPendingLoan,
  interest: string,
  fees?: string,
  escrow?: string,
) {
  const { cards, queue } = await queuedCloudLoans(store, owner);
  if (
    !cards.some(
      (c) => c.event_id === card.event_id && c.revision === card.revision,
    ) ||
    queue.some((q) => q.card.event_id === card.event_id)
  )
    throw new Error("cloud_loan_changed");
  if (remainingCloudPrincipal(card, interest, fees, escrow) === null)
    throw new Error("invalid_allocation");
  const command: AllocationCommand = {
    event_id: card.event_id,
    revision: card.revision,
    client_key: randomId(),
    interest,
    ...(fees ? { fees } : {}),
    ...(escrow ? { escrow } : {}),
    confirmed: true,
  };
  // Recheck the displayed cloud revision and local file owner in the write, not just before it.
  const result = await store.sql.execute(
    `INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key='owner_account_id' AND value=?)
    AND EXISTS(SELECT 1 FROM settings s,json_each(s.value) r WHERE s.key=? AND json_extract(r.value,'$.event_id')=? AND json_extract(r.value,'$.revision')=?)`,
    [
      key(owner, card.event_id),
      JSON.stringify({ card, command, state: "queued" }),
      owner,
      cache(owner),
      card.event_id,
      card.revision,
    ],
  );
  if (result.rowsAffected !== 1) throw new Error("cloud_loan_changed");
}
export async function discardCloudLoan(
  store: FinanceStore,
  owner: string,
  id: number,
  clientKey: string,
) {
  await assertOwner(store, owner);
  const commandKey = key(owner, id);
  await store.sql.transaction([
    {
      sql: `UPDATE settings SET value=COALESCE((SELECT json_group_array(json(r.value)) FROM json_each(settings.value) r
      WHERE json_extract(r.value,'$.event_id')<>? OR json_extract(r.value,'$.revision')<>(SELECT json_extract(value,'$.command.revision') FROM settings WHERE key=?)),'[]')
      WHERE key=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND json_extract(value,'$.state') IN ('conflict','held') AND json_extract(value,'$.command.client_key')=?)`,
      params: [id, commandKey, cache(owner), commandKey, clientKey],
    },
    {
      sql: "DELETE FROM settings WHERE key=? AND json_extract(value,'$.command.client_key')=? AND json_extract(value,'$.state') IN ('conflict','held')",
      params: [commandKey, clientKey],
    },
  ]);
}
/** Puts a held command back in the queue (the person asked to send it again). The same client_key is replayed,
 * so a command the website did apply before failing is answered as a replay, never applied twice. */
export async function requeueCloudLoan(
  store: FinanceStore,
  owner: string,
  id: number,
  clientKey: string,
) {
  await assertOwner(store, owner);
  await store.sql.execute(
    "UPDATE settings SET value=json_remove(json_set(value,'$.state','queued','$.attempts',0),'$.reason','$.retry_at') WHERE key=? AND json_extract(value,'$.command.client_key')=? AND json_extract(value,'$.state')='held'",
    [key(owner, id), clientKey],
  );
}
/**
 * Delivers queued commands in key order. `force` (the person pressed "retry") ignores `retry_at`.
 * Rejects with the first failure when anything could not be delivered, after every deliverable command was tried.
 */
export async function deliverCloudLoans(
  store: FinanceStore,
  owner: string,
  getToken: () => string | null,
  options: { force?: boolean; now?: () => number } = {},
) {
  const now = options.now ?? Date.now;
  const { queue } = await queuedCloudLoans(store, owner);
  let firstFailure: unknown;
  let consecutive = 0;
  for (const row of queue) {
    if (row.state !== "queued") continue;
    if (!options.force && row.retry_at && Date.parse(row.retry_at) > now()) continue;
    const token = getToken();
    if (!token) break;
    await assertOwner(store, owner);
    const queueKey = key(owner, row.card.event_id),
      request = row.command.client_key;
    try {
      await sendCloudAllocation(token, row.command);
      consecutive = 0;
      // Remove the card only if its cached revision still matches what was actually allocated.
      const review = cache(owner);
      await store.sql.transaction([
        {
          sql: "DELETE FROM settings WHERE key=? AND json_extract(value,'$.command.client_key')=?",
          params: [queueKey, request],
        },
        {
          sql: `UPDATE settings SET value=COALESCE((SELECT json_group_array(json(r.value)) FROM json_each(settings.value) r
          WHERE json_extract(r.value,'$.event_id')<>? OR json_extract(r.value,'$.revision')<>?),'[]') WHERE key=?`,
          params: [row.card.event_id, row.card.revision, review],
        },
      ]);
    } catch (error) {
      const kind = failureKind(error);
      // Lost response, expired login or unavailable network retains the original command, uncounted.
      if (kind === "stop") throw error;
      if (kind === "conflict") {
        consecutive = 0;
        await store.sql.execute(
          "UPDATE settings SET value=json_set(value,'$.state','conflict','$.reason',?) WHERE key=? AND json_extract(value,'$.command.client_key')=?",
          ["http_" + (error as LoanAllocationResponseError).status, queueKey, request],
        );
        continue;
      }
      firstFailure ??= error;
      const attempts = (row.attempts ?? 0) + 1;
      if (attempts < MAX_SERVER_ATTEMPTS)
        await store.sql.execute(
          "UPDATE settings SET value=json_set(value,'$.attempts',?,'$.retry_at',?) WHERE key=? AND json_extract(value,'$.command.client_key')=?",
          [attempts, new Date(now() + retryDelayMs(attempts)).toISOString(), queueKey, request],
        );
      else
        await store.sql.execute(
          "UPDATE settings SET value=json_remove(json_set(value,'$.state','held','$.reason','server_error','$.attempts',?),'$.retry_at') WHERE key=? AND json_extract(value,'$.command.client_key')=?",
          [attempts, queueKey, request],
        );
      consecutive += 1;
      if (consecutive >= MAX_CONSECUTIVE_SERVER_FAILURES) break;
    }
  }
  if (firstFailure !== undefined) throw firstFailure;
}
