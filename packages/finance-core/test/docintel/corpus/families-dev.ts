// The dev families. Each is a layout (and a set of languages) the product's post-OCR layer is developed against.
import type { Family } from "./family";
import { buildCard, buildStatement, type StmtSpec } from "./gen-statement";
import { buildInvoice, buildReceipt, buildScreenshot, type ReceiptKind } from "./gen-receipt";

const DCB = ["date", "desc", "debit", "credit", "balance"] as const;
const SIGNED_BAL = ["date", "desc", "amount", "balance"] as const;
const SIGNED = ["date", "desc", "amount"] as const;

const statement = (spec: StmtSpec, adjust?: (spec: StmtSpec, ordinal: number) => StmtSpec): Family => ({
  name: spec.family, docType: "bank_statement", build: (prng, ordinal) => buildStatement(prng, ordinal, adjust ? adjust(spec, ordinal) : spec),
});
const receipt = (name: string, langs: readonly string[], kind: ReceiptKind): Family => ({ name, docType: "receipt", build: (prng, ordinal) => buildReceipt(prng, ordinal, name, langs, kind) });

export const DEV_FAMILIES: Family[] = [
  statement({ family: "stmt-debit-credit-balance", langs: ["de", "en", "fr", "es", "zh-Hans", "ja"], colSets: [DCB], header: true, openClose: true, rows: [8, 14], wrap: 0.1 }),
  statement({ family: "stmt-signed-balance", langs: ["en", "de", "zh-Hant", "fr", "es", "ja"], colSets: [SIGNED_BAL], header: true, openClose: true, rows: [9, 15], wrap: 0.1 }),
  statement({ family: "stmt-signed-no-balance", langs: ["en", "es", "de", "zh-Hans", "fr", "ja"], colSets: [SIGNED], header: true, openClose: true, rows: [8, 13], wrap: 0.1 }),
  // Every third seed is a Kuwaiti dinar (3-decimal) statement.
  statement({ family: "stmt-two-dates", langs: ["en", "de", "fr", "zh-Hans", "es", "ja"], colSets: [["date", "pdate", "desc", "amount", "balance"]], header: true, openClose: true, rows: [8, 12], wrap: 0.1 },
    (spec, ordinal) => (ordinal % 3 === 2 ? { ...spec, kwd: true, langs: ["en"] } : spec)),
  statement({ family: "stmt-multipage", langs: ["en", "de", "fr", "es", "zh-Hant", "ja"], colSets: [DCB, SIGNED_BAL], header: true, openClose: true, rows: [16, 26], pageLines: [11, 13], cross: true, wrap: 0.25 }),
  statement({ family: "stmt-no-header", langs: ["en", "de", "fr", "es", "zh-Hans", "ja"], colSets: [DCB, SIGNED_BAL, SIGNED], header: false, openClose: true, rows: [8, 13], wrap: 0.1 },
    (spec, ordinal) => ({ ...spec, openClose: ordinal % 2 === 0 })),
  statement({ family: "stmt-side-panel", langs: ["en", "de", "fr", "es", "zh-Hans", "zh-Hant"], colSets: [SIGNED_BAL], header: true, openClose: true, rows: [6, 10], wrap: 0.1 },
    (spec, ordinal) => ({ ...spec, side: ordinal % 2 === 0 ? "right" : "left" })),
  statement({ family: "stmt-wrapped-desc", langs: ["en", "de", "fr", "es", "ja", "zh-Hans"], colSets: [DCB, SIGNED_BAL], header: true, openClose: true, rows: [8, 12], wrap: 0.5 }),
  { name: "card-cr-summary", docType: "card_statement", build: (prng, ordinal) => buildCard(prng, ordinal, "card-cr-summary", ["en", "de", "fr", "es", "zh-Hans"]) },
  receipt("receipt-thermal-us", ["en"], "thermal"),
  receipt("receipt-restaurant-tip", ["en", "es", "fr", "de"], "restaurant"),
  receipt("receipt-eu-tax-included", ["de", "fr", "es"], "eu"),
  receipt("receipt-ja-jpy", ["ja"], "ja"),
  receipt("receipt-discount", ["en", "de", "fr", "es", "zh-Hans", "zh-Hant"], "discount"),
  { name: "invoice-western", docType: "invoice", build: (prng, ordinal) => buildInvoice(prng, ordinal, "invoice-western", ["en", "de", "fr", "es"]) },
  { name: "invoice-cjk", docType: "invoice", build: (prng, ordinal) => buildInvoice(prng, ordinal, "invoice-cjk", ["zh-Hans", "ja"]) },
  { name: "screenshot-banking-app", docType: "transaction_screenshot", build: (prng, ordinal) => buildScreenshot(prng, ordinal, "screenshot-banking-app", ["en", "de", "fr", "es", "ja", "zh-Hans", "zh-Hant"]) },
];
