// The Tax snapshot ("tax-snapshot/1") the native Tax pages render: one tax year and taxpayer, produced by
// app/controllers/client_api/v1/tax_controller.rb with the website's own services (Tax::Assessment, Profile,
// Ledger, Planning, Readiness). Labels arrive translated; amounts are decimal strings; unknown is null.
// The app never invents a value that is missing here; local calculation (./engine.ts) only replays `engine`.

export const TAX_SNAPSHOT_SCHEMA = "tax-snapshot/1";

export interface Labelled { code: string; label: string }
export interface Option { value: string; label: string }

export interface TaxFact {
  key: string; label: string; type: "boolean" | "enum" | "jurisdiction" | "integer" | "money" | "string";
  dimension: string; consequential: boolean; relevant: boolean;
  value: string | number | boolean | null; value_label: string | null;
  status: string; status_label: string; answered: boolean;
  source?: string | null; source_label?: string | null; options?: Option[];
  conflicts: Array<{ value: unknown; value_label: string | null; source_label: string | null }>;
}

export interface TaxStep { code: string; label: string; amount: string; source_url: string | null }

export interface EstimatedPayments {
  required: boolean; threshold: string; safe_harbor: string; safe_harbor_basis: string;
  due_dates: string[]; upcoming: string[]; per_installment: string | null; source_url: string | null;
}

export interface PaymentPosition {
  paid: string; withholding: string; remaining: string; payments_excluded_currency: number;
  estimated_payments: EstimatedPayments; monthly_reserve: string | null;
}

export interface TaxAssessment {
  status: "estimate" | "conditional" | "incomplete" | "unsupported"; status_label: string; status_help: string;
  jurisdiction?: string | null; currency?: string; filing_status?: string; computed_at?: string;
  rule_pack?: { id: string; version: string }; verification_status?: string; review_status?: string;
  results?: Record<string, string | null>; position?: PaymentPosition;
  steps: TaxStep[];
  inputs: Record<string, { value: string | null; source?: string | null; status: string; fact?: string; year_to_date?: string; factor?: string; label: string; status_label: string; source_label: string | null }>;
  assumptions: Labelled[]; missing: Array<{ key: string; label: string }>; not_calculated: Labelled[]; review_reasons: Labelled[];
  sources: Array<{ title: string; url: string; retrieved_on?: string }>;
  authority?: { name: string; authority: string; authority_url: string } | null; supported_years?: number[];
}

/** Exactly what packages/tax-knowledge's calculate() needs to reproduce the estimate on this device. */
export interface TaxEngineInputs {
  rule_pack: { id: string; version: string; tax_year: number; jurisdiction: string } | null;
  calculable: boolean; filing_status: string | null; wages: string | null; se_net: string | null;
  aged_or_blind_count: number; withholding: string | null; paid: string | null;
}

export interface ReviewTransaction {
  id: number; date: string; description: string; amount: string; currency: string | null; category: string | null;
  tax_class: string; tax_class_label: string; suggested_treatment: string; treatment_label: string;
  review_status: "suggested" | "needs_review"; status_label: string; confidence: number | null;
  confidence_tier: "learned" | "matched" | "weak" | null; confidence_tier_label: string | null; business_pct: number | null;
}

export interface TaxScenario {
  id: string; type: string; type_label: string; amount: string; name?: string | null; status: string; status_label: string;
  base_status: string; cash_effect: string; tax_before?: string; tax_after?: string; tax_delta?: string; after_tax_effect?: string;
  marginal_rate?: string; assumptions: Labelled[];
}

export interface TaxSnapshot {
  schema: typeof TAX_SNAPSHOT_SCHEMA;
  generated_at: string; locale: string; revision: number; year: number; years: number[];
  subject: { id: string; kind: string; label: string; primary: boolean };
  subjects: Array<{ id: string; kind: string; label: string; primary: boolean }>;
  currency: string | null;
  profile: { jurisdiction: string | null; classifications: Labelled[]; tabs: Record<string, string[]>; facts: TaxFact[]; contradictions: number };
  questions: Array<{ key: string; label: string; reason: string; reason_label: string }>;
  assessment: TaxAssessment;
  engine: TaxEngineInputs;
  ledger: { currency: string | null; counts: Record<string, number>; excluded_currency: number; truncated: boolean; totals: Record<string, string>;
    deductions: Array<{ tax_class: string; label: string; treatment: string; treatment_label: string; total: string; count: number; in_calculation: boolean }>;
    standard_deduction: string | null };
  review: { total: number; confirmed: number; transactions: ReviewTransaction[] };
  tax_classes: Array<{ value: string; label: string; treatment: string; in_calculation: boolean }>;
  scenarios: TaxScenario[];
  scenario_types: Array<{ value: string; label: string; input: "wages" | "se_net" | null; sign: number; cash: number }>;
  opportunities: Array<{ code: string; kind: string; kind_label: string; title: string; body: string; source_url?: string; reasons?: string[] }>;
  obligations: { estimated: EstimatedPayments | null; yours: Array<{ id: string; title: string; due_on: string; status: string }> };
  payments: Array<{ id: string; kind: string; kind_label: string; amount: string; currency: string | null; paid_on: string; source: string; source_label: string }>;
  documents: Array<{ doc_type: string; form: string | null; label: string; status: string; status_label: string }>;
  readiness: { score: number; suggested_total: number; items: Array<{ code: string; status: string; status_label: string; label: string; count?: number }> };
  coverage: { jurisdiction: string | null; supported_years: number[]; calculates: boolean; rule_pack?: { id: string; version: string; effective_from: string; effective_to: string; verification_status: string; review_status: string };
    calculated?: string[]; explained_not_calculated?: string[]; unsupported?: string[] };
  history: Array<{ revision: number; action: string; label: string; saved_at: string | null }>;
  labels: { steps: Record<string, string>; inputs: Record<string, string>; disclaimer: string; scenarios_disclaimer: string; obligations_disclaimer: string; payments_disclaimer: string; ledger_note: string };
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The snapshot, or null when the value is not a tax-snapshot/1 this build can render (never half-rendered). */
export function parseSnapshot(value: unknown): TaxSnapshot | null {
  if (!isObject(value) || value.schema !== TAX_SNAPSHOT_SCHEMA) return null;
  if (!Number.isSafeInteger(value.revision) || !Number.isSafeInteger(value.year) || typeof value.generated_at !== "string") return null;
  if (!isObject(value.subject) || typeof value.subject.id !== "string" || !Array.isArray(value.subjects) || !Array.isArray(value.years)) return null;
  if (!isObject(value.profile) || !Array.isArray(value.profile.facts) || !isObject(value.assessment) || typeof value.assessment.status !== "string") return null;
  if (!Array.isArray(value.assessment.steps) || !isObject(value.engine) || !isObject(value.review) || !Array.isArray(value.review.transactions)) return null;
  for (const key of ["questions", "tax_classes", "scenarios", "scenario_types", "opportunities", "payments", "documents", "history"]) if (!Array.isArray(value[key])) return null;
  for (const key of ["ledger", "obligations", "readiness", "coverage", "labels"]) if (!isObject(value[key])) return null;
  return value as unknown as TaxSnapshot;
}
