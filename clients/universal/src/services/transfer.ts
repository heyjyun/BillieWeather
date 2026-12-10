// Moves data between two databases on the Data page: one local database to another, a local
// database up to the cloud, or the cloud down into a local database. It only ever adds what
// the target does not have (matched by statement file hash), so running a transfer twice is
// harmless, and it never deletes anything from either side.
//
// Local → local goes straight between the two files on this device; the cloud is touched only
// if "also keep in the cloud" is ticked.
import { AccountError } from "./account";
import { fetchTransferContract, readCloudTransfer } from "./cloudTransferRead";
import { uploadStatement } from "./cloudUpload";
import { inEvidenceOrder, isPlainRow, statementRefusal, type TransferRefusal } from "./financialTransfer";
import type { FinanceStore, StatementInventoryItem, TransferData } from "./store";

export type Endpoint = { kind: "local"; id: string } | { kind: "cloud" };

export const sameEndpoint = (a: Endpoint, b: Endpoint) => a.kind === b.kind && (a.kind === "cloud" || (b.kind === "local" && a.id === b.id));

export interface TransferContext {
  openStore: (id: string) => Promise<FinanceStore>;
  getToken: () => string | null;
  /** Called when a transfer involving the cloud finishes, so "Last Synced" can show it. */
  markCloudSynced?: () => void;
}

export interface TransferOutcome {
  statementsAdded: number;
  transactionsAdded: number;
  /** Statements the target already had. */
  skipped: number;
  /** Statements also kept in the cloud (local → local with the box ticked). */
  keptInCloud: number;
  /**
   * Statements that were not transferred because the destination cannot store one of their rows as the source
   * states it (docs/architecture/financial-transfer-contract.md). Nothing of them was written.
   */
  refused: TransferRefusal[];
  /** Relationships whose other end is not in the destination, and reconciliation states that start over there. */
  relationshipsDropped: number;
  reconciliationReset: number;
}

/** What a transfer would add: the source's statements the target doesn't have yet. */
export function previewTransfer(source: Array<Pick<StatementInventoryItem, "sha256" | "transactionCount">>, targetHashes: ReadonlySet<string>) {
  const missing = source.filter((item) => !targetHashes.has(item.sha256));
  return { statements: missing.length, transactions: missing.reduce((sum, item) => sum + item.transactionCount, 0), alreadyThere: source.length - missing.length };
}

interface Sent { added: number; transactions: number; skipped: number; refused: TransferRefusal[]; relationshipsDropped: number; reconciliationReset: number }

/** The cloud receives one statement at a time, so every allocation in a payout has to travel together. */
function splitPayoutRefusals(statements: TransferData["statements"]): Map<string, number> {
  const payouts = new Map<string, { statements: Set<string>; sources: Set<string>; rows: number; counts: Set<number | undefined> }>();
  const statementOfRow = new Map<string, string>();
  for (const statement of statements) {
    for (const row of statement.rows) {
      if (row.uuid) statementOfRow.set(row.uuid, statement.sha256);
      for (const part of row.allocations ?? []) {
        if (!part.settlement) continue;
        const payout = payouts.get(part.settlement) ?? { statements: new Set<string>(), sources: new Set<string>(), rows: 0, counts: new Set<number | undefined>() };
        payout.statements.add(statement.sha256);
        if (part.source) payout.sources.add(part.source);
        payout.rows += 1;
        payout.counts.add(part.settlement_parts);
        payouts.set(part.settlement, payout);
      }
    }
  }
  const refused = new Map<string, number>();
  for (const payout of payouts.values()) {
    if (payout.statements.size === 1 && payout.rows >= 2 && payout.counts.size === 1 && payout.counts.has(payout.rows)) continue;
    for (const source of payout.sources) {
      const hash = statementOfRow.get(source);
      if (hash) payout.statements.add(hash);
    }
    for (const hash of payout.statements) refused.set(hash, 0);
  }
  for (const statement of statements) {
    if (refused.has(statement.sha256)) refused.set(statement.sha256, statement.rows.length);
  }
  return refused;
}

/**
 * One statement per request. Each request is all-or-nothing on the server, and a statement the cloud already has
 * is skipped, so a transfer that stops half-way (offline, signed out) is finished by running it again.
 */
