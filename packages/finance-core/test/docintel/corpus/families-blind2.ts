// REGISTRATION POINT for the BLIND-2 split (corpus version "blind-2"). Seeds: SEED_BASE.blind2 + familyIndex * 1000 + ordinal, with
// SEED_BASE.blind2 = 7_000_000, disjoint from dev (10_000..), held-out (900_000..) and blind (5_000_000..). The split was written
// without looking at any engine output or failure list and without reading the system under test: layouts, conventions and wording were
// chosen to differ from all 31 dev, held-out and blind families, not to be easy or hard for any particular engine. Do not tune an engine
// against it. Families 19 and 20 are "other" (nothing may be accepted); families 21 and 22 are ambiguous by construction.
import type { Family } from "./family";
import { buildDescFirst, buildTwoColumn, buildTwoAccounts, buildDateGroups, type X2Lang } from "./gen-blind2-stmt-a";
import { buildBookingRows, buildCarriedForward, buildNewestFirst, buildIndentedFees } from "./gen-blind2-stmt-b";
import { buildLakhDrCr, buildThaiMobile, buildThreeDecimal, buildYearBoundary, buildStatusColumn } from "./gen-blind2-intl";
import { buildCashRounding, buildRestaurantGuests, buildHotelCityTax, buildReverseCharge, buildPharmacy, buildTwoTotals } from "./gen-blind2-receipt";
import { buildPayslip, buildTaxAssessment, buildDotAmbiguous } from "./gen-blind2-other";
import type { H1DocType } from "./types";

export { BLIND2_CORPUS_VERSION } from "./locale-blind2";

type Langed = (prng: Parameters<Family["build"]>[0], ordinal: number, family: string, langs: readonly X2Lang[]) => ReturnType<Family["build"]>;
type Plain = (prng: Parameters<Family["build"]>[0], ordinal: number, family: string) => ReturnType<Family["build"]>;
const langed = (name: string, docType: H1DocType, langs: readonly X2Lang[], build: Langed): Family => ({ name, docType, build: (prng, ordinal) => build(prng, ordinal, name, langs) });
const plain = (name: string, docType: H1DocType, build: Plain): Family => ({ name, docType, build: (prng, ordinal) => build(prng, ordinal, name) });

export const BLIND2_FAMILIES: Family[] = [
  langed("c2-stmt-desc-first-date-last", "bank_statement", ["fi", "nb", "ro", "ru", "el", "en"], buildDescFirst),
  langed("c2-stmt-two-column-landscape", "bank_statement", ["ru", "fi", "el", "nb", "en", "ro"], buildTwoColumn),
  langed("c2-stmt-two-accounts-same-currency", "bank_statement", ["nb", "fi", "en", "ro", "ru", "el"], buildTwoAccounts),
  langed("c2-stmt-date-group-subtotal", "bank_statement", ["el", "ro", "fi", "en", "nb", "ru"], buildDateGroups),
  langed("c2-stmt-booking-value-rows", "bank_statement", ["ro", "de", "fi", "nb", "ru", "el"], buildBookingRows),
  langed("c2-stmt-carried-forward-pages", "bank_statement", ["fi", "nb", "ro", "ru", "el", "en"], buildCarriedForward),
  langed("c2-stmt-newest-first-cheque-no", "bank_statement", ["en", "ru", "fi", "el", "nb", "ro"], buildNewestFirst),
  langed("c2-stmt-indented-fee-rows", "bank_statement", ["ro", "fi", "en", "nb", "el", "ru"], buildIndentedFees),
  plain("c2-intl-lakh-drcr-trailing-minus", "bank_statement", buildLakhDrCr),
  plain("c2-intl-thai-buddhist-mobile", "bank_statement", buildThaiMobile),
  plain("c2-intl-three-decimal-date-middle", "bank_statement", buildThreeDecimal),
  langed("c2-intl-yearless-year-boundary", "bank_statement", ["fi", "nb", "ro", "ru", "el", "en"], buildYearBoundary),
  langed("c2-intl-status-zero-decimal", "bank_statement", ["es", "fr"], buildStatusColumn),
  plain("c2-receipt-cash-rounding-voucher", "receipt", buildCashRounding),
  plain("c2-receipt-restaurant-per-guest", "receipt", buildRestaurantGuests),
  plain("c2-invoice-hotel-city-tax", "invoice", buildHotelCityTax),
  plain("c2-invoice-reverse-charge", "invoice", buildReverseCharge),
  plain("c2-receipt-pharmacy-copay", "receipt", buildPharmacy),
  plain("c2-other-payslip", "other", buildPayslip),
  plain("c2-other-tax-assessment", "other", buildTaxAssessment),
  plain("c2-ambiguous-dot-three-decimals", "bank_statement", buildDotAmbiguous),
  plain("c2-ambiguous-two-totals", "receipt", buildTwoTotals),
];
