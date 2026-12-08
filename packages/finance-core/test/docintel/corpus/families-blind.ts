// REGISTRATION POINT for the BLIND split (corpus version "blind-1"). Seeds: SEED_BASE.blind + familyIndex * 1000 + ordinal, with
// SEED_BASE.blind = 5_000_000, which is disjoint from dev (10_000..) and held-out (900_000..). The split was written without looking at
// any engine output or failure list: layouts, conventions and wording were chosen to differ from all 30 dev and held-out families, not
// to be easy or hard for any particular engine. Do not tune an engine against it.
//
// Families 14-16 are "other": financial-looking documents that are not a supported kind; the only correct outcome is that nothing is
// accepted (see gen-blind-other.ts). Families 7 and 8 are ambiguous by construction (truth.inherentlyAmbiguous).
import type { Family } from "./family";
import { buildCardAmbiguous, buildCardInstalments } from "./gen-blind-card";
import { buildAmortisation, buildTradeConfirmation, buildUtilityMeter } from "./gen-blind-other";
import { buildDepositReturn, buildInvoicePrepaid, buildPendingPosted, buildRefund, buildSplitTender } from "./gen-blind-receipt";
import { buildAmountsLeft, buildBalanceDrCr, buildDateOrderAmbiguous, buildMultiCurrency, buildPaidOutIn, buildPassbook } from "./gen-blind-stmt";
import type { BLang } from "./locale-blind";
import type { H1DocType } from "./types";

type Builder = (prng: Parameters<Family["build"]>[0], ordinal: number, family: string, langs: readonly BLang[]) => ReturnType<Family["build"]>;
const fam = (name: string, docType: H1DocType, langs: readonly BLang[], build: Builder): Family => ({ name, docType, build: (prng, ordinal) => build(prng, ordinal, name, langs) });

export const BLIND_FAMILIES: Family[] = [
  fam("b-stmt-amounts-left", "bank_statement", ["pl", "sv", "cs", "tr", "da", "vi"], buildAmountsLeft),
  fam("b-stmt-paid-out-in-daily-balance", "bank_statement", ["en", "fr", "es", "pt", "it", "nl"], buildPaidOutIn),
  fam("b-stmt-balance-drcr-overdrawn", "bank_statement", ["en", "tr", "pl", "cs", "en", "pl"], buildBalanceDrCr),
  fam("b-stmt-passbook-era-dates", "bank_statement", ["ja", "zh-Hant", "ko", "en", "ja", "zh-Hant"], buildPassbook),
  fam("b-stmt-multicurrency-sections", "bank_statement", ["en", "de", "fr", "nl", "sv", "it"], buildMultiCurrency),
  fam("b-card-instalments-prior-payments", "card_statement", ["pt", "es", "tr", "pl", "ja", "ko"], buildCardInstalments),
  fam("b-ambiguous-card-like-summary", "card_statement", ["en", "de", "es", "it", "nl", "sv"], buildCardAmbiguous),
  fam("b-ambiguous-date-order", "bank_statement", ["en", "es", "fr", "pt", "it", "en"], buildDateOrderAmbiguous),
  fam("b-receipt-split-tender-change", "receipt", ["pl", "sv", "cs", "tr", "vi", "da"], buildSplitTender),
  fam("b-receipt-deposit-return", "receipt", ["sv", "da", "de", "nl", "sv", "de"], buildDepositReturn),
  fam("b-receipt-refund-slip", "receipt", ["en", "fr", "es", "it", "pt", "nl"], buildRefund),
  fam("b-invoice-advance-deducted", "invoice", ["de", "pl", "sv", "it", "es", "nl"], buildInvoicePrepaid),
  fam("b-screenshot-pending-posted", "transaction_screenshot", ["en", "sv", "pl", "tr", "vi", "de"], buildPendingPosted),
  fam("b-other-trade-confirmation", "other", ["en", "de", "fr", "sv", "it", "nl"], buildTradeConfirmation),
  fam("b-other-utility-meter-bill", "other", ["de", "tr", "cs", "vi", "sv", "pl"], buildUtilityMeter),
  fam("b-other-loan-amortisation", "other", ["en", "pl", "es", "it", "pt", "sv"], buildAmortisation),
];
