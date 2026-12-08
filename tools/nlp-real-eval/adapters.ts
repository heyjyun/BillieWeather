// Input adapters: a CSV file plus a column mapping becomes sanitized evaluation rows. Labels keep their
// provenance: only a category the person chose (category_source user or manual) is ground truth; any other
// source (rule, auto, ai, file, region, legacy, unknown) is "unlabeled" and only counted.
import { defaultCategory, defaultCategoryByName, flatDefaultCategories } from "../../packages/finance-core/src/taxonomy";
import { parseCsv } from "./csv";
import { sanitize, type RedactionCounts } from "./sanitize";
import { merchantKey, splitOf, type Split } from "./split";

export interface ColumnMapping {
  /** Column names (header text, case-insensitive). `description` and one of `amount` / `debit`+`credit` are required. */
  description: string;
  amount?: string;
  debit?: string;
  credit?: string;
  /** "major" (12.34) or "minor" (1234 cents). Default major. */
  amountUnit?: "major" | "minor";
  currency?: string;
  category?: string;
  categorySource?: string;
  /** The person's transaction kind (expense, income, refund, transfer, card_payment). */
  kind?: string;
  /** A merchant name the person confirmed or edited. */
  merchant?: string;
  institution?: string;
  /** Statement format (for example "pdf", "csv", "ofx", "xlsx"). */
  format?: string;
  accountType?: string;
  /** Constants for columns the file lacks. */
  defaults?: { institution?: string; format?: string; currency?: string; accountType?: string; categorySource?: string };
}

/** Sources that count as the person's own decision. Everything else is unlabeled coverage. */
export const TRUTH_SOURCES = ["user", "manual"] as const;

export const PRESETS: Record<string, ColumnMapping> = {
  // The app's own report export (app/services/finance/transaction_csv.rb). It has no category_source column, so
  // every row is unlabeled unless the owner states that the categories were reviewed (defaults.categorySource).
  "billie-export": { description: "Description", amount: "Amount", currency: "Currency", category: "Category", merchant: "Merchant", institution: "Account", defaults: { format: "app-export" } },
  // A read-only query on a copy of the local SQLite data (see REAL-DATA.md for the SELECT).
  "billie-sqlite": { description: "description", amount: "amount_cents", amountUnit: "minor", currency: "currency", category: "category", categorySource: "category_source", kind: "kind", merchant: "normalized_merchant", institution: "institution", accountType: "account_type", format: "format" },
  generic: { description: "description", amount: "amount", category: "category", categorySource: "category_source" },
};

export interface EvalRow {
  /** 1-based position in the input file; the only identifier kept. */
  row: number;
  /** What the engine sees (neutral placeholders). */
  text: string;
  /** Readable sanitized text for the private per-row output. */
  tagged: string;
  amountMinor: number;
  currency: string;
  accountType: string | null;
  institution: string;
  format: string;
  labelStatus: "truth" | "unmapped" | "unlabeled";
  labelSource: string;
  /** Resolved default-category key for a truth row. */
  labelKey: string | null;
  /** The category as written (a category name is not personal data; kept in the private output only). */
  labelRaw: string;
  kind: string | null;
  merchantLabel: string | null;
  merchantKey: string;
  split: Split;
  redactions: RedactionCounts;
}

export interface ReadOptions {
  mapping: ColumnMapping;
  truthSources?: readonly string[];
  /** Private map of custom category name (lowercase) to a default key. */
  categoryMap?: Record<string, string>;
  splitSalt?: string;
}

const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK"]);

