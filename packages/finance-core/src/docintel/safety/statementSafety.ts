// What a statement's arithmetic proves, what it cannot see, and what else on the page closes each gap.
//
// The identities H1 checks (previous balance + amount = balance; opening + net = closing) are invariant under a set of
// transformations. Each one is a way for a "reconciled" document to be wrong:
//
//   sign_frame        negate everything            a card's amount owed read as a bank balance
//   scale             multiply by 10^k             a lost decimal mark, a currency without minor units
//   currency          relabel the unit             the book currency assumed for a foreign account
//   row_association   move (amount, balance)       the right figures on the wrong date and description
//   ends              drop leading/trailing rows   a statement that starts or stops early
//   compensation      change amounts under a sum   two misreads that cancel, or amounts permuted among rows
//   duplication       count a row twice / once     a line photographed twice; two real identical purchases
//
// A value is verified only when, for every transformation that could change it, something on the page that is not
// arithmetic rules the transformation out. This file finds that evidence, or says that it is not there.

import type { Field, FinancialDocument, FinPage, Segment, TransactionRecord, VisualRow } from "../ir";
import { groupsToIso, settleGroupOrder, twoDigitGroups } from "../conventions";
import { amountReadings, dateReadings, type AmountContext } from "../lexical";
import { repairSpans, type BrokenSpan, type SpanRepair } from "./corrections";
import { INFLOW, OUTFLOW } from "./lexicon";
import {
  worst, worstDecision,
  type CriticalField, type Decision, type DimensionAssessment, type FieldAssessment, type Grade, type ResidualReport, type SafetyPolicy,
  type SymmetryCheck, type TransactionAssessment, type WitnessKind,
} from "./types";

interface Witness { kind: WitnessKind; span: number; doubly: boolean; from: number }

const usable = (field: Field<number>): number | null => (field.value !== null && (field.status === "proven" || field.status === "read" || field.status === "repaired") ? field.value : null);

/**
 * Which printed identity witnesses each amount, recomputed from the values alone (independent of H1's solver).
 * A span runs from one printed balance to the next; with one amount in it the amount is pinned, with several only their sum is.
 */
export function chainWitnesses(document: FinancialDocument): ChainWitnesses {
  // A card statement prints its running figure as the amount owed, so a purchase (negative here) raises it. One orientation
  // is used for the whole document: the one under which fewer spans break. Mixing them row by row would let any pair of
  // figures "reconcile".
  const direct = walkChain(document, 1);
  if (direct.breaks === 0) return direct;
  const owed = walkChain(document, -1);
  return owed.breaks < direct.breaks ? owed : direct;
}

/** The independent tables of a statement: its sections, or the whole of it. Each has its own balances and its own order. */
export function tablesOf(statement: NonNullable<FinancialDocument["statement"]>): Array<{ first: number; count: number; opening: Field<number>; closing: Field<number> }> {
  const sections = statement.sections ?? [];
  if (sections.length === 0) return [{ first: 0, count: statement.transactions.length, opening: statement.opening, closing: statement.closing }];
  return sections.map((section) => ({ first: section.first, count: section.count, opening: section.opening, closing: section.closing }));
}

function walkChain(document: FinancialDocument, orientation: 1 | -1): ChainWitnesses {
  const statement = document.statement!;
  // Sections are walked one by one: a balance never carries from one table into the next.
  const parts = tablesOf(statement).map((table) => walkTable(statement.transactions.slice(table.first, table.first + table.count), table.opening, table.closing, orientation, table.first));
  return {
    rows: parts.flatMap((part) => part.rows), orientation, broken: parts.flatMap((part) => part.broken), breaks: parts.reduce((sum, part) => sum + part.breaks, 0),
    openingAnchored: parts.length > 0 && parts.every((part) => part.openingAnchored), closingAnchored: parts.length > 0 && parts.every((part) => part.closingAnchored),
  };
}

function walkTable(records: readonly TransactionRecord[], openingField: Field<number>, closingField: Field<number>, orientation: 1 | -1, offset: number): ChainWitnesses {
  const rows: Witness[] = records.map((_, index) => ({ kind: "unanchored" as WitnessKind, span: 0, doubly: false, from: index + offset }));
  const spanEnd: boolean[] = records.map(() => false);
  const opening = usable(openingField);
  const closing = usable(closingField);
  let anchor = opening;
  let pending: number[] = [];
  let breaks = 0;
  const broken: BrokenSpan[] = [];
  let openingAnchored = false;
  let first = true;
  const settle = (target: number): boolean => {
    const amounts = pending.map((index) => usable(records[index].amount));
    if (anchor === null || amounts.some((value) => value === null)) return false;
    const holds = anchor + orientation * amounts.reduce<number>((sum, value) => sum + (value ?? 0), 0) === target;
    for (const index of pending) rows[index] = { kind: holds ? (pending.length === 1 ? "individual" : "joint") : "broken", span: pending.length, doubly: false, from: pending[0] + offset };
    if (!holds) { breaks += 1; broken.push({ from: pending[0] + offset, span: pending.length, differenceMinor: orientation * (target - anchor) - amounts.reduce<number>((sum, value) => sum + (value ?? 0), 0) }); }
    return holds;
  };
  records.forEach((record, index) => {
    pending.push(index);
    const balance = usable(record.balance);
    if (balance === null) return;
    const held = settle(balance);
    if (held) spanEnd[index] = true;
    if (first && held && opening !== null) openingAnchored = true;
    first = false;
    anchor = balance;
    pending = [];
  });
  let closingAnchored = false;
  if (closing !== null) {
    if (pending.length > 0) {
      closingAnchored = settle(closing);
      if (first && closingAnchored && opening !== null) openingAnchored = true;
    } else closingAnchored = anchor === closing && records.length > 0;
  }
  // A balance that closes one span and opens the next is witnessed twice: a misread of it breaks both.
  for (let index = 0; index < records.length; index += 1) {
    if (!spanEnd[index]) continue;
    const next = spanEnd.indexOf(true, index + 1);
    const followed = next >= 0 ? rows[next].kind === "individual" || rows[next].kind === "joint" : closingAnchored && index === records.length - 1 ? true : closingAnchored && pending.length > 0;
    if (followed) rows[index] = { ...rows[index], doubly: true };
  }
  return { rows, openingAnchored, closingAnchored, breaks, orientation, broken };
}

