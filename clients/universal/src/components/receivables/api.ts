// Read-only Receivables Risk Analysis from the website (the finance receivables endpoint).
// Contract: docs/architecture/receivables-risk.md. Probabilities are uncalibrated estimates or null
// (insufficient payment history); the app never fills them in itself.
// The request goes through the reviewed read-only website download (src/services/webSync.ts).
import { AccountError } from "../../services/account";
import { fetchReceivablesData } from "../../services/webSync";

export type Classification = "current" | "overdue" | "temporary_non_collection" | "bad_debt" | "paid";

export interface ReceivableInvoice {
  id: number;
  number: string | null;
  customer_name: string;
  currency: string;
  amount_due: string;
  amount_due_base: string;
  due_date: string;
  days_overdue: number;
  classification: Classification;
  probability_collect_30: number | null;
  probability_collect_60: number | null;
  probability_collect_90: number | null;
  estimated_collection_date: string | null;
  risk_level: string;
  confidence: string | null;
  calibrated: false;
  promised_payment_on?: string | null;
  promised_payment_amount?: string | null;
  // The exact Finance::ReceivablePredictionSnapshot id behind this row's probabilities right now.
  // Prediction feedback (writeApi.ts#submitPredictionFeedback) must reference this id, never a
  // snapshot fetched separately or later, so feedback always matches what was actually shown.
  prediction_snapshot_id?: number | null;
  collection_hold_until?: string | null;
  hold_reason?: string | null;
}

// Receivables Intelligence 2.0 (docs/architecture/receivables-risk.md successor). This analysis
// payload itself is still fetched read-only through webSync.ts, same as the rest of this file; the
// person's actions on a pending match, prediction feedback, a promise or a hold go through the
// separate authenticated write calls in ./writeApi.ts (never through webSync.ts), available on
// Desktop the same as on the website.
export interface ReceivablesPendingMatch {
  id: number;
  invoice_id: number;
  customer_name: string;
  transaction_description: string;
  transaction_amount: string;
  transaction_booked_on: string;
}

export interface ReceivablesCustomerObservation {
  key: string;
  params?: Record<string, number>;
}

export interface ReceivablesCustomerIntelligence {
  promise_fulfillment_rate: number | null;
  write_off_rate: number | null;
  recent_behavior: "deteriorating" | "improving" | "stable" | "insufficient_data";
  observations: ReceivablesCustomerObservation[];
}

export interface ReceivablesHorizonMetrics {
  status: "ok" | "insufficient_data";
  sample_size: number;
  brier_score?: number;
  predicted_collection_rate?: number;
  observed_collection_rate?: number;
  estimated_loss?: string;
  realized_loss?: string;
}

export interface ReceivablesEvaluation {
  model_version: string;
  generated_predictions: number;
  scored_predictions: number;
  prediction_coverage: number | null;
  by_horizon: Record<"30" | "60" | "90", ReceivablesHorizonMetrics>;
}

export interface ReceivablesAnalysis {
  status: "ok" | "insufficient_data";
  as_of: string;
  currency: string;
  totals: Record<string, string | number | null>;
  aging: Array<{ bucket: string; count: number; amount: string }>;
  invoices: ReceivableInvoice[];
  customers: Array<{ id: number; name: string; outstanding: string; risk_level: string; confidence: string; history: { status: string; settled_count: number }; intelligence?: ReceivablesCustomerIntelligence }>;
  pending_payment_matches?: ReceivablesPendingMatch[];
  evaluation?: ReceivablesEvaluation;
  model: { name: string; calibrated: false; minimum_settled_invoices: number };
}

/** null when the feature is off on this server (404). */
export async function fetchReceivables(token: string, signal?: AbortSignal): Promise<ReceivablesAnalysis | null> {
  const body = await fetchReceivablesData(token, signal) as Partial<ReceivablesAnalysis> | null;
  if (body === null) return null;
  if (!body || !Array.isArray(body.invoices) || !body.totals || !body.model) throw new AccountError("unknown");
  return body as ReceivablesAnalysis;
}