export function parseAmount(raw: string, unit: "major" | "minor", currency: string): number | null {
  let text = raw.normalize("NFKC").trim();
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1); }
  if (/-$/.test(text)) { negative = true; text = text.slice(0, -1); }
  if (/^-/.test(text)) { negative = true; text = text.slice(1); }
  text = text.replace(/[^\d.,]/g, "");
  // "1.234,56" (comma decimal) when the last separator is a comma followed by exactly 1-2 digits.
  if (/,\d{1,2}$/.test(text) && !/\.\d{1,2}$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
  else text = text.replace(/,/g, "");
  if (!/^\d*\.?\d+$|^\d+\.$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  const minor = unit === "minor" ? Math.round(value) : Math.round(value * (ZERO_DECIMAL.has(currency) ? 1 : 100));
  return negative ? -minor : minor;
}

let nameIndex: Map<string, string> | null = null;
function localizedNames(): Map<string, string> {
  if (nameIndex) return nameIndex;
  nameIndex = new Map();
  for (const item of flatDefaultCategories) for (const label of Object.values(item.labels)) if (label) nameIndex.set(label.trim().toLowerCase(), item.key);
  return nameIndex;
}

/** A category cell as a default key: a key itself, a (localized) default name, a "Parent › Child" path, or via the private map. */
export function resolveCategory(raw: string, categoryMap: Record<string, string> = {}): string | null {
  const text = raw.normalize("NFKC").trim();
  if (!text || text.toLowerCase() === "uncategorized") return null;
  const lower = text.toLowerCase();
  if (categoryMap[lower] && defaultCategory(categoryMap[lower])) return categoryMap[lower];
  if (defaultCategory(text)) return text;
  const leaf = text.split(/\s*(?:›|>|\/|::)\s*/).pop()!.trim();
  return defaultCategoryByName(leaf)?.key ?? localizedNames().get(leaf.toLowerCase()) ?? null;
}

export function readRows(csvText: string, options: ReadOptions): { rows: EvalRow[]; skipped: number; missingColumns: string[] } {
  const table = parseCsv(csvText);
  if (!table.length) return { rows: [], skipped: 0, missingColumns: [] };
  const header = table[0].map((name) => name.trim().toLowerCase());
  const { mapping } = options;
  const index = (name: string | undefined) => (name ? header.indexOf(name.trim().toLowerCase()) : -1);
  const missing: string[] = [];
  const need = (field: string, name: string | undefined) => { const at = index(name); if (name && at < 0) missing.push(`${field}=${name}`); return at; };
  const at = {
    description: need("description", mapping.description), amount: need("amount", mapping.amount), debit: need("debit", mapping.debit), credit: need("credit", mapping.credit),
    currency: need("currency", mapping.currency), category: need("category", mapping.category), source: need("categorySource", mapping.categorySource), kind: need("kind", mapping.kind),
    merchant: need("merchant", mapping.merchant), institution: need("institution", mapping.institution), format: need("format", mapping.format), accountType: need("accountType", mapping.accountType),
  };
  if (at.description < 0 || (at.amount < 0 && (at.debit < 0 || at.credit < 0))) return { rows: [], skipped: table.length - 1, missingColumns: missing.length ? missing : ["description or amount"] };
  const truth = new Set((options.truthSources ?? TRUTH_SOURCES).map((value) => value.toLowerCase()));
  const defaults = mapping.defaults ?? {};
  const cell = (row: string[], position: number) => (position >= 0 ? (row[position] ?? "").trim() : "");
  const rows: EvalRow[] = [];
  let skipped = 0;
  table.slice(1).forEach((record, offset) => {
    const description = cell(record, at.description);
    const currency = (cell(record, at.currency) || defaults.currency || "USD").toUpperCase();
    const unit = mapping.amountUnit ?? "major";
    let amountMinor: number | null;
    if (at.amount >= 0) amountMinor = parseAmount(cell(record, at.amount), unit, currency);
    else {
      const debit = parseAmount(cell(record, at.debit), unit, currency), credit = parseAmount(cell(record, at.credit), unit, currency);
      amountMinor = debit === null && credit === null ? null : (credit ?? 0) - Math.abs(debit ?? 0);
    }
    if (!description || amountMinor === null) { skipped++; return; }
    const clean = sanitize(description);
    const labelRaw = cell(record, at.category);
    const labelSource = (cell(record, at.source) || defaults.categorySource || "unknown").toLowerCase();
    const isTruth = truth.has(labelSource) && labelRaw !== "" && labelRaw.toLowerCase() !== "uncategorized";
    const labelKey = isTruth ? resolveCategory(labelRaw, options.categoryMap) : null;
    rows.push({
      row: offset + 1, text: clean.neutral, tagged: clean.tagged, amountMinor, currency,
      accountType: cell(record, at.accountType) || defaults.accountType || null,
      institution: cell(record, at.institution) || defaults.institution || "unknown",
      format: cell(record, at.format) || defaults.format || "unknown",
      labelStatus: !isTruth ? "unlabeled" : labelKey ? "truth" : "unmapped", labelSource, labelKey,
      // Only a category the person chose is kept as written.
      labelRaw: isTruth ? labelRaw : "",
      kind: cell(record, at.kind) || null,
      merchantLabel: isTruth && cell(record, at.merchant) ? sanitize(cell(record, at.merchant)).neutral : null,
      merchantKey: merchantKey(clean.neutral), split: splitOf(clean.neutral, options.splitSalt), redactions: clean.counts,
    });
  });
  return { rows, skipped, missingColumns: missing };
}