export interface ChainWitnesses { rows: Witness[]; openingAnchored: boolean; closingAnchored: boolean; breaks: number; orientation: 1 | -1; broken: BrokenSpan[] }

interface Geometry { segments: Map<number, Segment>; rowOf: Map<number, VisualRow>; pageOf: Map<number, FinPage>; poorRows: Set<number> }

/** Row geometry: a row whose segments spread over a third of the distance to its neighbour may hold another row's tokens. */
function geometry(document: FinancialDocument): Geometry {
  const segments = new Map<number, Segment>();
  const rowOf = new Map<number, VisualRow>();
  const pageOf = new Map<number, FinPage>();
  const poorRows = new Set<number>();
  for (const page of document.pages) {
    const centres = page.rows.map((row) => (row.segments.length > 0 ? row.segments.reduce((sum, segment) => sum + segment.cy, 0) / row.segments.length : (row.top + row.bottom) / 2));
    page.rows.forEach((row, index) => {
      for (const segment of row.segments) { segments.set(segment.id, segment); rowOf.set(segment.id, row); pageOf.set(segment.id, page); }
      if (row.segments.length < 2) return;
      const spread = Math.max(...row.segments.map((segment) => Math.abs(segment.cy - centres[index])));
      const gaps = [centres[index] - (centres[index - 1] ?? -Infinity), (centres[index + 1] ?? Infinity) - centres[index]].filter((gap) => Number.isFinite(gap) && gap > 0);
      const gap = gaps.length > 0 ? Math.min(...gaps) : Infinity;
      if (spread > gap * 0.34) poorRows.add(row.id);
    });
  }
  return { segments, rowOf, pageOf, poorRows };
}

const OTHER_CURRENCY = /(?<![A-Za-z])([A-Z]{3})(?![A-Za-z])|[$€£¥₩₹]/g;

/** A currency code or sign in an amount's own text that is not the document's currency. */
function foreignMark(text: string, currency: string | null): boolean {
  if (!currency) return false;
  const symbols: Record<string, string[]> = { "$": ["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN", "TWD"], "€": ["EUR"], "£": ["GBP"], "¥": ["JPY", "CNY"], "₩": ["KRW"], "₹": ["INR"] };
  for (const match of text.normalize("NFKC").matchAll(OTHER_CURRENCY)) {
    if (match[1]) { if (match[1] !== currency && match[1] !== "CR" && match[1] !== "DR" && /\d/.test(text)) return true; } else if (!(symbols[match[0]] ?? []).includes(currency)) return true;
  }
  return false;
}