async function sendToCloud(token: string, data: TransferData): Promise<Sent> {
  const sent: Sent = { added: 0, transactions: 0, skipped: 0, refused: [], relationshipsDropped: 0, reconciliationReset: 0 };
  // Asked first: a server from before the contract would store a pending, cancelled or foreign-currency row as
  // a posted row in the statement's currency, so such a statement is not sent to it at all.
  const contract = (await fetchTransferContract(token)).includes(2) ? 2 : 1;
  const splitPayouts = splitPayoutRefusals(data.statements);
  for (const statement of inEvidenceOrder(data.statements)) {
    const split = splitPayouts.get(statement.sha256);
    if (split !== undefined) {
      sent.refused.push({ filename: statement.filename, sha256: statement.sha256, reason: "settlement_evidence_missing", rows: split });
      continue;
    }
    const refusal = statementRefusal(statement);
    if (refusal) { sent.refused.push(refusal); continue; }
    if (statement.rows.length === 0) continue;
    if (contract === 1) {
      const lost = statement.rows.filter((row) => !isPlainRow(row, statement.currency)).length;
      if (lost > 0) { sent.refused.push({ filename: statement.filename, sha256: statement.sha256, reason: "server_contract_too_old", rows: lost }); continue; }
    }
    const result = await uploadStatement(token, statement, contract);
    if (result.refusal) { sent.refused.push({ filename: statement.filename, sha256: statement.sha256, ...result.refusal }); continue; }
    if (result.created) {
      sent.added += 1;
      sent.transactions += statement.rows.length;
      sent.relationshipsDropped += contract === 1 ? (statement.links ?? []).length : result.relationshipsDropped ?? 0;
      sent.reconciliationReset += result.reconciliationReset ?? 0;
    } else sent.skipped += 1;
  }
  return sent;
}

export async function runTransfer(source: Endpoint, target: Endpoint, keepInCloud: boolean, context: TransferContext): Promise<TransferOutcome> {
  if (sameEndpoint(source, target)) throw new Error("A database cannot be copied onto itself.");
  const needsCloud = source.kind === "cloud" || target.kind === "cloud" || keepInCloud;
  const token = context.getToken();
  if (needsCloud && !token) throw new AccountError("unauthorized");

  const data = source.kind === "cloud" ? await readCloudTransfer(token!) : await (await context.openStore(source.id)).exportData();
  const omitted = data.statements.reduce((sum, statement) => sum + (statement.relationshipsOmitted ?? 0), 0);

  let outcome: TransferOutcome;
  if (target.kind === "cloud") {
    const sent = await sendToCloud(token!, data);
    outcome = { statementsAdded: sent.added, transactionsAdded: sent.transactions, skipped: sent.skipped, keptInCloud: 0, refused: sent.refused,
      relationshipsDropped: sent.relationshipsDropped + omitted, reconciliationReset: sent.reconciliationReset };
  } else {
    const merged = await (await context.openStore(target.id)).mergeData(data);
    outcome = { statementsAdded: merged.statementsAdded, transactionsAdded: merged.transactionsAdded, skipped: merged.skipped, keptInCloud: 0, refused: merged.refused ?? [],
      relationshipsDropped: (merged.relationshipsDropped ?? 0) + omitted, reconciliationReset: merged.reconciliationReset ?? 0 };
    if (keepInCloud && source.kind === "local") {
      const sent = await sendToCloud(token!, data);
      outcome.keptInCloud = sent.added;
      outcome.relationshipsDropped += sent.relationshipsDropped;
      outcome.reconciliationReset += sent.reconciliationReset;
      // The same statement may be refused by both destinations: it is reported once.
      for (const refusal of sent.refused) if (!outcome.refused.some((known) => known.sha256 === refusal.sha256)) outcome.refused.push(refusal);
    }
  }
  // "Last Synced" is recorded only here, after the person's explicit Sync Now has finished.
  for (const end of [source, target]) {
    if (end.kind === "local") await (await context.openStore(end.id)).markSynced();
    else context.markCloudSynced?.();
  }
  return outcome;
}
