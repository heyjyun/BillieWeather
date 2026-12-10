// Desktop write actions for Receivables Intelligence 2.0 (docs/architecture/receivables-risk.md).
// Same bearer-token convention as src/insights/api.ts: every call goes to the person's own
// api/client/v1/finance/receivable_* endpoints (config/routes/receivables_intelligence.rb), which are
// the same token-authenticated routes the native apps already use for reads via webSync.ts — these are
// new write calls, never routed through webSync.ts (which stays GET-only; see test/privacy.test.ts).
// Every action here is record-keeping only (a payment you received, a bank-transaction match you
// reviewed, a promise a customer gave you, an internal collection hold, feedback on a prediction) and
// is only ever sent after the person explicitly confirms it in the UI (src/pages/Receivables.tsx) — none
// of these contact the customer or send any communication.
import {API_ORIGIN} from "../../services/account";

export class ReceivablesWriteError extends Error {
  constructor(readonly code: "unauthorized" | "network" | "unavailable" | "invalid" | "failed", readonly details?: string[]) {
    super(code);
    this.name = "ReceivablesWriteError";
  }
}

async function call(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}/api/client/v1/finance${path}`, {
      ...init,
      headers: {Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...init.headers},
      credentials: "omit",
      redirect: "error",
    });
  } catch {
    throw new ReceivablesWriteError("network");
  }
  if (response.status === 401) throw new ReceivablesWriteError("unauthorized");
  if (response.status === 404) throw new ReceivablesWriteError("unavailable");
  if (response.status === 422) {
    const body = (await response.json().catch(() => null)) as {error?: string; details?: string[]} | null;
    throw new ReceivablesWriteError("invalid", body?.details ?? (body?.error ? [body.error] : undefined));
  }
  if (!response.ok) throw new ReceivablesWriteError("failed");
  return response;
}

export interface ReceivableInvoiceWriteResult {
  invoice: {
    id: number;
    status?: string;
    outstanding_amount?: string;
    promised_payment_on: string | null;
    promised_payment_amount: string | null;
    collection_hold_until: string | null;
    hold_reason: string | null;
  };
  payment_id?: number;
}

const invoiceCall = async (token: string, invoiceId: number, path: string, init: RequestInit = {}): Promise<ReceivableInvoiceWriteResult> => {
  const response = await call(token, `/receivable_invoices/${invoiceId}${path}`, init);
  return (await response.json()) as ReceivableInvoiceWriteResult;
};

/**
 * A new id for one "record payment" action (8 to 64 characters of A-Z a-z 0-9 . _ : -, as the server requires).
 * The caller keeps it for as long as it is sending the same payment, so a retry after a timeout or a second tap
 * reaches the server with the id of the first attempt.
 */
export function newPaymentRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Records a payment actually received against this invoice. A partial payment leaves the invoice open for the remainder — the server decides fulfillment, this never assumes full settlement.
 *
 * `clientRequestId` makes the call safe to repeat: the server records one payment per id and answers a repeat
 * with the payment it already stored. Without it, a request that reached the server but whose answer was lost
 * would be recorded again on retry (PWA-156).
 */
export function recordPayment(token: string, invoiceId: number, payment: {amount: string; receivedOn?: string; note?: string; ledgerTransactionId?: number; clientRequestId: string}): Promise<ReceivableInvoiceWriteResult> {
  return invoiceCall(token, invoiceId, "/payment", {
    method: "POST",
    body: JSON.stringify({amount: payment.amount, received_on: payment.receivedOn, note: payment.note, ledger_transaction_id: payment.ledgerTransactionId, client_request_id: payment.clientRequestId}),
  });
}

export function writeOffInvoice(token: string, invoiceId: number, writeOff: {on?: string; reason?: string}): Promise<ReceivableInvoiceWriteResult> {
  return invoiceCall(token, invoiceId, "/write_off", {method: "POST", body: JSON.stringify({on: writeOff.on, reason: writeOff.reason})});
}

export function recordPaymentPromise(token: string, invoiceId: number, promise: {on: string; amount?: string; note?: string}): Promise<ReceivableInvoiceWriteResult> {
  return invoiceCall(token, invoiceId, "/promise", {method: "POST", body: JSON.stringify({on: promise.on, amount: promise.amount, note: promise.note})});
}

export function markPromiseMissed(token: string, invoiceId: number): Promise<ReceivableInvoiceWriteResult> {
  return invoiceCall(token, invoiceId, "/promise_missed", {method: "POST", body: "{}"});
}

export function placeCollectionHold(token: string, invoiceId: number, hold: {reason: string; until?: string}): Promise<ReceivableInvoiceWriteResult> {
  return invoiceCall(token, invoiceId, "/hold", {method: "POST", body: JSON.stringify({reason: hold.reason, until: hold.until})});
}

export function releaseCollectionHold(token: string, invoiceId: number): Promise<ReceivableInvoiceWriteResult> {
  return invoiceCall(token, invoiceId, "/hold", {method: "DELETE"});
}

/**
 * Subjective feedback on the prediction the person is actually looking at — always tied to the
 * specific `prediction_snapshot_id` that invoice's row carries right now (see
 * `ReceivableInvoice.prediction_snapshot_id` in ./api.ts), never a snapshot guessed or re-fetched
 * later, so feedback can never drift onto a different (e.g. staler or newer) prediction than the one
 * actually shown.
 */
export async function submitPredictionFeedback(token: string, feedback: {predictionSnapshotId: number; verdict: "accurate" | "too_optimistic" | "too_pessimistic" | "off"; reasons?: string[]; note?: string}): Promise<{id: number}> {
  const response = await call(token, "/receivable_prediction_feedbacks", {
    method: "POST",
    body: JSON.stringify({prediction_snapshot_id: feedback.predictionSnapshotId, verdict: feedback.verdict, reasons: feedback.reasons ?? [], note: feedback.note}),
  });
  return (await response.json()) as {id: number};
}

export interface MatchCandidateWriteResult {
  status: string;
  payment_id?: number;
}

const matchCall = async (token: string, candidateId: number, action: "confirm" | "reject" | "defer" | "reverse"): Promise<MatchCandidateWriteResult> => {
  const response = await call(token, `/receivable_match_candidates/${candidateId}/${action}`, {method: "POST", body: "{}"});
  return (await response.json()) as MatchCandidateWriteResult;
};

export const confirmMatchCandidate = (token: string, candidateId: number) => matchCall(token, candidateId, "confirm");
export const rejectMatchCandidate = (token: string, candidateId: number) => matchCall(token, candidateId, "reject");
export const deferMatchCandidate = (token: string, candidateId: number) => matchCall(token, candidateId, "defer");
/** Reverses a previously confirmed match. The server is responsible for correcting the derived payment, customer profile, evaluation and learning evidence that the original confirmation produced. */
export const reverseMatchCandidate = (token: string, candidateId: number) => matchCall(token, candidateId, "reverse");