/** Whether the printed text shows the currency's minor unit (the evidence against a power-of-ten error). */
function scalePrinted(text: string, exponent: number): boolean {
  const clean = text.normalize("NFKC").replace(/\s+/g, "");
  if (exponent === 0) return !/[.,]\d{1,2}(?!\d)\D*$/.test(clean);
  if (new RegExp(`[.,]\\d{${exponent}}(?!\\d)`).test(clean)) return true;
  // Whole units with grouping ("107,580" in a currency of two decimals that is printed without them): every separator is
  // followed by exactly three digits, which no reading with this currency's minor unit allows. A bare digit run is not
  // evidence (a lost decimal mark leaves one), and neither is this shape in a three-decimal currency.
  return exponent !== 3 && /^[^\d]*\d{1,3}(?:[.,'][0-9]{3})+[^\d]*$/.test(clean);
}

export function currencyGrade(document: FinancialDocument, record?: TransactionRecord): DimensionAssessment {
  // A section that names its own currency decides the unit of its rows, whatever the book or the person assumed for the
  // document: the printed code is the evidence, and a different assumed currency is not allowed to relabel the amount.
  if (record?.currency?.value) return { dimension: "currency", grade: "established", basis: "deterministic", reasons: ["named_on_section"] };
  if (record && (document.statement?.sections ?? []).some((section) => section.currency.value !== null) && !document.currency.evidence.some((item) => item.code === "chosen_by_person")) {
    // Other sections name their currency and this one does not: the document's general evidence does not reach it.
    return { dimension: "currency", grade: "absent", basis: "deterministic", reasons: ["section_names_no_currency"] };
  }
  const codes = document.currency.evidence.map((item) => item.code);
  const field = document.currency;
  let grade: Grade;
  let reason: string;
  if (field.value === null || field.status === "ambiguous" || field.status === "conflict") [grade, reason] = ["absent", field.status === "ambiguous" ? "currency_ambiguous" : "currency_not_found"];
  else if (codes.includes("chosen_by_person")) [grade, reason] = ["established", "chosen_by_person"];
  else if (codes.includes("iso_code") || codes.includes("currency_label")) [grade, reason] = ["established", "named_on_document"];
  else if (codes.includes("book_currency_default")) [grade, reason] = ["weak", "book_currency_assumed"];
  else if (codes.includes("book_currency_fits_symbol")) [grade, reason] = ["weak", "symbol_shared_book_currency_assumed"];
  else if (codes.includes("currency_symbol")) [grade, reason] = ["supported", codes.includes("decimal_precision") ? "symbol_and_precision" : "unambiguous_symbol"];
  else [grade, reason] = ["weak", "currency_evidence_unknown"];
  return { dimension: "currency", grade, basis: "deterministic", reasons: [reason] };
}

export interface StatementSafety {
  transactions: TransactionAssessment[];
  symmetries: SymmetryCheck[];
  dimensions: DimensionAssessment[];
  residual: ResidualReport;
  repairs: SpanRepair[];
}

const field = (name: FieldAssessment["field"], critical: boolean, dimensions: DimensionAssessment[], decision: Decision, reasons: string[]): FieldAssessment => ({ field: name, critical, decision, dimensions, reasons });
const dim = (dimension: DimensionAssessment["dimension"], grade: Grade, basis: DimensionAssessment["basis"], ...reasons: string[]): DimensionAssessment => ({ dimension, grade, basis, reasons });
const STRENGTH: Record<Grade, number> = { established: 2, supported: 1, weak: 0, absent: 0, contradicted: -2 };

/** The decision a critical field's grade allows: evidence that is missing is not the same as evidence that is thin. */
function decide(grade: Grade, valuePresent: boolean, needEstablished: boolean): Decision {
  if (grade === "contradicted") return "conflicting_evidence";
  if (!valuePresent || grade === "absent") return "insufficient_evidence";
  if (grade === "weak" || (needEstablished && grade !== "established")) return "review_required";
  return "verified_candidate";
}

export function assessStatement(document: FinancialDocument, policy: SafetyPolicy, capped: Decision | null): StatementSafety {
  const statement = document.statement!;
  const records = statement.transactions;
  const context: AmountContext = { decimal: document.decimal, exponent: document.exponent };
  const { rows: witnesses, openingAnchored, closingAnchored, breaks, broken } = chainWitnesses(document);
  const geo = geometry(document);
  const issue = (code: string) => document.issues.some((item) => item.code === code);
  const currency = currencyGrade(document);

  // ---- sign frame: what says that a positive amount is money arriving on the holder's account.
  // Each independent table has its own frame (a card's section beside a current account's); words in one table say
  // nothing about the signs of another.
  const named = statement.columns.some((column) => (column.role === "debit" || column.role === "credit") && column.evidence.some((item) => item.kind === "header"));
  const polarity: number[] = records.map(() => 0);
  const sections = statement.sections ?? [];
  const scopes = sections.length > 0
    ? sections.map((section) => ({ first: section.first, count: section.count, sign: section.sign, header: section.header, issues: section.issues.map((item) => item.code as string) }))
    : [{ first: 0, count: records.length, sign: statement.sign, header: statement.header, issues: document.issues.map((item) => item.code as string) }];
  const scopeOf: number[] = records.map(() => 0);
  const frames = scopes.map((scope, scopeIndex): DimensionAssessment => {
    let agree = 0;
    let disagree = 0;
    for (let index = scope.first; index < scope.first + scope.count; index += 1) {
      scopeOf[index] = scopeIndex;
      const record = records[index];
      const text = record.description.value ?? "";
      const [inflow, outflow] = [INFLOW.test(text), OUTFLOW.test(text)];
      const amount = record.amount.value;
      if (inflow === outflow || amount === null || amount === 0) continue;
      const fits = inflow ? amount > 0 : amount < 0;
      if (fits) agree += 1; else disagree += 1;
      polarity[index] = fits ? 1 : -1;
    }
    const structural = scope.sign === "debit_credit_columns" ? (named ? "debit_credit_headers" : "debit_credit_columns_inferred")
      : scope.sign === "card_positive_is_charge" ? "card_wording" : scope.sign === "signed" ? "explicit_signs" : scope.sign === "from_balance" ? "balance_movement" : null;
    if (disagree >= 2 && disagree > agree) return dim("direction", "contradicted", "heuristic", "descriptions_contradict_signs", `agree:${agree}`, `disagree:${disagree}`);
    if (scope.sign === "unproven" || structural === null) return dim("direction", "absent", "deterministic", "sign_frame_not_evidenced");
    if (disagree > 0 && agree < disagree * 3) return dim("direction", "weak", "heuristic", structural, "descriptions_partly_disagree");
    if (structural === "balance_movement" || structural === "debit_credit_columns_inferred") {
      // Direction read off the balance, or off which unnamed column a figure sits in, is the arithmetic's own frame: the
      // bank/card symmetry is open until words on the page close it.
      return agree >= 2 ? dim("direction", "supported", "heuristic", structural, "descriptions_agree") : dim("direction", "weak", "deterministic", structural, "no_independent_direction_evidence");
    }
    return agree >= 1 ? dim("direction", "established", "heuristic", structural, "descriptions_agree") : dim("direction", "supported", "deterministic", structural);
  });
  // The document's frame is its weakest table's.
  const frame = frames.reduce<DimensionAssessment>((low, item) => (worst([low.grade, item.grade]) === low.grade ? low : item), frames[0] ?? dim("direction", "absent", "deterministic", "sign_frame_not_evidenced"));

  // ---- residual: money and dates in the transaction area that the interpretation does not use
  const residual = residualOf(document, context);
  const perRecordResidual = new Map<string, number>();
  for (const id of residual.unexplainedSegments) {
    const row = geo.rowOf.get(id);
    const owner = row ? records.find((record) => record.rows.includes(row.id)) : undefined;
    if (owner) perRecordResidual.set(owner.id, (perRecordResidual.get(owner.id) ?? 0) + 1);
  }

  // ---- duplicates: identical date, amount and description
  const keyOf = (record: TransactionRecord) => `${record.date.value}|${record.amount.value}|${(record.description.value ?? "").toLowerCase()}`;
  const seen = new Map<string, number[]>();
  records.forEach((record, index) => { if (record.amount.value !== null) seen.set(keyOf(record), [...(seen.get(keyOf(record)) ?? []), index]); });

  const spanClean = (from: number, span: number): boolean => records.slice(from, from + span).every((record) => record.amount.value !== null && record.amount.edits.length === 0
    && record.amount.status !== "ambiguous" && !record.issues.some((item) => item.code === "low_confidence" || item.code === "garbled")
    && scalePrinted(record.amount.provenance.map((item) => item.text).join(" "), document.exponent));
  const dateWitness = dateWitnesses(document);
  // A date printed as three two-digit groups: recomputed here from the printed tokens, whatever H1 chose. The date stands
  // only if the document's dates leave one group order and the value is the one that order gives.
  const printedDates = records.map((record) => record.date.provenance.map((item) => item.text).join(""));
  const groupVerdict = settleGroupOrder(printedDates.filter((text) => twoDigitGroups(text) !== null), document.today ?? "9999-12-31", statement.periodStart && statement.periodEnd ? { start: statement.periodStart, end: statement.periodEnd } : null);
  const chosenOrder = document.dateOrderChosen === true;
  // H5: nothing on the page tests a date, so another engine reading a different date in the same cell is the one
  // signal there is that it was misread. (Engines agreeing is not counted as proof: they share mistakes.)
  const enginesDisagreeOnDate = (record: TransactionRecord): boolean => record.date.provenance.some((source) => {
    const segment = geo.segments.get(source.segment);
    return (segment?.alternates ?? []).some((alternate) => dateReadings(alternate.text, null).some((reading) => reading.cost === 0 && (reading.iso !== null || reading.partial !== null)) && alternate.text.replace(/\s+/g, "") !== segment!.text.replace(/\s+/g, ""));
  });
  const groupOrderOpen = (record: TransactionRecord): boolean => {
    const groups = twoDigitGroups(record.date.provenance.map((item) => item.text).join(""));
    if (!groups || chosenOrder) return false;
    return groupVerdict.order === null || groupsToIso(groups, groupVerdict.order) !== record.date.value;
  };
  const semanticOf = (scope: (typeof scopes)[number]): Grade => (scope.issues.includes("column_uncertain") ? "weak" : scope.header === "found" ? "established" : "supported");
  const documentSemantic: Grade = worst(scopes.map(semanticOf));
  const transactions: TransactionAssessment[] = records.map((record, index) => {
    const frame = frames[scopeOf[index]];
    const semanticBase = semanticOf(scopes[scopeOf[index]]);
    const witness = witnesses[index];
    const has = (code: string, name?: string) => record.issues.some((item) => item.code === code && (name === undefined || item.field === name));
    const reasons: string[] = [];

    // recognition and layout undermine every field read from the row
    const lowRecognition = has("low_confidence") || has("garbled");
    const recognition = dim("recognition", lowRecognition ? "weak" : record.amount.edits.length + record.date.edits.length > 0 ? "supported" : "established", "deterministic",
      lowRecognition ? "engine_flagged_low_confidence" : record.amount.edits.length + record.date.edits.length > 0 ? "reading_differs_from_text" : "read_as_printed");
    const amountSegment = record.amount.provenance[0]?.segment;
    const dateSegment = record.date.provenance[0]?.segment;
    const amountRow = amountSegment !== undefined ? geo.rowOf.get(amountSegment) : undefined;
    const dateRow = dateSegment !== undefined ? geo.rowOf.get(dateSegment) : undefined;
    const poor = [amountRow, dateRow].some((row) => row !== undefined && geo.poorRows.has(row.id));
    const dateElsewhere = dateRow !== undefined && !record.rows.includes(dateRow.id);
    const layout = dim("layout", has("page_uncertain") || has("column_uncertain") ? "weak" : poor ? "weak" : "established", "deterministic",
      has("page_uncertain") ? "page_orientation_uncertain" : has("column_uncertain") ? "column_uncertain" : poor ? "row_separation_poor" : "row_and_column_clear");

    // amount
    const text = record.amount.provenance.map((item) => item.text).join(" ");
    const scaled = record.amount.value !== null && scalePrinted(text, document.exponent) && !issue("decimal_ambiguous");
    const unit = record.currency?.value ?? document.currency.value;
    const currency = currencyGrade(document, record);
    const foreign = record.amount.value !== null && foreignMark(text, unit);
    const literal = record.amount.edits.length === 0;
    let amountGrade: Grade;
    const amountReasons: string[] = [];
    if (record.amount.value === null) { amountGrade = "absent"; amountReasons.push("amount_not_read"); }
    else if (witness.kind === "broken" || record.amount.status === "conflict") { amountGrade = "contradicted"; amountReasons.push("identity_fails"); }
    else if (foreign) { amountGrade = "contradicted"; amountReasons.push("amount_carries_other_currency"); }
    else if (record.amount.status === "ambiguous") { amountGrade = "weak"; amountReasons.push("several_readings_fit"); }
    else if (!scaled) { amountGrade = "weak"; amountReasons.push(issue("decimal_ambiguous") ? "decimal_mark_ambiguous" : "minor_unit_not_evidenced"); }
    else if (witness.kind === "individual") { amountGrade = "established"; amountReasons.push("individual_balance_link", ...(witness.doubly ? ["balance_witnessed_twice"] : [])); }
    else if (witness.kind === "joint") {
      // A sum over several amounts is a checksum: it catches any single misread and no pair that cancels, and it says
      // nothing about which row an amount belongs to. Where every figure under the sum was read exactly as printed, a
      // cancelling pair needs two independent clean misreads; a policy may accept that, the strict one does not.
      const clean = spanClean(witness.from, witness.span);
      amountGrade = !policy.requireIndividualWitness && clean ? "established" : "weak";
      amountReasons.push(clean ? "jointly_consistent_all_read_as_printed" : "jointly_consistent_only", `span:${witness.span}`);
    }
    else { amountGrade = "weak"; amountReasons.push("no_identity_tests_it"); }
    if ((perRecordResidual.get(record.id) ?? 0) > 0 && policy.enforceResidual && amountGrade !== "contradicted" && amountGrade !== "absent") { amountGrade = "weak"; amountReasons.push("another_amount_beside_it"); }
    let amountDecision = decide(amountGrade, record.amount.value !== null, true);
    // A correction: the reading differs from the text. It is never a verified value; it is suggested when the arithmetic
    // pins it on both sides (the balance before and after are witnessed) and no other reading fits.
    if (!literal && record.amount.value !== null && amountDecision === "verified_candidate") {
      amountDecision = witness.kind === "individual" && witness.doubly ? "suggested_correction" : "review_required";
      amountReasons.push(amountDecision === "suggested_correction" ? "correction_pinned_on_both_sides" : "correction_pinned_on_one_side_only");
    }

    // direction
    let directionGrade = frame.grade;
    const directionReasons = [...frame.reasons];
    if (record.amount.value === null) directionGrade = "absent";
    else if (polarity[index] < 0 && frame.grade !== "contradicted") { directionGrade = "weak"; directionReasons.push("this_description_disagrees"); }
    else if (has("direction_unproven")) { directionGrade = worst([directionGrade, "absent"]); directionReasons.push("direction_unproven"); }
    if (!policy.requireDirectionEvidence && directionGrade === "absent" && record.amount.value !== null) directionGrade = "supported";

    // date
    const dateReasons: string[] = [];
    let dateGrade: Grade;
    const reviewIssue = (code: string) => record.issues.some((item) => item.code === code && item.severity === "review");
    if (record.date.value === null) { dateGrade = "absent"; dateReasons.push("date_not_read"); }
    else if (has("date_out_of_sequence") || has("date_outside_period")) { dateGrade = "contradicted"; dateReasons.push(has("date_outside_period") ? "outside_printed_period" : "out_of_sequence"); }
    else if (record.date.status === "ambiguous" || has("date_order_ambiguous") || issue("date_order_ambiguous")) { dateGrade = "weak"; dateReasons.push("day_month_order_not_proven"); }
    else if (groupOrderOpen(record)) { dateGrade = "weak"; dateReasons.push("year_position_not_proven"); }
    else if (enginesDisagreeOnDate(record)) { dateGrade = "weak"; dateReasons.push("engines_disagree_on_date"); }
    else if (record.date.edits.length > 0) { dateGrade = "weak"; dateReasons.push("date_reading_differs_from_text"); }
    else if (reviewIssue("year_inferred")) { dateGrade = "weak"; dateReasons.push("year_guessed"); }
    else if (dateElsewhere) { dateGrade = "weak"; dateReasons.push("date_taken_from_another_row"); }
    else {
      // Nothing on a statement checks a date the way a balance checks an amount. Its place in the sequence bounds it
      // between its neighbours (or the printed period); inside that interval a misread cannot be seen.
      const witness = dateWitness[index];
      if (witness.kind === "inverted") { dateGrade = "weak"; dateReasons.push("date_order_breaks_here"); }
      else if (witness.kind === "unordered") { dateGrade = "weak"; dateReasons.push("dates_not_in_order_on_this_document"); }
      else if (witness.kind === "one_sided") { dateGrade = "weak"; dateReasons.push("date_bounded_on_one_side_only"); }
      else if (witness.kind === "near_posting") { dateGrade = "supported"; dateReasons.push("within_days_of_posting_date", `slack_days:${witness.slackDays}`); }
      else if (witness.slackDays === 0) { dateGrade = "established"; dateReasons.push("pinned_between_equal_neighbours"); }
      else if (policy.maxDateSlackDays !== null && witness.slackDays > policy.maxDateSlackDays) { dateGrade = "weak"; dateReasons.push("date_interval_wider_than_policy", `slack_days:${witness.slackDays}`); }
      else { dateGrade = "supported"; dateReasons.push("bounded_by_sequence", `slack_days:${witness.slackDays}`); }
    }
    if (policy.enforceResidual && residual.unexplainedDates > 0 && dateGrade !== "absent" && dateGrade !== "contradicted") { dateGrade = "weak"; dateReasons.push("other_dates_unexplained"); }

    // identity
    const twins = (seen.get(keyOf(record)) ?? []).filter((other) => other !== index);
    const identityGrade: Grade = has("duplicate_row") ? "weak" : twins.length === 0 ? "established" : witness.kind === "individual" && twins.every((other) => witnesses[other].kind === "individual") ? "supported" : "weak";
    const identityReasons = [has("duplicate_row") ? "flagged_duplicate" : twins.length === 0 ? "unique_in_document" : identityGrade === "supported" ? "identical_rows_each_moved_the_balance" : "identical_rows_not_separately_witnessed"];

    const curGrade: Grade = policy.requireCurrencyEvidence ? currency.grade : currency.grade === "weak" ? "supported" : currency.grade;
    const fields: FieldAssessment[] = [
      field("amount", true, [dim("amount", amountGrade, "deterministic", ...amountReasons), dim("constraint", witness.kind === "individual" ? "established" : witness.kind === "joint" ? "supported" : witness.kind === "broken" ? "contradicted" : "absent", "deterministic", `witness:${witness.kind}`)], amountDecision, amountReasons),
      field("direction", true, [dim("direction", directionGrade, frame.basis, ...directionReasons)], decide(directionGrade, record.amount.value !== null, false), directionReasons),
      field("date", true, [dim("date", dateGrade, "deterministic", ...dateReasons)], decide(dateGrade, record.date.value !== null, false), dateReasons),
      field("currency", true, [{ ...currency, grade: curGrade }], decide(curGrade, unit !== null, false), currency.reasons),
      field("identity", true, [dim("completeness", identityGrade, "deterministic", ...identityReasons)], decide(identityGrade, true, false), identityReasons),
      field("description", false, [dim("semantic", record.description.value === null ? "absent" : "supported", "deterministic", record.description.value === null ? "no_description" : "read_as_printed")], record.description.value === null ? "insufficient_evidence" : "verified_candidate", []),
    ];
    let decision = worstDecision(fields.filter((item) => item.critical).map((item) => item.decision));
    // What undermines the row as a whole: a verified field cannot stand on a row that may not be one row.
    if (decision === "verified_candidate" || decision === "suggested_correction") {
      if (recognition.grade === "weak") { decision = "review_required"; reasons.push("recognition_flagged"); }
      else if (layout.grade === "weak") { decision = "review_required"; reasons.push(layout.reasons[0]); }
      else if (semanticBase === "weak") { decision = "review_required"; reasons.push("column_roles_uncertain"); }
      else if (record.description.value === null) { decision = "review_required"; reasons.push("no_description"); }
    }
    if (capped && worstDecision([decision, capped]) !== decision) { decision = capped; reasons.push("document_level_cap"); }
    for (const item of fields) if (item.critical && item.decision !== "verified_candidate") reasons.push(`${item.field}:${item.reasons[0] ?? item.decision}`);
    const grades: Record<CriticalField, Grade> = { amount: amountGrade, direction: directionGrade, date: dateGrade, currency: curGrade, identity: identityGrade };
    const strength = Object.values(grades).reduce((sum, grade) => sum + STRENGTH[grade], 0) + (witness.kind === "individual" ? 2 : witness.kind === "joint" ? 1 : 0) + (witness.doubly ? 1 : 0)
      + STRENGTH[recognition.grade] + STRENGTH[layout.grade] + STRENGTH[semanticBase];
    return {
      id: record.id, decision, fields: [...fields.map((item) => ({ ...item, dimensions: [...item.dimensions, recognition, layout] }))],
      witness: { kind: witness.kind, span: witness.span, balanceDoublyWitnessed: witness.doubly },
      tier: `${decision}|w:${witness.kind}${witness.doubly ? "+" : ""}|amt:${amountGrade}|dir:${directionGrade}|date:${dateGrade}|cur:${curGrade}`, strength, reasons,
    };
  });

  // ---- document-level symmetries
  const anyAmount = records.some((record) => record.amount.value !== null);
  const joint = witnesses.filter((item) => item.kind === "joint").length;
  const individual = witnesses.filter((item) => item.kind === "individual").length;
  const allScaled = records.every((record) => record.amount.value === null || scalePrinted(record.amount.provenance.map((item) => item.text).join(" "), document.exponent));
  const poorShare = records.filter((record) => record.amount.provenance.some((item) => { const row = geo.rowOf.get(item.segment); return row !== undefined && geo.poorRows.has(row.id); })).length;
  const twinsUnwitnessed = [...seen.values()].filter((list) => list.length > 1 && !list.every((index) => witnesses[index].kind === "individual")).length;
  const endsGrade: Grade = breaks > 0 || issue("missing_pages") ? "contradicted" : openingAnchored && closingAnchored ? "established" : openingAnchored || closingAnchored ? "supported" : "absent";
  const symmetries: SymmetryCheck[] = [
    { symmetry: "sign_frame", broken: frame.grade === "established" || frame.grade === "supported", grade: frame.grade, reasons: frame.reasons },
    { symmetry: "scale", broken: allScaled && !issue("decimal_ambiguous"), grade: allScaled && !issue("decimal_ambiguous") ? "established" : "weak", reasons: [allScaled ? "minor_unit_printed_on_every_amount" : "minor_unit_missing_on_some_amounts", ...(issue("decimal_ambiguous") ? ["decimal_mark_ambiguous"] : [])] },
    { symmetry: "currency", broken: currency.grade === "established" || currency.grade === "supported", grade: currency.grade, reasons: currency.reasons },
    { symmetry: "row_association", broken: poorShare === 0 && residual.unexplainedDates === 0, grade: poorShare === 0 && residual.unexplainedDates === 0 ? "supported" : "weak", reasons: [poorShare === 0 ? "rows_well_separated" : `rows_poorly_separated:${poorShare}`, ...(residual.unexplainedDates > 0 ? [`unexplained_dates:${residual.unexplainedDates}`] : [])] },
    { symmetry: "ends", broken: endsGrade === "established", grade: endsGrade, reasons: [openingAnchored ? "opening_balance_anchors_first_row" : "first_row_not_anchored", closingAnchored ? "closing_balance_anchors_last_row" : "last_row_not_anchored", ...(breaks > 0 ? [`chain_breaks:${breaks}`] : [])] },
    { symmetry: "compensation", broken: anyAmount && joint === 0 && individual > 0, grade: !anyAmount ? "absent" : joint === 0 && individual > 0 ? "established" : joint > 0 ? "weak" : "absent", reasons: [`individually_witnessed:${individual}`, `jointly_only:${joint}`] },
    { symmetry: "duplication", broken: twinsUnwitnessed === 0 && !issue("duplicate_row"), grade: twinsUnwitnessed === 0 ? "established" : "weak", reasons: [twinsUnwitnessed === 0 ? "no_unwitnessed_identical_rows" : `identical_rows_unwitnessed:${twinsUnwitnessed}`] },
  ];
  const completeness: Grade = worst([endsGrade === "supported" ? "supported" : endsGrade, residual.unexplained > 0 || residual.unexplainedColumns > 0 ? "weak" : "established", twinsUnwitnessed > 0 ? "weak" : "established",
    records.some((record) => record.amount.value === null || record.date.value === null) ? "weak" : "established"]);
  const dimensions: DimensionAssessment[] = [
    frame, currency,
    dim("semantic", documentSemantic, "deterministic", statement.header === "found" ? "column_headers_understood" : "column_roles_from_arithmetic", ...(documentSemantic === "weak" ? ["column_roles_contested"] : [])),
    dim("completeness", completeness, "deterministic", ...symmetries.find((item) => item.symmetry === "ends")!.reasons, ...(residual.unexplained > 0 ? [`unexplained_amounts:${residual.unexplained}`] : [])),
    dim("constraint", breaks > 0 ? "contradicted" : individual > 0 && joint === 0 ? "established" : individual + joint > 0 ? "supported" : "absent", "deterministic", `individual:${individual}`, `joint:${joint}`, `breaks:${breaks}`),
    dim("layout", poorShare > 0 || issue("page_uncertain") ? "weak" : "established", "deterministic", poorShare > 0 ? `rows_poorly_separated:${poorShare}` : "rows_well_separated"),
  ];
  const unexplained = residual.unexplainedSegments.map((id) => geo.segments.get(id)).filter((segment): segment is Segment => segment !== undefined);
  const repairs = repairSpans(document, broken, unexplained, (segment) => geo.rowOf.get(segment)?.id);
  return { transactions, symmetries, dimensions, residual, repairs };
}

export interface DateWitness {
  /** bounded: between its neighbours in document order. near_posting: beside a posting date that is itself in order. */
  kind: "bounded" | "near_posting" | "one_sided" | "inverted" | "unordered";
  /** Width of the interval the sequence leaves open: the largest date error that nothing on the page would show. */
  slackDays: number;
}

const dayNumber = (iso: string): number => Math.round(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000);
const POSTING_WINDOW_DAYS = 10;

/** For every transaction, what its position in the document says about its date. Independent of H1's own sequence check. */
export function dateWitnesses(document: FinancialDocument): DateWitness[] {
  const statement = document.statement!;
  const records = statement.transactions;
  const order = (values: Array<number | null>) => {
    const dated = values.map((value, index) => ({ value, index })).filter((item): item is { value: number; index: number } => item.value !== null);
    let [up, down] = [0, 0];
    for (let index = 1; index < dated.length; index += 1) { if (dated[index].value > dated[index - 1].value) up += 1; else if (dated[index].value < dated[index - 1].value) down += 1; }
    const direction = down > up ? -1 : 1;
    const inversions = direction === 1 ? down : up;
    return { dated, direction, sorted: inversions === 0, mostlySorted: inversions * 4 <= up + down };
  };
  const [start, end] = [statement.periodStart ? dayNumber(statement.periodStart) : null, statement.periodEnd ? dayNumber(statement.periodEnd) : null];
  const out: DateWitness[] = records.map(() => ({ kind: "unordered" as const, slackDays: Number.POSITIVE_INFINITY }));
  // Each section is in its own order: the first row of one table is not bounded by the last row of the table above.
  for (const table of tablesOf(statement)) {
  const inTable = (index: number) => index >= table.first && index < table.first + table.count;
  // A date a row took from the row above it is that row's date again: it cannot stand as an independent neighbour that
  // pins the date it was copied from.
  const own = (record: TransactionRecord) => !record.date.evidence.some((item) => item.code === "date_inherited_from_group");
  const days = records.map((record, index) => (inTable(index) && record.date.value && own(record) ? dayNumber(record.date.value) : null));
  const posting = records.map((record, index) => (inTable(index) && record.postingDate.value ? dayNumber(record.postingDate.value) : null));
  const main = order(days);
  const post = order(posting);
  const nearPosting = (index: number): DateWitness | null => {
    const [date, posted] = [days[index], posting[index]];
    if (date === null || posted === null || !post.sorted || post.dated.length < 2) return null;
    const gap = Math.abs(posted - date);
    return gap <= POSTING_WINDOW_DAYS ? { kind: "near_posting", slackDays: POSTING_WINDOW_DAYS } : null;
  };
  main.dated.forEach((item, position) => {
    const near = nearPosting(item.index);
    if (!main.mostlySorted) { out[item.index] = near ?? { kind: "unordered", slackDays: Number.POSITIVE_INFINITY }; return; }
    const before = main.dated[position - 1]?.value ?? null;
    const after = main.dated[position + 1]?.value ?? null;
    const sign = main.direction;
    if ((before !== null && (item.value - before) * sign < 0) || (after !== null && (after - item.value) * sign < 0)) { out[item.index] = near ?? { kind: "inverted", slackDays: Number.POSITIVE_INFINITY }; return; }
    // The printed period stands in for the neighbour a first or last row does not have.
    const low = sign === 1 ? before ?? start : after ?? start;
    const high = sign === 1 ? after ?? end : before ?? end;
    if (low === null || high === null) { out[item.index] = near ?? { kind: "one_sided", slackDays: Number.POSITIVE_INFINITY }; return; }
    out[item.index] = high < low ? (near ?? { kind: "inverted", slackDays: Number.POSITIVE_INFINITY }) : { kind: "bounded", slackDays: high - low };
  });
  }
  return out;
}

/** Money-shaped and date-shaped tokens between the first and last transaction that no field uses, and why they may be there. */
function residualOf(document: FinancialDocument, context: AmountContext): ResidualReport {
  const statement = document.statement!;
  const records = statement.transactions;
  const used = new Set<number>();
  const note = (item: Field<unknown>) => { for (const source of item.provenance) used.add(source.segment); };
  for (const record of records) for (const item of [record.date, record.postingDate, record.description, record.amount, record.balance]) note(item as Field<unknown>);
  note(statement.opening as Field<unknown>); note(statement.closing as Field<unknown>);
  const known = new Set<number>();
  for (const record of records) { if (record.balance.value !== null) known.add(Math.abs(record.balance.value)); }
  for (const value of [statement.opening.value, statement.closing.value, ...(statement.sections ?? []).flatMap((section) => [section.opening.value, section.closing.value])]) if (value !== null) known.add(Math.abs(value));
  // Sums a summary line may print: any run of up to 12 consecutive amounts, each page's net, all debits, all credits.
  const sums = new Set<number>();
  const amounts = records.map((record) => record.amount.value ?? 0);
  for (let start = 0; start < amounts.length; start += 1) {
    let sum = 0;
    for (let end = start; end < Math.min(amounts.length, start + 12); end += 1) { sum += amounts[end]; if (end > start) sums.add(Math.abs(sum)); }
  }
  sums.add(Math.abs(amounts.filter((value) => value < 0).reduce((sum, value) => sum + value, 0)));
  sums.add(Math.abs(amounts.filter((value) => value > 0).reduce((sum, value) => sum + value, 0)));
  sums.add(Math.abs(amounts.reduce((sum, value) => sum + value, 0)));
  for (const page of document.pages) sums.add(Math.abs(records.filter((record) => record.page === page.page).reduce((sum, record) => sum + (record.amount.value ?? 0), 0)));

  const report: ResidualReport = { amountTokens: 0, explained: 0, accountedFor: 0, unexplained: 0, unexplainedDates: 0, unexplainedColumns: 0, unexplainedSegments: [] };
  const edges: number[] = [];
  const moneyShaped = (text: string) => (document.exponent === 0 ? /\d{3}|[¥￥₩円원]/.test(text) : new RegExp(`[.,]\\d{${document.exponent}}(?!\\d)`).test(text.replace(/\s+/g, "")));
  for (const page of document.pages) {
    const rowIds = records.filter((record) => record.page === page.page || record.rows.some((id) => page.rows.some((row) => row.id === id))).flatMap((record) => record.rows);
    if (rowIds.length === 0) continue;
    const [from, to] = [Math.min(...rowIds), Math.max(...rowIds)];
    for (const row of page.rows) {
      if (row.id < from || row.id > to) continue;
      for (const segment of row.segments) {
        const text = segment.text.normalize("NFKC");
        const reading = /\d/.test(text) && moneyShaped(text) ? amountReadings(text, context).find((item) => item.cost === 0) : undefined;
        const dateLike = !reading && text.length <= 16 && dateReadings(text, null).some((item) => item.cost === 0 && (item.iso !== null || item.partial !== null));
        if (dateLike && !used.has(segment.id)) { report.unexplainedDates += 1; continue; }
        if (!reading) continue;
        report.amountTokens += 1;
        if (used.has(segment.id)) { report.explained += 1; continue; }
        const value = Math.abs(reading.minor);
        if (known.has(value) || sums.has(value) || foreignMark(text, document.currency.value) || /[@×]|\bx\b/i.test(row.text)) { report.accountedFor += 1; continue; }
        report.unexplained += 1;
        report.unexplainedSegments.push(segment.id);
        edges.push(Math.round(((segment.cx + segment.width / 2) / page.width) * 1000));
      }
    }
  }
  // A column of unexplained money: right edges that agree in at least half of the rows.
  edges.sort((a, b) => a - b);
  let run = 1;
  for (let index = 1; index <= edges.length; index += 1) {
    if (index < edges.length && edges[index] - edges[index - 1] <= 12) { run += 1; continue; }
    if (run >= Math.max(3, Math.ceil(records.length * 0.5))) report.unexplainedColumns += 1;
    run = 1;
  }
  return report;
}
