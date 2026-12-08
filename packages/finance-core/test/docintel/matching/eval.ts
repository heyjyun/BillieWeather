// Synthetic evaluation of H8 matching: a seeded ledger and documents derived from it with known truth links, including
// adversarial situations. Everything is generated; nothing here comes from real data.
import type { FinancialDocument } from "../../../src/docintel/ir";
import { matchDocument, type LedgerTransaction, type MatchSuggestion } from "../../../src/docintel/matching";
import { receiptDoc, statementDoc, type RowSpec } from "./fixtures";

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MERCHANTS = [
  "Blue Harbor Coffee", "Maple Street Bakery", "Cedar Lane Hardware", "Northwind Utilities", "River Books", "Sunset Cinema", "Granite Fitness", "Orchid Florist",
  "Pioneer Pharmacy", "Silver Birch Cafe", "Copper Kettle Diner", "Lantern Bookshop", "Falcon Auto Parts", "Willow Pet Supplies", "Harvest Moon Grocers", "Atlas Print Shop",
  "Juniper Tea House", "Meridian Taxi", "Ember Grill", "Cobalt Electronics", "Saffron Kitchen", "Driftwood Gifts", "Quartz Laundry", "Topaz Cycles", "Beacon Dental",
  "Zephyr Travel", "Mosaic Art Supply", "Prairie Dairy", "Tundra Outfitters", "Velvet Salon",
];

export type Primary = "receipt_payment" | "invoice_payment" | "already_recorded" | "statement_row" | "missing_in_ledger" | "possible_duplicate";
const PRIMARY = new Set<string>(["receipt_payment", "invoice_payment", "already_recorded", "statement_row", "missing_in_ledger", "possible_duplicate"]);

interface Truth {
  ref: string;
  scenario: string;
  /** Ledger ids the document really corresponds to; null: the ledger holds nothing for it. */
  ids: string[] | null;
  /** True when nothing on the page can tell the right entry from its twin: any exact link is wrong by construction. */
  noExactAllowed: boolean;
  refundOf?: string;
}
interface Unit { document: FinancialDocument; truths: Truth[] }

export interface EvalMetrics {
  seed: number;
  note: string;
  ledgerTransactions: number;
  documents: number;
  primarySuggestions: number;
  exact: { count: number; correct: number; wrong: number; precision: number | null; recall: number | null; linkableDocuments: number };
  probable: { count: number; correct: number; wrong: number };
  shareAmbiguous: number;
  shareNone: number;
  skipped: number;
  refundLinks: { count: number; correct: number; wrong: number; exact: number };
  byScenario: Record<string, { documents: number; exact: number; probable: number; ambiguous: number; none: number; wrongExact: number }>;
  wrongExactDetails: Array<{ scenario: string; ref: string; ids: string[]; truth: string[] | null }>;
}

