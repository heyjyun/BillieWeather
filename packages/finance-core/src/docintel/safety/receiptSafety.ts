// Receipts and invoices: what stands behind the total, and what a matching sum does not settle.
//
// "subtotal + tax = total" holding says the three figures belong together. It does not say that this total is what was
// paid (a deposit was deducted, a tip was added below), that the document takes money rather than gives it back
// (a credit note), or whose expense it is (an invoice is income for one party and an expense for the other).

import type { FinancialDocument, Segment } from "../ir";
import { amountReadings, type AmountContext } from "../lexical";
import { parseReceiptText } from "../../receipt/parse";
import { roleOf } from "../receipt";
import { CREDIT_NOTE, OTHER_PAYABLE } from "./lexicon";
import { currencyGrade } from "./statementSafety";
import { worstDecision, type Decision, type DimensionAssessment, type FieldAssessment, type Grade, type ReceiptAssessment, type SafetyPolicy } from "./types";

export interface ReceiptContext {
  today: string;
  /** Whose document this is, when the person importing it has said so. An invoice does not say it by itself. */
  party?: "payer" | "issuer" | null;
}

const dim = (dimension: DimensionAssessment["dimension"], grade: Grade, basis: DimensionAssessment["basis"], ...reasons: string[]): DimensionAssessment => ({ dimension, grade, basis, reasons });
const STRENGTH: Record<Grade, number> = { established: 2, supported: 1, weak: 0, absent: 0, contradicted: -2 };

function decide(grade: Grade, present: boolean): Decision {
  if (grade === "contradicted") return "conflicting_evidence";
  if (!present || grade === "absent") return "insufficient_evidence";
  return grade === "weak" ? "review_required" : "verified_candidate";
}

