// REGISTRATION POINT for held-out families. index.ts builds them with seeds from SEED_BASE.heldout, which never overlap the dev range.
// Dev code must not import anything from this file's families. Every family differs from every dev family in layout and/or wording
// (new label vocabulary, new layouts) and adds languages dev lacks (it, nl, pt, ko). The held-out split is blind: do not tune the engine
// against it.
import type { Family } from "./family";
import { buildHCard, buildHDaily, buildHTable, buildHTwoLine, type TableKind } from "./gen-heldout-statement";
import { buildFolio, buildFuel, buildInvoiceH, buildMultiTax, buildWallet } from "./gen-heldout-receipt";
import type { HLang } from "./locale-heldout";
import type { H1DocType } from "./types";

const table = (name: string, langs: readonly HLang[], kind: TableKind): Family => ({ name, docType: "bank_statement", build: (prng, ordinal) => buildHTable(prng, ordinal, name, langs, kind) });
const fam = (name: string, docType: H1DocType, build: Family["build"]): Family => ({ name, docType, build });

export const HELDOUT_FAMILIES: Family[] = [
  table("h-stmt-balance-before-amount", ["it", "en", "nl", "pt", "de", "ko"], "balfirst"),
  table("h-stmt-drcr-marker", ["nl", "it", "de", "en", "pt", "fr"], "drcr"),
  table("h-stmt-negative-parens", ["en", "nl", "pt", "es", "de", "it"], "paren"),
  fam("h-stmt-daily-carry-forward", "bank_statement", (prng, k) => buildHDaily(prng, k, "h-stmt-daily-carry-forward", ["en", "de", "it", "fr", "pt", "es"])),
  table("h-stmt-yearless-period", ["nl", "en", "ko", "it", "pt", "fr"], "yearless"),
  fam("h-stmt-two-line-rows", "bank_statement", (prng, k) => buildHTwoLine(prng, k, "h-stmt-two-line-rows", ["de", "it", "nl", "es", "fr", "pt"])),
  fam("h-card-foreign-sublines", "card_statement", (prng, k) => buildHCard(prng, k, "h-card-foreign-sublines", ["en", "ko", "it", "de", "pt", "nl"])),
  fam("h-receipt-multi-tax", "receipt", (prng, k) => buildMultiTax(prng, k, "h-receipt-multi-tax", ["de", "it", "nl", "pt", "es", "fr"])),
  fam("h-receipt-fuel", "receipt", (prng, k) => buildFuel(prng, k, "h-receipt-fuel", ["de", "it", "nl", "pt", "ko", "en"])),
  fam("h-receipt-hotel-folio", "receipt", (prng, k) => buildFolio(prng, k, "h-receipt-hotel-folio", ["en", "de", "it", "es", "fr", "nl"])),
  fam("h-invoice-multi-vat", "invoice", (prng, k) => buildInvoiceH(prng, k, "h-invoice-multi-vat", ["de", "it", "nl", "pt", "es", "en"], false)),
  fam("h-credit-note", "invoice", (prng, k) => buildInvoiceH(prng, k, "h-credit-note", ["en", "de", "fr", "it", "nl", "es"], true)),
  fam("h-screenshot-wallet", "transaction_screenshot", (prng, k) => buildWallet(prng, k, "h-screenshot-wallet", ["en", "ko", "nl", "pt", "it", "de"])),
];