export function runEvaluation(seed = 20260101): EvalMetrics {
  const random = mulberry32(seed);
  const int = (n: number) => Math.floor(random() * n);
  const pick = <T,>(items: readonly T[]) => items[int(items.length)];
  const base = Date.UTC(2026, 0, 1);
  const day = (offset: number) => new Date(base + offset * 86_400_000).toISOString().slice(0, 10);
  const usedAmounts = new Set<number>();
  const amount = () => { for (;;) { const value = 300 + int(60000); if (!usedAmounts.has(value)) { usedAmounts.add(value); return value; } } };
  const ledger: LedgerTransaction[] = [];
  let counter = 0;
  const add = (date: string, amountMinor: number, merchant: string, extra: Partial<LedgerTransaction> = {}): LedgerTransaction => {
    counter += 1;
    const entry: LedgerTransaction = { id: `L${String(counter).padStart(4, "0")}`, date, amountMinor, currency: "USD", description: `${merchant.toUpperCase()} #${1000 + int(9000)}`, accountId: "acct", ...extra };
    ledger.push(entry);
    return entry;
  };
  const units: Unit[] = [];
  let refCounter = 0;
  const ref = (prefix: string) => `${prefix}${++refCounter}`;
  const receiptUnit = (scenario: string, merchant: string, total: number, date: string, ids: string[] | null, noExact = false, currency = "USD", docType: "receipt" | "invoice" = "receipt", dueDate?: string): void => {
    const id = ref(docType === "invoice" ? "inv" : "rc");
    units.push({ document: receiptDoc({ merchant, total, date, currency, docType, dueDate: dueDate ?? null }), truths: [{ ref: id, scenario, ids, noExactAllowed: noExact }] });
  };
  const plainTxs: Array<{ tx: LedgerTransaction; merchant: string }> = [];

  // 1. plain purchases and their receipts
  for (let i = 0; i < 150; i += 1) {
    const merchant = pick(MERCHANTS); const date = int(170);
    const tx = add(day(date + int(2)), -amount(), merchant);
    plainTxs.push({ tx, merchant });
    if (i % 3 !== 2) receiptUnit("plain", merchant, -tx.amountMinor, day(date), [tx.id]);
  }
  // 2. two same-amount purchases at one merchant on adjacent days
  for (let i = 0; i < 15; i += 1) {
    const merchant = pick(MERCHANTS); const a = amount(); const date = int(170);
    const first = add(day(date), -a, merchant); const second = add(day(date + 1), -a, merchant);
    receiptUnit("adjacent_same_amount", merchant, a, day(date), [first.id]);
    receiptUnit("adjacent_same_amount", merchant, a, day(date + 1), [second.id]);
  }
  // 3. the same amount in two currencies
  for (let i = 0; i < 10; i += 1) {
    const merchant = pick(MERCHANTS); const a = amount(); const date = int(170);
    add(day(date), -a, merchant); const eur = add(day(date), -a, merchant, { currency: "EUR" });
    receiptUnit("two_currencies", merchant, a, day(date), [eur.id], false, "EUR");
  }
  for (let i = 0; i < 5; i += 1) {
    const merchant = pick(MERCHANTS); const a = amount(); const date = int(170);
    add(day(date), -a, merchant);
    receiptUnit("currency_only_elsewhere", merchant, a, day(date), null, false, "EUR");
  }
  // 4. a refund equal to another purchase
  for (let i = 0; i < 10; i += 1) {
    const merchant = pick(MERCHANTS); let other = pick(MERCHANTS); while (other === merchant) other = pick(MERCHANTS);
    const a = amount(); const date = int(150);
    const p1 = add(day(date), -a, merchant); const p2 = add(day(date + 3), -a, other); const credit = add(day(date + 9), a, merchant);
    receiptUnit("refund_equals_purchase", merchant, a, day(date), [p1.id]);
    receiptUnit("refund_equals_purchase", other, a, day(date + 3), [p2.id]);
    const rowRef = ref("rf");
    units.push({ document: statementDoc([{ id: rowRef, date: day(date + 9), amount: a, description: merchant.toUpperCase() }]), truths: [{ ref: rowRef, scenario: "refund_equals_purchase", ids: [credit.id], noExactAllowed: false, refundOf: p1.id }] });
  }
  // 5. a duplicate ledger entry
  for (let i = 0; i < 10; i += 1) {
    const merchant = pick(MERCHANTS); const a = amount(); const date = int(170);
    const d1 = add(day(date), -a, merchant); const description = d1.description as string;
    add(day(date), -a, merchant, { description });
    receiptUnit("duplicate_ledger", merchant, a, day(date), [d1.id], true);
    const rowRef = ref("rd");
    units.push({ document: statementDoc([{ id: rowRef, date: day(date), amount: -a, description: merchant.toUpperCase() }]), truths: [{ ref: rowRef, scenario: "duplicate_ledger", ids: [d1.id], noExactAllowed: true }] });
  }
  // 6. missing ledger entries (receipts and statement rows)
  for (let i = 0; i < 15; i += 1) receiptUnit("missing_receipt", pick(MERCHANTS), amount(), day(int(170)), null);
  const missingRows: RowSpec[] = Array.from({ length: 15 }, () => ({ id: ref("rm"), date: day(int(170)), amount: -amount(), description: pick(MERCHANTS).toUpperCase() }));
  units.push({ document: statementDoc(missingRows), truths: missingRows.map((row) => ({ ref: row.id, scenario: "missing_statement_row", ids: null, noExactAllowed: false })) });
  // 7. invoices: single payment, instalments, instalments with a competing subset
  for (let i = 0; i < 10; i += 1) {
    const merchant = pick(MERCHANTS); const a = amount(); const date = int(150);
    const pay = add(day(date + 3), -a, merchant);
    receiptUnit("invoice_single", merchant, a, day(date), [pay.id], false, "USD", "invoice", day(date + 14));
  }
  for (let i = 0; i < 10; i += 1) {
    const merchant = pick(MERCHANTS); const parts = 2 + int(2); const date = int(140);
    const paid = Array.from({ length: parts }, (_, n) => add(day(date + 2 + 7 * n), -amount(), merchant));
    const total = paid.reduce((sum, entry) => sum - entry.amountMinor, 0);
    receiptUnit("invoice_instalments", merchant, total, day(date), paid.map((entry) => entry.id), false, "USD", "invoice", day(date + 30));
  }
  for (let i = 0; i < 5; i += 1) {
    const merchant = pick(MERCHANTS); const date = int(140); const x = amount(); const y = amount(); const z = amount();
    const a = add(day(date + 2), -x, merchant); const b = add(day(date + 4), -y, merchant);
    add(day(date + 6), -(x + y - z), merchant); add(day(date + 8), -z, merchant);
    receiptUnit("invoice_competing_subsets", merchant, x + y, day(date), [a.id, b.id], true, "USD", "invoice", day(date + 20));
  }
  // 8. pending and posted pairs; pending only
  for (let i = 0; i < 10; i += 1) {
    const merchant = pick(MERCHANTS); const a = amount(); const date = int(170);
    add(day(date), -a, merchant, { pending: true }); const posted = add(day(date + 1), -a, merchant);
    receiptUnit("pending_posted_pair", merchant, a, day(date), [posted.id]);
  }
  for (let i = 0; i < 5; i += 1) {
    const merchant = pick(MERCHANTS); const a = amount(); const date = int(170);
    const pending = add(day(date), -a, merchant, { pending: true });
    receiptUnit("pending_only", merchant, a, day(date), [pending.id], true);
  }
  // 9. statements built from the plain purchases (plus rows the ledger lacks)
  for (let start = 0; start < plainTxs.length; start += 25) {
    const chunk = plainTxs.slice(start, start + 25);
    const rows: RowSpec[] = chunk.map(({ tx, merchant }) => ({ id: ref("sr"), date: tx.date, amount: tx.amountMinor, description: merchant.toUpperCase() }));
    const truths: Truth[] = chunk.map(({ tx }, index) => ({ ref: rows[index].id, scenario: "statement_plain", ids: [tx.id], noExactAllowed: false }));
    for (let k = 0; k < 3; k += 1) {
      const row: RowSpec = { id: ref("sx"), date: day(int(170)), amount: -amount(), description: pick(MERCHANTS).toUpperCase() };
      rows.push(row); truths.push({ ref: row.id, scenario: "statement_missing_mixed", ids: null, noExactAllowed: false });
    }
    units.push({ document: statementDoc(rows), truths });
  }

  const metrics: EvalMetrics = {
    seed, note: "SYNTHETIC results from a seeded generator. Zero observed wrong exact links on this set is not proof of zero risk on real ledgers.",
    ledgerTransactions: ledger.length, documents: units.reduce((sum, unit) => sum + unit.truths.length, 0), primarySuggestions: 0,
    exact: { count: 0, correct: 0, wrong: 0, precision: null, recall: null, linkableDocuments: 0 }, probable: { count: 0, correct: 0, wrong: 0 },
    shareAmbiguous: 0, shareNone: 0, skipped: 0, refundLinks: { count: 0, correct: 0, wrong: 0, exact: 0 }, byScenario: {}, wrongExactDetails: [],
  };
  let ambiguous = 0; let none = 0; let exactLinkedTruth = 0;
  for (const unit of units) {
    const outcome = matchDocument(unit.document, null, ledger, { documentRef: unit.truths[0].ref, accountId: "acct" });
    metrics.skipped += outcome.skipped.length;
    for (const truth of unit.truths) {
      const bucket = (metrics.byScenario[truth.scenario] ??= { documents: 0, exact: 0, probable: 0, ambiguous: 0, none: 0, wrongExact: 0 });
      bucket.documents += 1;
      if (truth.ids && !truth.noExactAllowed) metrics.exact.linkableDocuments += 1;
      const suggestion: MatchSuggestion | undefined = outcome.suggestions.find((s) => s.documentRef === truth.ref && PRIMARY.has(s.kind));
      const refund = outcome.suggestions.find((s) => s.documentRef === truth.ref && s.kind === "refund");
      if (refund && truth.refundOf) {
        metrics.refundLinks.count += 1;
        if (refund.level === "exact") metrics.refundLinks.exact += 1;
        if (refund.level === "probable") { if (refund.candidates[0].transactionIds[0] === truth.refundOf) metrics.refundLinks.correct += 1; else metrics.refundLinks.wrong += 1; }
      }
      if (!suggestion) continue;
      metrics.primarySuggestions += 1;
      bucket[suggestion.level] += 1;
      if (suggestion.level === "ambiguous") ambiguous += 1;
      if (suggestion.level === "none") none += 1;
      if (suggestion.level === "exact" || suggestion.level === "probable") {
        const ids = [...suggestion.candidates[0].transactionIds].sort();
        const right = truth.ids !== null && ids.join() === [...truth.ids].sort().join();
        if (suggestion.level === "exact") {
          metrics.exact.count += 1;
          if (right && !truth.noExactAllowed) { metrics.exact.correct += 1; exactLinkedTruth += 1; }
          else { metrics.exact.wrong += 1; bucket.wrongExact += 1; metrics.wrongExactDetails.push({ scenario: truth.scenario, ref: truth.ref, ids, truth: truth.ids }); }
        } else { metrics.probable.count += 1; if (right) metrics.probable.correct += 1; else metrics.probable.wrong += 1; }
      }
    }
  }
  const ratio = (a: number, b: number) => (b === 0 ? null : Math.round((a / b) * 10000) / 10000);
  metrics.exact.precision = ratio(metrics.exact.correct, metrics.exact.count);
  metrics.exact.recall = ratio(exactLinkedTruth, metrics.exact.linkableDocuments);
  metrics.shareAmbiguous = ratio(ambiguous, metrics.primarySuggestions) ?? 0;
  metrics.shareNone = ratio(none, metrics.primarySuggestions) ?? 0;
  return metrics;
}
