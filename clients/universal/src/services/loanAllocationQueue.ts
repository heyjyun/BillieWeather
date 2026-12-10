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
  state: "queued" | "conflict";
  /** Why a command became a conflict: `http_<status>` or `server_error` (attempts used up). */
  reason?: string;
  /** Deliveries the server failed (5xx or an unreadable receipt); bounded by MAX_SERVER_ATTEMPTS. */
  attempts?: number;
};
/** A command the server keeps failing stops holding up the rest after this many tries. */
export const MAX_SERVER_ATTEMPTS = 5;
/**
 * How a failed delivery is handled:
 * - "stop": the network, an expired login (401), a timeout or rate limit (408/425/429). Nothing is wrong with
 *   the command; every command after it would fail the same way. It stays queued and the run ends.
 * - "server": a 5xx or an unreadable receipt. Retried (the client_key makes a replay safe), but counted.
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
      WHERE key=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND json_extract(value,'$.state')='conflict' AND json_extract(value,'$.command.client_key')=?)`,
      params: [id, commandKey, cache(owner), commandKey, clientKey],
    },
    {
      sql: "DELETE FROM settings WHERE key=? AND json_extract(value,'$.command.client_key')=? AND json_extract(value,'$.state')='conflict'",
      params: [commandKey, clientKey],
    },
  ]);
}
export async function deliverCloudLoans(
  store: FinanceStore,
  owner: string,
  getToken: () => string | null,
) {
  const { queue } = await queuedCloudLoans(store, owner);
  for (const row of queue) {
    if (row.state !== "queued") continue;
    const token = getToken();
    if (!token) return;
    await assertOwner(store, owner);
    const queueKey = key(owner, row.card.event_id),
      request = row.command.client_key;
    try {
      await sendCloudAllocation(token, row.command);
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
      // Lost response, expired login or unavailable network retains the original command.
      if (kind === "stop") throw error;
      const attempts = (row.attempts ?? 0) + 1;
      if (kind === "server" && attempts < MAX_SERVER_ATTEMPTS) {
        // Probably the server, not this command: keep it first in line for the next run.
        await store.sql.execute(
          "UPDATE settings SET value=json_set(value,'$.attempts',?) WHERE key=? AND json_extract(value,'$.command.client_key')=?",
          [attempts, queueKey, request],
        );
        throw error;
      }
      const reason =
        kind === "conflict" && error instanceof LoanAllocationResponseError
          ? "http_" + error.status
          : "server_error";
      await store.sql.execute(
        "UPDATE settings SET value=json_set(value,'$.state','conflict','$.reason',?,'$.attempts',?) WHERE key=? AND json_extract(value,'$.command.client_key')=?",
        [reason, attempts, queueKey, request],
      );
    }
  }
}