export function assessReceipt(document: FinancialDocument, policy: SafetyPolicy, context: ReceiptContext, capped: Decision | null): ReceiptAssessment {
  const receipt = document.receipt!;
  const amountContext: AmountContext = { decimal: document.decimal, exponent: document.exponent };
  const rows = document.pages.flatMap((page) => page.rows);
  const text = rows.map((row) => row.text).join("\n");
  const total = receipt.total.value;
  const held = document.constraints.filter((item) => item.holds).map((item) => item.code);
  const failed = document.constraints.filter((item) => !item.holds).map((item) => item.code);
  const reasons: string[] = [];

  // ---- total
  const arithmetic = held.some((code) => code.startsWith("subtotal") && code.endsWith("=total"));
  const paid = held.includes("tender=total");
  const itemised = held.includes("items=total") || (held.includes("items=subtotal") && arithmetic);
  const totalReasons: string[] = [...(arithmetic ? ["parts_add_up"] : []), ...(paid ? ["payment_equals_total"] : []), ...(itemised ? ["items_add_up"] : [])];
  // A second reader of the same text: the receipt parser the app already ships. Agreement is a (weak) witness; disagreement is a conflict.
  let legacy: number | null = null;
  try {
    const parsed = parseReceiptText(rows.map((row) => ({ text: row.text, confidence: null })), { defaultCurrency: document.currency.value, today: context.today });
    const value = parsed.total.value === null ? NaN : Number(parsed.total.value);
    legacy = Number.isFinite(value) ? Math.round(value * 10 ** document.exponent) : null;
  } catch { legacy = null; }
  const legacyAgrees = legacy !== null && total !== null && Math.abs(legacy) === Math.abs(total);
  // Figures the document's arithmetic identifies as something other than the total: an amount still due after an advance,
  // what was handed over, the change. A reader that took one of them for the total is explained, not a rival reading.
  const explainedFields = [receipt.amountDue, receipt.prepaid, receipt.tendered, receipt.change].filter((item): item is NonNullable<typeof item> => item !== undefined && item.value !== null);
  const explainedValues = new Set(explainedFields.map((item) => Math.abs(item.value!)));
  const explainedSegments = new Set(explainedFields.flatMap((item) => item.provenance.map((source) => source.segment)));
  const legacyExplained = legacy !== null && explainedValues.has(Math.abs(legacy));
  const legacyDisagrees = legacy !== null && total !== null && !legacyAgrees && !legacyExplained;
  if (legacyAgrees) totalReasons.push("second_reader_agrees");

  // Another payable figure on the page with a different value: a balance after a deposit, an amount already paid.
  const totalSegments = new Set(receipt.total.provenance.map((item) => item.segment));
  const totalRowIndex = rows.findIndex((row) => row.segments.some((segment) => totalSegments.has(segment.id)));
  const literal = (segment: Segment) => (/\d/.test(segment.text) ? amountReadings(segment.text, amountContext).find((item) => item.cost === 0)?.minor ?? null : null);
  let otherPayable = false;
  let largerBelow = false;
  rows.forEach((row, index) => {
    if (total === null) return;
    const values = row.segments.map(literal).filter((value): value is number => value !== null && value !== 0);
    if (values.length === 0) return;
    if (row.segments.some((segment) => explainedSegments.has(segment.id))) return;
    const last = Math.abs(values[values.length - 1]);
    if (OTHER_PAYABLE.test(row.text) && last !== Math.abs(total) && !row.segments.some((segment) => totalSegments.has(segment.id))) otherPayable = true;
    const role = roleOf(row.text);
    if (totalRowIndex >= 0 && index > totalRowIndex && last > Math.abs(total) && role !== "tender" && role !== "change" && /[.,]\d{2}\b|\d{3}/.test(row.text)) largerBelow = true;
  });

  let totalGrade: Grade;
  if (total === null) { totalGrade = "absent"; totalReasons.push("total_not_read"); }
  else if (receipt.total.status === "conflict" || failed.includes("tender=total") || (failed.length > 0 && !arithmetic && !paid)) { totalGrade = "contradicted"; totalReasons.push(failed[0] ? `fails:${failed[0]}` : "identity_fails"); }
  else if (legacyDisagrees) { totalGrade = "contradicted"; totalReasons.push("second_reader_disagrees"); }
  else if (receipt.total.status === "ambiguous") { totalGrade = "weak"; totalReasons.push("several_readings_fit"); }
  else if (otherPayable) { totalGrade = "weak"; totalReasons.push("another_payable_amount_printed"); }
  else if (largerBelow) { totalGrade = "weak"; totalReasons.push("larger_amount_below_total"); }
  // Two identities that do not share their figures: the parts add up and the payment equals the result, or the items add
  // up and the payment (less the change) equals the result. One alone is a single witness.
  else if ((arithmetic && (paid || itemised || legacyAgrees)) || (itemised && paid)) totalGrade = "established";
  else if (arithmetic || paid || itemised) totalGrade = "supported";
  else { totalGrade = "weak"; totalReasons.push("no_identity_tests_it"); }
  let totalDecision = decide(totalGrade, total !== null);
  if (totalDecision === "verified_candidate" && policy.requireIndividualWitness && totalGrade !== "established") { totalDecision = "review_required"; totalReasons.push("single_witness_only"); }
  if (totalDecision === "verified_candidate" && receipt.total.edits.length > 0) { totalDecision = arithmetic && (paid || itemised) ? "suggested_correction" : "review_required"; totalReasons.push("reading_differs_from_text"); }

  // ---- direction: does the document take money or give it back, and whose is it
  const creditWords = CREDIT_NOTE.test(text);
  const directionReasons: string[] = [];
  let directionGrade: Grade;
  if (total === null) { directionGrade = "absent"; directionReasons.push("total_not_read"); }
  else if (creditWords && total > 0) { directionGrade = "contradicted"; directionReasons.push("credit_wording_but_positive_total"); }
  else if (total < 0) { directionGrade = creditWords ? "established" : "supported"; directionReasons.push("negative_total_printed", ...(creditWords ? ["credit_wording"] : [])); }
  else if (document.docType === "invoice" && !context.party) { directionGrade = "absent"; directionReasons.push("invoice_party_not_known"); }
  else { directionGrade = "supported"; directionReasons.push(context.party ? `party:${context.party}` : "retail_receipt_is_the_holders_purchase"); }
  if (!policy.requireDirectionEvidence && directionGrade === "absent" && total !== null) directionGrade = "supported";

  // ---- date
  // A line that prints two different dates is a period (a billing period, a stay): neither end is the day of a purchase.
  const dateSegments = new Set(receipt.date.provenance.map((item) => item.segment));
  const dateRow = rows.find((row) => row.segments.some((segment) => dateSegments.has(segment.id)));
  const datesOn = (value: string) => new Set([...value.normalize("NFKC").matchAll(/\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/g)].map((match) => match[0]));
  const dateInRange = dateRow !== undefined && datesOn(dateRow.text).size >= 2;
  const dateReasons: string[] = [];
  let dateGrade: Grade;
  const date = receipt.date.value;
  if (date === null) { dateGrade = "absent"; dateReasons.push("date_not_read"); }
  else if (receipt.date.status !== "read" || document.issues.some((item) => item.code === "date_order_ambiguous")) { dateGrade = "weak"; dateReasons.push("day_month_order_not_proven"); }
  else if (dateInRange) { dateGrade = "weak"; dateReasons.push("date_is_one_end_of_a_printed_period"); }
  else if (receipt.date.edits.length > 0) { dateGrade = "weak"; dateReasons.push("date_reading_differs_from_text"); }
  else if (date > context.today) { dateGrade = "weak"; dateReasons.push("date_in_the_future"); }
  else if (receipt.dueDate.value !== null && receipt.dueDate.value === date) { dateGrade = "weak"; dateReasons.push("same_as_due_date"); }
  // Nothing on a receipt witnesses its date; a literal, unambiguous reading is the most there is.
  else { dateGrade = "supported"; dateReasons.push("read_as_printed", "no_independent_witness"); }

  const currency = currencyGrade(document);
  const curGrade: Grade = policy.requireCurrencyEvidence ? currency.grade : currency.grade === "weak" ? "supported" : currency.grade;
  const fields: FieldAssessment[] = [
    { field: "total", critical: true, decision: totalDecision, dimensions: [dim("amount", totalGrade, "deterministic", ...totalReasons), dim("constraint", arithmetic ? "established" : paid || itemised ? "supported" : failed.length > 0 ? "contradicted" : "absent", "deterministic", ...held, ...failed.map((code) => `fails:${code}`))], reasons: totalReasons },
    { field: "direction", critical: true, decision: decide(directionGrade, total !== null), dimensions: [dim("direction", directionGrade, creditWords ? "heuristic" : "deterministic", ...directionReasons)], reasons: directionReasons },
    { field: "date", critical: true, decision: decide(dateGrade, date !== null), dimensions: [dim("date", dateGrade, "deterministic", ...dateReasons)], reasons: dateReasons },
    { field: "currency", critical: true, decision: decide(curGrade, document.currency.value !== null), dimensions: [{ ...currency, grade: curGrade }], reasons: currency.reasons },
    { field: "identity", critical: true, decision: "verified_candidate", dimensions: [dim("completeness", receipt.number.value !== null ? "established" : "supported", "deterministic", receipt.number.value !== null ? "document_number_read" : "no_document_number")], reasons: [] },
    { field: "merchant", critical: false, decision: receipt.merchant.value === null ? "insufficient_evidence" : "verified_candidate", dimensions: [dim("semantic", receipt.merchant.value === null ? "absent" : "supported", "heuristic", "first_lines")], reasons: [] },
  ];
  let decision = worstDecision(fields.filter((item) => item.critical).map((item) => item.decision));
  if (capped && worstDecision([decision, capped]) !== decision) { decision = capped; reasons.push("document_level_cap"); }
  for (const item of fields) if (item.critical && item.decision !== "verified_candidate") reasons.push(`${item.field}:${item.reasons[item.reasons.length - 1] ?? item.decision}`);
  const strength = STRENGTH[totalGrade] * 2 + STRENGTH[directionGrade] + STRENGTH[dateGrade] + STRENGTH[curGrade] + (paid ? 1 : 0) + (itemised ? 1 : 0) + (legacyAgrees ? 1 : 0);
  return { decision, fields, tier: `${decision}|tot:${totalGrade}|dir:${directionGrade}|date:${dateGrade}|cur:${curGrade}`, strength, reasons };
}
