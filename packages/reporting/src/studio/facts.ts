// Reports 2.0 — the Facts contract (schema "billie-report-facts/1") and the Result contract
// (schema "billie-report-result/1").
//
// Division of responsibility (docs/architecture/reports-2.md §Calculation):
// - Each platform's AUTHORITATIVE financial services decide what every record means: which entries are
//   income, spending, transfers or excluded; how refunds net; which exchange rate converts each entry;
//   what a balance is on a date; which valuations are unknown. On the web that is Ruby
//   (Finance::LedgerReport, Fx::LedgerValues, Fx::Portfolio, BudgetEngine…) via
//   Finance::Reports::FactProvider; on desktop it is the local store (finance-core) via
//   clients/universal/src/reports/localFacts.ts. Both emit this same Facts document.
// - The shared deterministic engine (engine.ts) only filters, groups, sums and compares those facts.
//   It never reclassifies an entry and never converts currency, so the figures it reports are exactly
//   the authoritative figures, grouped. An LLM never computes anything here.
//
// Money is integer minor units of the reporting currency (`exponent` digits). `null` means unknown
// (for example a missing exchange rate or an unknown balance) and is never treated as zero.

export type Flow = "income" | "expense" | "transfer" | "excluded";

export interface FactTransaction {
  /** Platform record id (opaque string). */
  id: string;
  /** ISO date the entry is booked on. */
  date: string;
  flow: Flow;
  /**
   * Signed minor units in the reporting currency, as the authoritative service values it:
   * income > 0, spending > 0 for an expense, < 0 for a refund (refunds net within their category).
   * Transfers carry their magnitude for cash-flow views but never count as income or spending.
   * Null when no exchange rate was available on the entry's date.
   */
  amount: number | null;
  /** Original amount and currency as recorded (minor units of `originalCurrency`). */
  originalAmount: number;
  originalCurrency: string;
  /** Category path from the root, canonical (untranslated) keys: ["Food", "Groceries"]. Empty = uncategorized. */
  category: string[];
  account: { id: string; name: string; institution: string | null } | null;
  merchant: string | null;
  project: { id: string; name: string } | null;
  tags: Array<{ id: string; name: string }>;
  recurring: boolean;
  description: string;
  /** "business" | "personal" | null when the workspace does not distinguish. */
  workspace: string | null;
}

export interface FactBalancePoint {
  /** Month end the balances are valued at (YYYY-MM-DD). */
  on: string;
  assets: number | null;
  liabilities: number | null;
  netWorth: number | null;
  /** Accounts whose balance or valuation was unknown at that point (not counted as zero). */
  missing: number;
}

export interface FactAccountBalance {
  id: string;
  name: string;
  institution: string | null;
  /** asset or liability; a credit LIMIT is never a liability, only the amount owed is. */
  side: "asset" | "liability";
  type: string;
  balance: number | null;
  originalCurrency: string;
}

export interface FactBudgetLine {
  /** Budget period the line belongs to. */
  periodStart: string;
  periodEnd: string;
  category: string[];
  budgeted: number | null;
  actual: number | null;
}

export interface FactRecurringItem {
  name: string;
  category: string[];
  cadence: string;
  /** Monthly-equivalent amount in the reporting currency; null when unknown. */
  monthlyAmount: number | null;
  nextDue: string | null;
  kind: "expense" | "income";
}

export interface FactExchangeRate { from: string; to: string; rate: string; on: string; source: string }

export interface ReportFacts {
  schema: "billie-report-facts/1";
  /** Which provider produced the facts: "rails" (cloud) or "local" (desktop SQLite). */
  provider: "rails" | "local";
  /** The provider's calculation policy version (bump when classification/valuation rules change). */
  policyVersion: string;
  currency: string;
  exponent: number;
  generatedAt: string;
  /** The window the facts cover (definition period plus comparison period, unioned). */
  coverage: { start: string | null; end: string };
  transactions: FactTransaction[];
  /** Monthly net-worth history; null when the provider cannot produce historical balances. */
  balances: FactBalancePoint[] | null;
  /** Point-in-time balances at coverage.end (today or earlier). */
  accounts: FactAccountBalance[] | null;
  budgets: FactBudgetLine[] | null;
  recurring: FactRecurringItem[] | null;
  exchangeRates: FactExchangeRate[];
  quality: {
    /** Entries in the window without a usable exchange rate (their amount is null). */
    missingRates: number;
    uncategorized: number;
    /** True when the provider truncated the transaction list at its limit. */
    truncated: boolean;
    /** Earliest booked date available at all (history before it does not exist). */
    earliestData: string | null;
    notes: string[];
  };
  /** Features the workspace has (budgets, recurring, projects, business accounting, fixed assets…). */
  features: string[];
}

// ---------------------------------------------------------------------------------------------
// Result

export type CellValue = string | number | null;

export interface ResultColumn {
  key: string;
  kind: "dimension" | "metric" | "comparison" | "change";
  /** Metric or dimension id. */
  ref: string;
  unit?: "money" | "percent" | "count" | "ratio";
}

export interface Dataset {
  columns: ResultColumn[];
  rows: CellValue[][];
  /** Totals over the UNIQUE contributing entries (never the sum of overlapping rows such as tags). */
  totals: Record<string, number | null>;
  /** True when rows overlap (multi-valued dimension like tag), so rows do not add up to the total. */
  overlapping: boolean;
  /** Contributing entry ids per row (for drill-down), capped per row. */
  contributors?: string[][];
  /** Explanations of what is missing or approximate, as message keys with params. */
  notes: Array<{ key: string; params?: Record<string, string | number> }>;
  complete: boolean;
}

export interface SectionResult {
  section: string;
  /** Null when the section is unsupported by the available data (reason in notes); it is then omitted. */
  datasets: Record<string, Dataset> | null;
  notes: Array<{ key: string; params?: Record<string, string | number> }>;
}

export interface ReportResult {
  schema: "billie-report-result/1";
  calculationVersion: string;
  policyVersion: string;
  provider: "rails" | "local";
  generatedAt: string;
  currency: string;
  exponent: number;
  period: { start: string | null; end: string };
  comparisonPeriod: { start: string | null; end: string } | null;
  blocks: Record<string, Dataset | SectionResult>;
  quality: ReportFacts["quality"];
  exchangeRates: FactExchangeRate[];
  /** sha256 of the canonical facts JSON (hex), so a snapshot records exactly what it was computed from. */
  factsDigest: string;
}
