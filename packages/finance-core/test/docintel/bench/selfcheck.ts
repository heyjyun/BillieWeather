// A tiny hand-made fixture for the scorer: four cases with known truth and hand-written outcomes, so the metric arithmetic can be
// checked without the corpus or any engine.
import type { Outcome, BenchCase } from "./adapters";
import { emptyOutcome } from "./adapters";

const ocr = { engine: { id: "selfcheck", version: "0" }, languages: [], errors: [], unsupported: [], pages: [] } as unknown as BenchCase["ocr"];
const tx = (date: string, amountMinor: number, balanceMinor: number | null, description = "Shop") => ({ date, amountMinor, balanceMinor, description, page: 1 });
const base = { split: "dev" as const, language: "en", ocr, deviceCurrency: "USD", today: "2026-12-08" };

export const selfcheckCases: BenchCase[] = [
  { ...base, id: "s1", family: "stmt-a", corruptions: [], truth: { docType: "bank_statement", currency: "USD", exponent: 2, support: "clean",
    statement: { openingMinor: 1000, closingMinor: 700, periodStart: null, periodEnd: null, transactions: [tx("2026-01-01", -100, 900), tx("2026-01-02", -200, 700)] } } },
  { ...base, id: "s2", family: "stmt-a", corruptions: ["char_confusion"], truth: { docType: "bank_statement", currency: "USD", exponent: 2, support: "recoverable",
    statement: { openingMinor: 1000, closingMinor: 700, periodStart: null, periodEnd: null, transactions: [tx("2026-01-01", -100, 900), tx("2026-01-02", -200, 700)] } } },
  { ...base, id: "r1", family: "receipt-a", corruptions: ["decimal_separator"], truth: { docType: "receipt", currency: "USD", exponent: 2, support: "ambiguous", merchant: "Cafe Uno", date: "2026-02-03",
    amounts: { subtotal: 1000, tax: 80, tip: null, discount: null, total: 1080 } } },
  { ...base, id: "r2", family: "receipt-a", corruptions: ["dropped_line"], truth: { docType: "receipt", currency: null, exponent: 2, support: "unrecoverable", merchant: "Cafe Due", date: "2026-02-04",
    amounts: { subtotal: 500, tax: 40, tip: null, discount: null, total: 540 } } },
];

const row = (date: string, amountMinor: number, balanceMinor: number | null, accepted: boolean) => ({ date, amountMinor, balanceMinor, description: "shop", accepted });
const out = (o: Partial<Outcome>): Outcome => ({ ...emptyOutcome(null), ...o });

/** Expected, by hand:
 *  s1: perfect and accepted. s2: row 2 amount wrong (-250) but ACCEPTED -> one silent incorrect value; claims reconciliation (false).
 *  r1: total right and accepted, tax wrong, spurious tip. r2: total wrong, not accepted, currency reported where truth is null. */
export const selfcheckOutcomes: Outcome[] = [
  out({ docType: "bank_statement", currency: "USD", transactions: [row("2026-01-01", -100, 900, true), row("2026-01-02", -200, 700, true)], opening: 1000, closing: 700, documentAccepted: true, claimsReconciled: true }),
  out({ docType: "bank_statement", currency: "USD", transactions: [row("2026-01-01", -100, 900, true), row("2026-01-02", -250, 700, true)], opening: 1000, closing: 700, documentAccepted: true, claimsReconciled: true }),
  out({ docType: "receipt", currency: "USD", receipt: { merchant: "CAFE  uno", date: "2026-02-03", total: 1080, subtotal: 1000, tax: 90, tip: 5, discount: null, totalAccepted: true }, documentAccepted: false }),
  out({ docType: "receipt", currency: "USD", receipt: { merchant: "Cafe Due", date: "2026-02-04", total: 504, subtotal: 500, tax: 40, tip: null, discount: null, totalAccepted: false }, documentAccepted: false }),
];
