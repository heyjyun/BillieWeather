// Read-only Receivables Risk Analysis from the website (GET /api/client/v1/finance/receivables).
// Contract: docs/architecture/receivables-risk.md. Probabilities are uncalibrated estimates or null
// (insufficient payment history); the app never fills them in itself.
import { AccountError, API_ORIGIN, networkFailure } from "../../services/account";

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
}

export interface ReceivablesAnalysis {
  status: "ok" | "insufficient_data";
  as_of: string;
  currency: string;
  totals: Record<string, string | number | null>;
  aging: Array<{ bucket: string; count: number; amount: string }>;
  invoices: ReceivableInvoice[];
  customers: Array<{ id: number; name: string; outstanding: string; risk_level: string; confidence: string; history: { status: string; settled_count: number } }>;
  model: { name: string; calibrated: false; minimum_settled_invoices: number };
}

/** null when the feature is off on this server (404). */
export async function fetchReceivables(token: string, signal?: AbortSignal): Promise<ReceivablesAnalysis | null> {
  let response: Response;
  try {
    response = await fetch(API_ORIGIN + "/api/client/v1/finance/receivables", {
      signal, cache: "no-store", credentials: "omit",
      headers: { Accept: "application/json", Authorization: "Bearer " + token },
    });
  } catch {
    throw new AccountError(networkFailure());
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new AccountError(response.status === 401 ? "unauthorized" : "unknown");
  const body = await response.json() as Partial<ReceivablesAnalysis> | null;
  if (!body || !Array.isArray(body.invoices) || !body.totals || !body.model) throw new AccountError("unknown");
  return body as ReceivablesAnalysis;
}

/** "42%" or "Insufficient data" (never a made-up number). */
export const percent = (value: number | null) => (value === null ? "Insufficient data" : `${Math.round(value * 100)}%`);
