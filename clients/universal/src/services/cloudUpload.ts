// The one place a statement leaves the device, and only when the person starts a transfer
// from a local database into the cloud on the Data page (or ticks "also keep in the cloud").
// One statement per request, to the person's own account; never anything automatic.
import { centsToDecimalString } from "@billie/finance-core";
import { API_ORIGIN, AccountError } from "./account";
import { TRANSFER_CONTRACT_VERSION, wireLink, wireRow, type TransferRefusalReason } from "./financialTransfer";
import type { TransferStatement } from "./store";

const ENDPOINT = `${API_ORIGIN}/api/client/v1/finance/statements`;

export interface UploadResult {
  id: number | null;
  created: boolean;
  /** The server refused the statement because it cannot store one of its rows as stated; nothing was written. */
  refusal?: { reason: TransferRefusalReason; rows: number };
  /** Relationships whose other end is not in the cloud, and reconciliation states that start over there. */
  relationshipsDropped?: number;
  reconciliationReset?: number;
}

/** What a version 2 server answers when it will not store the statement (HTTP 422). */
const REFUSALS: readonly string[] = ["unsupported_contract_version", "unrepresentable", "settlement_evidence_missing", "settlement_mismatch", "settlement_refused", "relationship_refused", "invalid_dimension"];

/** Sends one statement. `created` is false when the cloud already had that file, or already had
 *  every one of its rows (the server then creates no statement, so `id` is null).
 *  `contract` is the transfer contract version the server accepts (cloudTransferRead.fetchTransferContract):
 *  with 2 every row carries its lifecycle, currency, settlements and relationships; with 1 the caller has
 *  already made sure the statement has none of those to lose. */
export async function uploadStatement(token: string, statement: TransferStatement, contract: 1 | 2 = 1): Promise<UploadResult> {
  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        statement: {
          ...(contract === 2 ? { contract_version: TRANSFER_CONTRACT_VERSION, links: (statement.links ?? []).map(wireLink) } : {}),
          filename: statement.filename, currency: statement.currency, sha256: statement.sha256,
          closing_balance: statement.closingBalanceCents === null ? null : centsToDecimalString(statement.closingBalanceCents),
          closing_balance_on: statement.closingBalanceOn,
          // Bank, last four digits and kind only (never a full number), so the website files the
          // statement under the same account as its own imports of that account.
          ...(statement.account ? { account: { institution: statement.account.institution, last4: statement.account.last4, kind: statement.account.kind } } : {}),
          // The rows' categories and their ancestors, parents first (name, parent, kind only), so the
          // website creates the missing ones in the same place of the tree. Older servers ignore it.
          ...(statement.categories?.length ? { categories: statement.categories.map((category) => ({ name: category.name, parent: category.parent, kind: category.kind })) } : {}),
          transactions: statement.rows.map((row) => ({
            booked_on: row.bookedOn, description: row.description, amount: centsToDecimalString(row.amountCents),
            category: row.category, tax_review: row.taxReview, excluded: row.excluded,
            kind: row.kind, original_description: row.originalDescription,
            ...(contract === 2 ? wireRow(row) : {}),
          })),
        },
      }),
      credentials: "omit",
      cache: "no-store",
    });
  } catch {
    throw new AccountError("offline");
  }
  const json = (await response.json().catch(() => ({}))) as { id?: number; created?: boolean; error?: string; rows?: unknown; contract_version?: number; relationships_dropped?: number; reconciliation_reset?: number };
  if (response.status === 401) throw new AccountError("unauthorized");
  if (response.status === 429) throw new AccountError("rate_limited");
  // 409 means two different things: every row is already in the cloud (nothing to add, so the
  // statement is skipped like an identical file), or the book currencies differ (a real error).
  if (response.status === 409 && json.error === "all_duplicates") return { id: null, created: false };
  if (response.status === 409) throw new AccountError("invalid", "currency_mismatch");
  if (contract === 2 && response.status === 422 && REFUSALS.includes(String(json.error))) {
    const rows = Array.isArray(json.rows) ? json.rows : [];
    const reason = rows.length > 0 && typeof (rows[0] as { reason?: unknown })?.reason === "string" && json.error === "unrepresentable" ? (rows[0] as { reason: string }).reason : String(json.error);
    return { id: null, created: false, refusal: { reason: reason as TransferRefusalReason, rows: rows.length } };
  }
  if (!response.ok) throw new AccountError("unknown");
  // A version 2 upload must be answered as version 2: anything else means the lifecycle was not read.
  if (contract === 2 && json.contract_version !== TRANSFER_CONTRACT_VERSION) throw new AccountError("unknown");
  return { id: Number(json.id), created: json.created === true, relationshipsDropped: Number(json.relationships_dropped ?? 0), reconciliationReset: Number(json.reconciliation_reset ?? 0) };
}
