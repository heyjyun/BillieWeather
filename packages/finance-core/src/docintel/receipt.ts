// Receipts, invoices and transaction lists (banking-app screenshots).
//
// Receipts and invoices: every amount is tied to the label on its visual row (rows are rebuilt from
// positions, so a label and its right-aligned amount belong together even when the engine returned
// them as separate lines). The roles feed the receipt solver, which chooses among the candidate
// readings of each amount the combination the receipt's own arithmetic proves. Merchant, date,
// payment details and line items reuse the existing receipt parser on the rebuilt rows.
//
// Transaction lists: records are anchored on a right-aligned amount column; the text beside and
// under each amount is its description and date. Nothing on such a screen proves an amount, so
// every record is for review.
import { parseReceiptText, type ReceiptExtraction } from "../receipt/parse";
import { solveReceipt, type Candidate, type ReceiptAmountField } from "./constraints";
import {
  emptyField, lowestConfidence, provenanceOf,
  type ConstraintCheck, type DocIssue, type Evidence, type Field, type FieldStatus, type FinPage, type ReceiptUnderstanding, type Segment,
  type StatementUnderstanding, type TransactionRecord, type VisualRow,
} from "./ir";
import { cluster1d, leftOf, median, rightOf } from "./layout";
import { amountReadings, dateReadings, segmentAmountReadings, type AmountContext, type AmountReading } from "./lexical";
import { DUE_EXTRA, INVOICE_EXTRA, NOT_TOTAL_EXTRA, RECEIPT_EXTRA, TAX_INCLUDED_EXTRA, isTotalIncludingTax, widen } from "./terms";
import { findSaleStructure, type SaleLine } from "./receiptStructure";

export type AmountRole = ReceiptAmountField | "tender" | "change" | "total_weak";

const NOT_TOTAL = widen(/sub\s*-?\s*total|total\s*(tax|vat|savings?|saved|discount|items?|qty|quantity|count|number|tips?|ht|hors)\b|tax\s*total|items?\s*total|before\s*tip|pre-?\s*tip|total\s*net|net\s*total/i, NOT_TOTAL_EXTRA);
const ROLE_BASE: Array<[AmountRole, RegExp]> = [
  ["change", /\b(change|change\s*due|rückgeld|wechselgeld|rendu|monnaie|cambio|vuelto)\b|找零|お釣り|おつり|거스름/i],
  ["subtotal", /sub\s*-?\s*total|zwischensumme|sous-?\s*total|\bnetto(betrag)?\b|\bnet\s*(amount|total)\b|total\s*net|net\s*total|total\s*ht\b|hors\s*taxes?|base\s*imponible|小计|小計|税抜|未税|不含税|소계/i],
  ["tip", /\b(tip|tips|gratuity|propina|pourboire|trinkgeld)\b|小费|小費|チップ|팁|봉사료/i],
  ["tax", /\b(sales\s*tax|tax|vat|gst|hst|pst|qst|iva|mwst|mehrwertsteuer|umsatzsteuer|tva|ust)\b|消費税|税额|稅額|税金|增值税|營業稅|부가세|세금/i],
  ["discount", /\b(discount|savings|you\s*saved|coupon|promo|promotion|markdown|descuento|rabatt|remise|nachlass|gutschein)\b|折扣|优惠|優惠|割引|値引|할인/i],
  ["total", /\b(grand\s*total|total\s*due|amount\s*due|balance\s*due|total\s*to\s*pay|total\s*paid|amount\s*paid|total\s*charged|total\s*amount|invoice\s*total|importe\s*total|total\s*a\s*pagar|montant\s*total|total\s*ttc|net\s*[àa]\s*payer|gesamtbetrag|rechnungsbetrag|zu\s*zahlen|endbetrag|bruttobetrag)\b|合计|合計|总计|總計|お買上|お買い?上げ|総額|应付|應付|实付|實付|价税合计|お会計|合計金額|ご請求金額|税込合計|총액|합계|결제\s*금액/i],
  ["tender", /\b(visa|mastercard|master\s*card|amex|american\s*express|discover|debit|credit|card|contactless|tarjeta|carte|karte|ec-karte|girocard|cash|efectivo|bar|esp[eè]ces|tendered|gegeben|paid)\b|刷卡|信用卡|银行卡|銀行卡|现金|現金|カード|お預り|카드|현금/i],
  ["total_weak", /\b(total|amount|summe|gesamt|montant|importe|betrag)\b/i],
];
const ROLE_PATTERNS: Array<[AmountRole, RegExp]> = ROLE_BASE.map(([role, pattern]) => [role, widen(pattern, RECEIPT_EXTRA[role])]);
const TAX_INCLUDED = widen(/\b(incl|included|including|inkl|enthalten|incluido|incluida|inclus|dont)\b|内税|内消費税|うち消費税|税込|含税|부가세\s*포함/i, TAX_INCLUDED_EXTRA);
const INVOICE = widen(/\b(invoice|rechnung|facture|factura|fattura|bill\s*to|rechnungsnummer|invoice\s*(no|number|#))\b|发票|發票|請求書|인보이스|세금계산서/i, INVOICE_EXTRA);
const DUE = widen(/\b(due\s*date|payment\s*due|due\s*by|zahlbar\s*bis|fällig(?:keit)?(?:\s*am)?|[ée]ch[ée]ance|vencimiento|fecha\s*de\s*vencimiento)\b|支払期限|お支払期限|到期日|付款期限|납부기한/i, DUE_EXTRA);
const NUMBER = /\b(?:invoice|rechnungs?|facture|factura|receipt|order|beleg)\s*(?:no\.?|number|nr\.?|nummer|num[ée]ro|n[°ºo]\.?|#)?\s*[:#.]?\s*([A-Z0-9][A-Z0-9/-]{3,})\b|(?:发票号码?|發票號碼?|請求書番号|伝票番号)\s*[:：]?\s*([A-Z0-9-]{4,})/i;

const TODAY = /^(today|heute|aujourd'?hui|hoy|oggi|vandaag|hoje|今天|今日|오늘)$/i;
const YESTERDAY = /^(yesterday|gestern|hier|ayer|ieri|gisteren|ontem|昨天|昨日|어제)$/i;

export function roleOf(text: string): AmountRole | null {
  const clean = text.normalize("NFKC");
  // "Total with tip", "Total incl. gratuity": the total, not the tip.
  if (/\b(total|amount|summe|gesamt\w*|end\w*betrag|betrag|montant|importe)\b.*(\b(with|incl\w*|inkl\w*|avec|con|after|mit)\b\.?|\+)\s*(tip|gratuity|trinkgeld|pourboire|propina|service)/i.test(clean)) return "total";
  if (/(含|込).{0,4}(小费|小費|チップ|サービス料).{0,4}(合计|合計|总计|總計)|(合计|合計|总计|總計).{0,3}(含|込).{0,3}(小费|小費|チップ|サービス料)/.test(clean)) return "total";
  // "Totalt inkl. moms": the total, although a tax word stands in the label.
  if (isTotalIncludingTax(clean)) return "total";
  for (const [role, pattern] of ROLE_PATTERNS) {
    if (!pattern.test(clean)) continue;
    if ((role === "total" || role === "total_weak") && NOT_TOTAL.test(clean)) continue;
    // "Total tax", "VAT total": the stronger word names the role.
    if (role === "tender" && /\b(tax|vat|total)\b/i.test(clean) && !/\b(visa|mastercard|amex|cash|card)\b/i.test(clean)) continue;
    return role;
  }
  return null;
}

export function looksLikeInvoice(text: string): boolean {
  return INVOICE.test(text.normalize("NFKC"));
}

/** Amount-like segments of a row, left to right; a row that is only a label may own the amounts on the next row. */
function amountSegments(row: VisualRow, context: AmountContext): Segment[] {
  return row.segments.filter((segment) => /\d/.test(segment.text) && dateReadings(segment.text, null).every((reading) => reading.iso === null || reading.cost > 0)
    && amountReadings(segment.text, context).some((reading) => reading.cost <= 2) && !/%\s*$/.test(segment.text.trim()));
}

function moneyShaped(text: string, exponent: number): boolean {
  return exponent === 0 ? /[¥￥₩円원元]|\d{1,3}(?:,\d{3})+|\d{3,}/.test(text) : /[.,]\s?[\dOoIlSB]{2}\)?\s*(?:[-A-Z€£¥$]*)?$/.test(text.trim()) || /[$€£¥]/.test(text);
}

interface RoleRow { role: AmountRole; row: VisualRow; segment: Segment; readings: AmountReading[] }

const toCandidates = (readings: readonly AmountReading[]): Candidate[] => readings.map((reading) => ({ minor: Math.abs(reading.minor), cost: reading.cost, edits: reading.edits }));

function field(value: Candidate | null, status: FieldStatus, all: readonly Candidate[], segments: readonly Segment[], evidence: Evidence[]): Field<number> {
  if (!value) return emptyField<number>();
  return {
    value: value.minor, status, edits: value.edits, confidence: lowestConfidence(segments), provenance: provenanceOf(segments),
    alternatives: all.filter((candidate) => candidate.minor !== value.minor).map((candidate) => ({ value: candidate.minor, cost: candidate.cost, edits: candidate.edits, consistent: false })),
    evidence: [...evidence, ...value.edits.map((code): Evidence => ({ kind: "ocr_edit", code }))],
  };
}

export interface ReceiptContext extends AmountContext {
  today: string;
  defaultCurrency: string | null;
  dateOrder: "mdy" | "dmy" | null;
}

/**
 * The day/month order another date on the same document proves. An invoice dated 04.09.2026 and due 27.09.2026 is
 * written day first: the two dates share a format, and the second has only one reading. Only dates with a four-digit
 * year count (a two-digit group could be the year).
 */
function siblingDateOrder(rows: readonly VisualRow[]): "dmy" | "mdy" | null {
  let [dayFirst, monthFirst] = [false, false];
  for (const row of rows) for (const segment of row.segments) {
    for (const match of segment.text.normalize("NFKC").matchAll(/(?<!\d)(\d{1,2})([./-])(\d{1,2})\2(\d{4})(?!\d)/g)) {
      const [a, b] = [Number(match[1]), Number(match[3])];
      if (a > 12 && a <= 31 && b >= 1 && b <= 12) dayFirst = true;
      if (b > 12 && b <= 31 && a >= 1 && a <= 12) monthFirst = true;
    }
  }
  return dayFirst === monthFirst ? null : dayFirst ? "dmy" : "mdy";
}

export function understandReceipt(pages: readonly FinPage[], given: ReceiptContext): { receipt: ReceiptUnderstanding; constraints: ConstraintCheck[]; issues: DocIssue[]; extraction: ReceiptExtraction } {
  const rows = pages.flatMap((page) => page.rows);
  const issues: DocIssue[] = [];
  const provenOrder = given.dateOrder === null ? siblingDateOrder(rows) : null;
  const context: ReceiptContext = provenOrder ? { ...given, dateOrder: provenOrder } : given;

  // Roles: the label on the row names the amount at its right end.
  const roleRows: RoleRow[] = [];
  rows.forEach((row, index) => {
    const role = roleOf(row.text);
    if (!role) return;
    let amounts = amountSegments(row, context);
    const next = rows[index + 1];
    if (amounts.length === 0 && next && next.page === row.page && roleOf(next.text) === null && amountSegments(next, context).length === next.segments.length) amounts = amountSegments(next, context);
    const segment = amounts[amounts.length - 1];
    if (!segment || !moneyShaped(segment.text, context.exponent)) return;
    roleRows.push({ role, row, segment, readings: segmentAmountReadings(segment, context) });
  });
  // A line printed with a minus between the subtotal and the total takes money off, whatever the shop calls it
  // ("Treuebonus", "Member reward"): a discount by position and sign when no line is named as one.
  if (!roleRows.some((item) => item.role === "discount")) {
    const from = roleRows.find((item) => item.role === "subtotal");
    const to = [...roleRows].reverse().find((item) => item.role === "total" || item.role === "total_weak");
    if (from && to && to.row.id > from.row.id) {
      for (const row of rows) {
        if (row.id <= from.row.id || row.id >= to.row.id || roleOf(row.text) !== null) continue;
        const segment = amountSegments(row, context).pop();
        const found = segment ? amountReadings(segment.text, context) : [];
        if (segment && row.segments.length > 1 && found[0]?.cost === 0 && found[0].explicitSign === "negative") roleRows.push({ role: "discount", row, segment, readings: found });
      }
    }
  }
  const of = (role: AmountRole) => roleRows.filter((item) => item.role === role);
  const strongTotals = of("total");
  const totals = strongTotals.length > 0 ? strongTotals : of("total_weak");
  // The last printed total leads; earlier ones (a total before the tip) stay as readings the arithmetic may prefer.
  const totalCandidates: Candidate[] = [];
  [...totals].reverse().forEach((item, position) => {
    for (const candidate of toCandidates(item.readings)) {
      if (candidate.minor > 0 && !totalCandidates.some((known) => known.minor === candidate.minor)) totalCandidates.push({ ...candidate, cost: candidate.cost + (position > 0 ? 0.5 : 0) });
    }
  });
  totalCandidates.sort((a, b) => a.cost - b.cost);
  const single = (role: AmountRole): { candidates: Candidate[]; segments: Segment[] } => {
    const list = of(role);
    if (list.length === 0) return { candidates: [], segments: [] };
    if (list.length === 1) return { candidates: toCandidates(list[0].readings), segments: [list[0].segment] };
    // Several lines of one role (two tax rates, two coupons) add up; their literal readings only.
    const parts = list.map((item) => toCandidates(item.readings)[0]).filter(Boolean);
    return { candidates: [{ minor: parts.reduce((sum, part) => sum + part.minor, 0), cost: parts.reduce((sum, part) => sum + part.cost, 0), edits: parts.flatMap((part) => part.edits) }], segments: list.map((item) => item.segment) };
  };
  const [subtotal, tax, tip, discount] = [single("subtotal"), single("tax"), single("tip"), single("discount")];
  const taxIncluded = of("tax").some((item) => TAX_INCLUDED.test(item.row.text)) || rows.some((row) => TAX_INCLUDED.test(row.text) && roleOf(row.text) === "tax");

  // The existing parser reads merchant, date, payment and line items from the rebuilt rows. Amounts whose
  // recognized text is not a number get their cheapest reading written in, so its line-item logic sees them.
  const display = (minor: number) => (context.exponent === 0 ? `¥${minor}` : `${Math.floor(minor / 10 ** context.exponent)}.${String(minor % 10 ** context.exponent).padStart(context.exponent, "0")}`);
  const lines = rows.map((row) => ({
    confidence: lowestConfidence(row.segments),
    text: row.segments.map((segment) => {
      const readings = /\d/.test(segment.text) && moneyShaped(segment.text, context.exponent) ? amountReadings(segment.text, context) : [];
      return readings.length > 0 && readings[0].cost > 0 && readings[0].cost <= 2 ? `${readings[0].minor < 0 ? "-" : ""}${display(Math.abs(readings[0].minor))}` : segment.text;
    }).join("  "),
  }));
  const extraction = parseReceiptText(lines, { defaultCurrency: context.defaultCurrency, today: context.today, dateOrder: context.dateOrder });
  const itemRows = extraction.lineItems.map((item) => {
    const own = rows[item.line] ? amountSegments(rows[item.line], context) : [];
    const below = own.length === 0 && rows[item.line + 1] ? amountSegments(rows[item.line + 1], context) : [];
    const segment = [...own, ...below].pop() ?? null;
    return { item, segment, row: rows[item.line], candidates: segment ? toCandidates(amountReadings(segment.text, context)) : [] };
  }).filter((entry) => entry.segment !== null && !roleRows.some((role) => role.segment === entry.segment));

  const solution = solveReceipt({
    total: totalCandidates, subtotal: subtotal.candidates, tax: tax.candidates, tip: tip.candidates, discount: discount.candidates,
    tender: of("tender").flatMap((item) => toCandidates(item.readings).slice(0, 1)), items: itemRows.map((entry) => entry.candidates), taxIncluded,
  });
  // H6: what the arithmetic of the lines says, whatever they are called. It supplies the total where the labels prove
  // none, and corrects a labelled "total" that is in fact the amount still due, a payment or the change.
  const found = findSaleStructure(rows, context);
  const structure = found?.complete ? found : null;
  const structural = structure ? Math.abs(structure.total.minor) : null;
  let structureUsed = false;
  if (structure && structural !== null && structural > 0) {
    const labelled = solution.values.total?.minor ?? null;
    const labelledProven = solution.status.total === "proven" || solution.status.total === "repaired";
    const others = [structure.amountDue, structure.change, ...structure.tenders, ...structure.prepaid].filter((line): line is SaleLine => line !== null).map((line) => Math.abs(line.minor));
    const mistaken = labelled !== null && labelled !== structural && others.includes(labelled);
    if (labelled === null || mistaken || (!labelledProven && labelled !== structural)) {
      solution.values.total = { minor: structural, cost: 0, edits: [] };
      structureUsed = true;
    }
    if (solution.values.total?.minor === structural) {
      solution.status.total = "proven";
      solution.failed = solution.failed.filter((code) => structureUsed ? false : code !== "tender=total");
      const add = (code: string) => { if (!solution.held.includes(code)) solution.held.push(code); };
      if (structure.total === structure.itemsSum || structure.identities.includes("sum=total")) add("items=total");
      else { add("items=subtotal"); add("subtotal+surcharges=total"); }
      if (structure.tenders.length > 0 && structure.amountDue === null) add("tender=total");
      if (structure.amountDue) add("total-prepaid=due");
    }
  }
  // What was paid contradicts the total: a larger total printed further down (tip, service) was not recognised, or the
  // payment covers something else. Cash with printed change is explained; anything else is not the total until a person says so.
  const tendered = of("tender").flatMap((item) => toCandidates(item.readings).slice(0, 1)).filter((candidate) => candidate.cost === 0);
  const changes = of("change").flatMap((item) => toCandidates(item.readings).slice(0, 1));
  if (solution.values.total && tendered.length > 0 && !(structure && solution.values.total.minor === structural && (structure.tenders.length > 0 || structure.amountDue !== null))) {
    const total = solution.values.total.minor;
    const explained = tendered.some((tender) => tender.minor === total || changes.some((change) => tender.minor - change.minor === total))
      || tendered.reduce((sum, tender) => sum + tender.minor, 0) === total;
    if (!explained) {
      solution.status.total = "conflict";
      solution.failed.push("tender=total");
    }
  }
  const constraints: ConstraintCheck[] = [
    ...solution.held.map((code): ConstraintCheck => ({ code, holds: true, tested: 1, held: 1, differenceMinor: 0 })),
    ...solution.failed.map((code): ConstraintCheck => ({ code, holds: false, tested: 1, held: 0, differenceMinor: code.startsWith("subtotal") ? solution.differenceMinor : null })),
  ];
  const proof = (name: ReceiptAmountField): Evidence[] => [
    { kind: "label", code: name },
    ...(solution.status[name] === "proven" || solution.status[name] === "repaired" ? solution.held.filter((code) => code.includes(name) || name === "tax").map((code): Evidence => ({ kind: "constraint", code })) : []),
  ];
  const labelledSegments = totals.filter((item) => toCandidates(item.readings).some((candidate) => candidate.minor === solution.values.total?.minor)).map((item) => item.segment).slice(-1);
  const totalSegments = structure && solution.values.total?.minor === structural && (structureUsed || labelledSegments.length === 0) ? [structure.total.segment] : labelledSegments;
  const lineField = (list: readonly SaleLine[], code: string): Field<number> => (list.length === 0 ? emptyField<number>() : {
    ...emptyField<number>(), value: Math.abs(list.reduce((sum, line) => sum + line.minor, 0)), status: "proven", provenance: provenanceOf(list.map((line) => line.segment)), confidence: lowestConfidence(list.map((line) => line.segment)),
    evidence: [{ kind: "constraint", code }],
  });
  const structureHolds = structure !== null && solution.values.total?.minor === structural;
  const receipt: ReceiptUnderstanding = {
    merchant: textField(extraction.merchant.value, extraction.merchant.line, rows, "header_line"),
    date: provenOrder && extraction.date.value !== null
      ? { ...textField(extraction.date.value, extraction.date.line, rows, "date"), evidence: [{ kind: "position", code: "date" }, { kind: "format", code: `day_month_order_from_sibling_date:${provenOrder}` }] }
      : textField(extraction.date.value, extraction.date.line, rows, "date"),
    dueDate: emptyField<string>(), number: emptyField<string>(),
    total: field(solution.values.total, solution.status.total, totalCandidates, totalSegments, proof("total")),
    subtotal: field(solution.values.subtotal, solution.status.subtotal, subtotal.candidates, subtotal.segments, proof("subtotal")),
    tax: field(solution.values.tax, solution.status.tax, tax.candidates, tax.segments, proof("tax")),
    tip: field(solution.values.tip, solution.status.tip, tip.candidates, tip.segments, proof("tip")),
    discount: field(solution.values.discount, solution.status.discount, discount.candidates, discount.segments, proof("discount")),
    taxIncluded: taxIncluded || (structureHolds && structure!.includedTaxes.length > 0),
    lineItems: structureUsed
      ? structure!.items.map((line) => ({ description: line.label, row: line.row.id, amount: { ...lineField([line], "items=sum"), value: line.minor } }))
      : itemRows.map((entry, index) => ({
        description: entry.item.description, row: entry.row.id,
        amount: field(solution.items[index]?.value ?? null, solution.items[index]?.status ?? "missing", entry.candidates, entry.segment ? [entry.segment] : [], [{ kind: "position", code: "item_line" }]),
      })),
    ...(structureHolds && structure!.prepaid.length > 0 ? { prepaid: lineField(structure!.prepaid, "total-prepaid=due") } : {}),
    ...(structureHolds && structure!.amountDue ? { amountDue: lineField([structure!.amountDue], "total-prepaid=due") } : {}),
    ...(structureHolds && structure!.tenders.length > 0 ? { tendered: lineField(structure!.tenders, structure!.change ? "tenders-change=payable" : "tenders=payable") } : {}),
    ...(structureHolds && structure!.change ? { change: lineField([structure!.change], "tenders-change=payable") } : {}),
  };
  if (structureUsed) {
    // Fields the labels assigned under a different total no longer belong to this reading.
    if (structure!.total !== structure!.itemsSum) receipt.subtotal = { ...lineField([structure!.itemsSum], "items=subtotal") };
    const taxes = [...structure!.includedTaxes, ...structure!.surcharges.filter((line) => line.rate !== null || roleOf(line.row.text) === "tax")];
    if (receipt.tax.value === null && taxes.length > 0) receipt.tax = lineField(taxes, structure!.includedTaxes.length > 0 ? "included_tax=rate" : "subtotal+surcharges=total");
    receipt.total.evidence = [{ kind: "constraint", code: "items=total" }, ...receipt.total.evidence.filter((item) => item.kind !== "label")];
  }
  // A credit note prints its total with a minus: the document gives money back, and every amount on it has that sign.
  const printedTotal = totalSegments[0] ? amountReadings(totalSegments[0].text, context).find((reading) => Math.abs(reading.minor) === solution.values.total?.minor) : undefined;
  if (printedTotal && printedTotal.minor < 0 && printedTotal.explicitSign === "negative") {
    const negate = (target: Field<number>) => {
      if (target.value !== null) target.value = -target.value;
      target.alternatives = target.alternatives.map((alternative) => ({ ...alternative, value: -alternative.value }));
      target.evidence = [...target.evidence, { kind: "label", code: "credit_note_negative_total" }];
    };
    for (const target of [receipt.total, receipt.subtotal, receipt.tax, ...receipt.lineItems.map((item) => item.amount)]) negate(target);
  }
  if (extraction.issues.includes("date_ambiguous") && receipt.date.value !== null) receipt.date.status = "ambiguous";

  // Invoice details: number and due date, read next to their labels.
  rows.forEach((row, index) => {
    const text = row.text.normalize("NFKC");
    if (receipt.number.value === null) {
      const match = NUMBER.exec(text);
      const id = match && (match[1] ?? match[2]);
      if (id && /\d/.test(id)) receipt.number = { ...emptyField<string>(), value: id.toUpperCase(), status: "read", provenance: provenanceOf(row.segments), confidence: lowestConfidence(row.segments), evidence: [{ kind: "label", code: "document_number" }] };
    }
    if (receipt.dueDate.value === null && DUE.test(text)) {
      const source = [row, rows[index + 1]].filter((item): item is VisualRow => item !== undefined).flatMap((item) => item.segments);
      for (const segment of source) {
        const tail = segment.text.replace(/^.*?[:：]\s*/, "");
        const found = [segment.text, tail].flatMap((value) => dateReadings(value, context.dateOrder)).find((reading) => reading.iso !== null && reading.cost <= 1);
        if (found?.iso) {
          receipt.dueDate = { ...emptyField<string>(), value: found.iso, status: found.orderAmbiguous ? "ambiguous" : "read", edits: found.edits, provenance: provenanceOf([segment]), confidence: segment.confidence, evidence: [{ kind: "label", code: "due_date" }] };
          break;
        }
      }
    }
  });
  // On an invoice the issue date is not the due date.
  if (receipt.dueDate.value !== null && receipt.date.value === receipt.dueDate.value) {
    const other = rows.flatMap((row) => (DUE.test(row.text) ? [] : row.segments)).flatMap((segment) => {
      const tail = segment.text.replace(/^.*?[:：]\s*/, "");
      const reading = [segment.text, tail].flatMap((value) => dateReadings(value, context.dateOrder)).find((item) => item.iso !== null && item.cost === 0);
      return reading?.iso && reading.iso !== receipt.dueDate.value ? [{ segment, reading }] : [];
    })[0];
    if (other) receipt.date = { ...emptyField<string>(), value: other.reading.iso, status: other.reading.orderAmbiguous ? "ambiguous" : "read", provenance: provenanceOf([other.segment]), confidence: other.segment.confidence, evidence: [{ kind: "label", code: "date" }] };
    // No other date on the page: the document's own date was not read. The due date does not stand in for it.
    else receipt.date = emptyField<string>();
  }

  if (solution.failed.some((code) => code.startsWith("subtotal"))) issues.push({ code: "totals_mismatch", severity: "review", field: "total", ...(solution.differenceMinor !== null ? { vars: { differenceMinor: solution.differenceMinor } } : {}) });
  if (solution.failed.some((code) => code.startsWith("items"))) issues.push({ code: "sum_mismatch", severity: "info", field: "lineItems" });
  if (solution.ambiguous) issues.push({ code: "ocr_ambiguous", severity: "review", field: "total" });
  for (const name of ["total", "subtotal", "tax", "tip", "discount"] as const) {
    if (solution.status[name] === "repaired") issues.push({ code: "ocr_repaired", severity: "review", field: name });
  }
  if (receipt.total.value === null) issues.push({ code: "row_incomplete", severity: "review", field: "total" });
  else if (receipt.total.status === "read") issues.push({ code: "unverified", severity: "review", field: "total" });
  if (receipt.date.value === null) issues.push({ code: "row_incomplete", severity: "review", field: "date" });
  else if (receipt.date.status === "ambiguous") issues.push({ code: "date_order_ambiguous", severity: "review", field: "date" });
  if (rows.some((row) => row.segments.some((segment) => segment.uncertainPage))) issues.push({ code: "page_uncertain", severity: "review" });
  return { receipt, constraints, issues, extraction };
}

function textField(value: string | null, line: number | null, rows: readonly VisualRow[], code: string): Field<string> {
  if (value === null) return emptyField<string>();
  let segments = line !== null && rows[line] ? rows[line].segments : [];
  // A document title printed on the same line far to the right ("... S.L.      FACTURA") is not part of the name.
  if (code === "header_line" && segments.length > 1 && value === segments.map((segment) => segment.text).join(" ")) {
    const first = segments[0];
    const apart = leftOf(segments[1]) - rightOf(first) > first.height * 3;
    const named = segments.filter((segment) => !looksLikeInvoice(segment.text) || segment.text.length > 24);
    if (apart) { segments = [first]; value = first.text; }
    else if (named.length > 0 && named.length < segments.length) { segments = named; value = named.map((segment) => segment.text).join(" "); }
  }
  return { value, status: "read", alternatives: [], edits: [], confidence: lowestConfidence(segments), provenance: provenanceOf(segments), evidence: [{ kind: "position", code }] };
}

// ---------------------------------------------------------------- transaction lists

/**
 * A list of transactions without a table (a banking app's activity screen): amounts share a right
 * edge, and each amount's description and date sit beside or under it.
 */
export function understandList(pages: readonly FinPage[], context: AmountContext & { today: string }): { statement: StatementUnderstanding; issues: DocIssue[] } | null {
  const records: TransactionRecord[] = [];
  for (const page of pages) {
    const segments = page.rows.flatMap((row) => row.segments);
    const scale = 1000 / page.width;
    const height = median(segments.map((segment) => segment.height));
    const money = segments.filter((segment) => /\d/.test(segment.text) && moneyShaped(segment.text, context.exponent) && amountReadings(segment.text, context).some((reading) => reading.cost === 0)
      && dateReadings(segment.text, null).every((reading) => reading.cost > 0 || reading.iso === null));
    const column = cluster1d(money, (segment) => rightOf(segment) * scale, height * scale * 0.8).sort((a, b) => b.length - a.length)[0] ?? [];
    // Signed amounts mark a list of movements; an unsigned figure at the top is a balance, not a movement.
    const anchors = column.filter((segment) => rightOf(segment) > page.width * 0.55).sort((a, b) => a.cy - b.cy);
    if (anchors.length < 3) continue;
    const others = segments.filter((segment) => !anchors.includes(segment) && rightOf(segment) < Math.min(...anchors.map(leftOf)) + height);
    const owned = new Map<Segment, Segment[]>(anchors.map((anchor) => [anchor, []]));
    for (const segment of others) {
      let best: Segment | null = null;
      for (const anchor of anchors) if (!best || Math.abs(anchor.cy - segment.cy) < Math.abs(best.cy - segment.cy)) best = anchor;
      if (best && Math.abs(best.cy - segment.cy) <= height * 1.6) owned.get(best)!.push(segment);
    }
    // Group headers: a row that is only a date, or a word for today or yesterday, dates the movements listed under it.
    const taken = new Set<Segment>([...anchors, ...[...owned.values()].flat()]);
    const shift = (days: number) => { const day = new Date(`${context.today}T00:00:00Z`); day.setUTCDate(day.getUTCDate() - days); return day.toISOString().slice(0, 10); };
    const groups = page.rows.flatMap((row) => {
      if (row.segments.length !== 1 || taken.has(row.segments[0])) return [];
      const [segment] = row.segments;
      const word = segment.text.normalize("NFKC").trim();
      if (TODAY.test(word)) return [{ segment, iso: shift(0) as string | null, reading: null as ReturnType<typeof dateReadings>[number] | null }];
      if (YESTERDAY.test(word)) return [{ segment, iso: shift(1) as string | null, reading: null as ReturnType<typeof dateReadings>[number] | null }];
      const reading = dateReadings(word, null).find((item) => item.cost === 0 && (item.iso !== null || item.partial !== null));
      return reading && !/\d[.,]\d{2}\b/.test(word) ? [{ segment, iso: reading.iso, reading }] : [];
    });
    for (const anchor of anchors) {
      const band = owned.get(anchor)!.sort((a, b) => a.cy - b.cy || leftOf(a) - leftOf(b));
      const reading = amountReadings(anchor.text, context)[0];
      const own = band.find((segment) => dateReadings(segment.text, null).some((item) => item.cost === 0));
      const group = own ? undefined : [...groups].reverse().find((item) => item.segment.cy < anchor.cy);
      const dateSegment = own ?? group?.segment;
      const dateReading = own ? dateReadings(own.text, null).find((item) => item.cost === 0)! : group?.reading ?? null;
      const recordIssues: DocIssue[] = [{ code: "unverified", severity: "review", field: "amount" }];
      let iso = dateReading?.iso ?? group?.iso ?? null;
      if (dateReading && !iso && dateReading.partial?.kind === "exact") {
        // A day and month on a screen: the most recent such day that is not in the future.
        const year = Number(context.today.slice(0, 4));
        const candidate = (y: number) => `${y}-${String(dateReading.partial!.kind === "exact" ? dateReading.partial!.month : 0).padStart(2, "0")}-${String(dateReading.partial!.kind === "exact" ? dateReading.partial!.day : 0).padStart(2, "0")}`;
        iso = candidate(year) <= context.today ? candidate(year) : candidate(year - 1);
        recordIssues.push({ code: "year_inferred", severity: "review", field: "date" });
      }
      if (!iso) recordIssues.push({ code: dateReading ? "date_order_ambiguous" : "row_incomplete", severity: "review", field: "date" });
      else if (group && !group.reading) recordIssues.push({ code: "year_inferred", severity: "info", field: "date", vars: { relativeTo: context.today } });
      const signed = reading.explicitSign !== null || reading.absolute;
      if (!signed) recordIssues.push({ code: "direction_unproven", severity: "review", field: "amount" });
      const text = band.filter((segment) => segment !== own);
      records.push({
        id: `t${records.length + 1}`, page: page.page, rows: [], continuesAcrossPage: false, issues: recordIssues, accept: false,
        date: iso && dateSegment ? { ...emptyField<string>(), value: iso, status: dateReading?.orderAmbiguous ? "ambiguous" : "read", provenance: provenanceOf([dateSegment]), confidence: dateSegment.confidence, evidence: [{ kind: "position", code: "beside_amount" }] } : emptyField<string>(),
        postingDate: emptyField<string>(),
        description: text.length > 0 ? { ...emptyField<string>(), value: text.map((segment) => segment.text).join(" "), status: "read", provenance: provenanceOf(text), confidence: lowestConfidence(text), evidence: [{ kind: "position", code: "beside_amount" }] } : emptyField<string>(),
        amount: { ...emptyField<number>(), value: reading.minor, status: "read", provenance: provenanceOf([anchor]), confidence: anchor.confidence, evidence: [{ kind: "position", code: "amount_column" }, { kind: "format", code: signed ? "signed" : "unsigned" }] },
        balance: emptyField<number>(),
      });
    }
  }
  if (records.length < 3) return null;
  const signed = records.every((record) => !record.issues.some((item) => item.code === "direction_unproven"));
  return {
    statement: { columns: [], header: "inferred", opening: emptyField<number>(), closing: emptyField<number>(), periodStart: null, periodEnd: null, transactions: records, sign: signed ? "signed" : "unproven", repeatedHeaders: 0 },
    issues: [{ code: "unverified", severity: "review" }],
  };
}
