// Financial Document Intelligence: the entry point.
//
//   OcrResult (any engine) -> layout -> document conventions (currency, decimal mark) -> statement /
//   receipt / invoice / transaction-list understanding -> constraint reasoning -> FinancialDocument
//
// Local, deterministic and pure: no model, no network, no state. The result explains itself: every
// field carries the segments it was read from, the evidence for its role, the other readings that
// were considered and whether the document's arithmetic proves it. `accept` is true only for what
// is proven; everything else is for a person.
import { attachAlternates, type FusionReport } from "./fusion/align";
import { currenciesForHint, parseAmount } from "../universal/amount";
import { currencyExponent, KNOWN_CURRENCIES } from "../universal/currency";
import type { DateOrder } from "../universal/dates";
import { readPreamble } from "../universal/mapping";
import type { OcrResult } from "../universal/ocr";
import {
  DOCINTEL_VERSION, emptyField, lowestConfidence, provenanceOf,
  type ConstraintCheck, type DocIssue, type Evidence, type Field, type FinancialDocument, type FinDocType, type FinPage, type Segment,
} from "./ir";
import { layoutDocument } from "./layout";
import { looksLikeInvoice, roleOf, understandList, understandReceipt } from "./receipt";
import { documentDecimal, understandStatement } from "./statement";

export interface AnalyzeOptions {
  /** "YYYY-MM-DD". */
  today: string;
  /** The book's currency: used only when the document names none, or to settle a symbol it is one reading of. */
  deviceCurrency?: string | null;
  /** Choices a person already made; they override detection. */
  currency?: string | null;
  decimal?: "." | "," | null;
  dateOrder?: DateOrder | null;
  /** What the person said the document is; detection still runs and disagreement is reported. */
  docTypeHint?: FinDocType | null;
  /** Page numbers that were sent to the engine; pages without a result are reported. */
  expectedPages?: readonly number[];
  /**
   * Accept values whose reading differs from the recognized text when two independent identities prove
   * them. Off by default: a repaired value is shown with its original text and waits for a person.
   */
  acceptRepairs?: boolean;
  /**
   * H5: the same pages as read by other engines. Their readings never replace the primary result: where they differ they
   * become candidates for the document's arithmetic to choose among, and a disagreement on an untested value (a date) is
   * reported. See fusion/align.ts.
   */
  otherEngines?: readonly OcrResult[];
}

const CARD = /credit\s*card|kreditkarte|carte\s*de\s*cr[ée]dit|tarjeta\s*de\s*cr[ée]dito|信用卡|クレジット|신용카드|minimum\s*payment|payment\s*due\s*date|credit\s*limit|mindestbetrag|paiement\s*minimum|pago\s*m[íi]nimo|最低还款|最低還款|card\s*ending|card\s*number|card\s*statement|relev[ée]\s*de\s*carte|kartenabrechnung|kartenkonto|estado\s*de\s*(?:cuenta\s*de\s*)?tarjeta|カード|카드|(?:total\s*)?amount\s*due|montant\s*d[ûu]|f[äa]lliger\s*betrag|应还款|應繳|お支払い額|statement\s*balance/i;
/** Three-letter words that are currency codes but far likelier to be ordinary words on a document. */
const NOT_A_CODE = new Set(["ALL", "TOP", "CUP", "PEN", "TRY", "MAD", "GEL", "SOS", "BAM", "LAK", "MOP", "RON", "COP", "ARS", "BOB", "STD", "CDF", "PAB"]);
const SYMBOLS = ["US$", "CA$", "HK$", "NT$", "A$", "C$", "S$", "R$", "CN¥", "JP¥", "RMB", "CHF", "$", "€", "£", "¥", "円", "元", "₩", "원", "₹"];

/** 2 when at least three amounts on the document are printed with two decimals; null otherwise. */
function printedDecimals(segments: readonly Segment[]): number | null {
  const withTwo = segments.filter((segment) => {
    const text = segment.text.normalize("NFKC").trim();
    return !/[/:]/.test(text) && /\d[.,]\d{2}\)?\s*(?:[A-Z]{2,3}|[€£¥円元-])?$/.test(text);
  }).length;
  return withTwo >= 3 ? 2 : null;
}

function detectCurrency(segments: readonly Segment[], options: AnalyzeOptions): { field: Field<string>; issues: DocIssue[] } {
  if (options.currency) return { field: { ...emptyField<string>(), value: options.currency, status: "read", evidence: [{ kind: "context", code: "chosen_by_person" }] }, issues: [] };
  const codes = new Map<string, Segment[]>();
  // A code the document names as its currency ("Account currency: GBP") outranks codes that only stand beside an amount
  // (a purchase abroad: "EUR 128.06 @ 0.8491").
  const named = new Map<string, Segment[]>();
  const LABEL = /currency|währung|devise|moneda|divisa|valuta|moeda|munt|币种|幣別|货币|貨幣|通貨|통화/i;
  const hints = new Map<string, Segment[]>();
  const note = (map: Map<string, Segment[]>, key: string, segment: Segment) => map.set(key, [...(map.get(key) ?? []), segment]);
  for (const segment of segments) {
    const text = segment.text.normalize("NFKC");
    for (const match of text.matchAll(/(?:^|[^A-Za-z])([A-Z]{3})(?=$|[^A-Za-z])/g)) {
      const code = match[1];
      const beside = new RegExp(`(?:\\d\\s?${code}|${code}\\s?[-+(]?\\d)`).test(text) || /currency|währung|devise|moneda|币种|幣別|货币|貨幣|通貨/i.test(text);
      const labelled = LABEL.test(text);
      if (KNOWN_CURRENCIES.has(code) && !NOT_A_CODE.has(code) && (beside || labelled)) note(codes, code, segment);
      if (KNOWN_CURRENCIES.has(code) && !NOT_A_CODE.has(code) && labelled) note(named, code, segment);
    }
    // Symbols count where they touch a number, as parseAmount reads them.
    const parsed = [parseAmount(text, ".", 4), parseAmount(text, ",", 4)].find((item) => item.ok);
    const hint = parsed?.ok ? parsed.value.currencyHint : SYMBOLS.find((symbol) => text === symbol) ?? null;
    if (hint && !/^[A-Z]{3}$/.test(hint)) note(hints, hint, segment);
    else if (!parsed?.ok) {
      const inside = /(US\$|HK\$|NT\$|CA\$|[$€£¥₩₹])\s?\d|\d\s?(€|円|元|원)/.exec(text);
      if (inside) note(hints, inside[1] ?? inside[2], segment);
    }
  }
  const issues: DocIssue[] = [];
  const device = options.deviceCurrency ?? null;
  const seen = (list: Iterable<Segment[]>) => [...list].flat().slice(0, 4);
  if (codes.size === 1 || named.size === 1) {
    const [code] = named.size === 1 ? named.keys() : codes.keys();
    if (codes.size > 1) return { field: { ...emptyField<string>(), value: code, status: "read", provenance: provenanceOf(seen(named.values())), confidence: lowestConfidence(seen(named.values())), evidence: [{ kind: "label", code: "currency_label" }] }, issues };
    return { field: { ...emptyField<string>(), value: code, status: "read", provenance: provenanceOf(seen(codes.values())), confidence: lowestConfidence(seen(codes.values())), evidence: [{ kind: "format", code: "iso_code" }] }, issues };
  }
  if (codes.size > 1) {
    issues.push({ code: "currency_ambiguous", severity: "review", field: "currency", vars: { options: [...codes.keys()].join(",") } });
    return { field: { ...emptyField<string>(), status: "ambiguous", alternatives: [...codes.keys()].map((value) => ({ value, cost: 0, edits: [], consistent: true })), provenance: provenanceOf(seen(codes.values())) }, issues };
  }
  if (hints.size > 0) {
    const sets = [...hints.keys()].map((hint) => currenciesForHint(hint));
    let common = sets[0].filter((code) => sets.every((set) => set.includes(code)));
    const provenance = provenanceOf(seen(hints.values()));
    const confidence = lowestConfidence(seen(hints.values()));
    if (common.length === 1) return { field: { ...emptyField<string>(), value: common[0], status: "read", provenance, confidence, evidence: [{ kind: "format", code: "currency_symbol" }] }, issues };
    // Precision: amounts printed with two decimals cannot be in a currency without a minor unit (a yen sign with decimals is yuan).
    if (common.length > 1 && printedDecimals(segments) === 2) {
      const precise = common.filter((code) => currencyExponent(code) === 2);
      if (precise.length === 1) return { field: { ...emptyField<string>(), value: precise[0], status: "read", provenance, confidence, evidence: [{ kind: "format", code: "currency_symbol" }, { kind: "constraint", code: "decimal_precision" }] }, issues };
      if (precise.length > 0) common = precise;
    }
    if (device && common.includes(device)) return { field: { ...emptyField<string>(), value: device, status: "read", provenance, confidence, evidence: [{ kind: "format", code: "currency_symbol" }, { kind: "context", code: "book_currency_fits_symbol" }], alternatives: common.filter((code) => code !== device).map((value) => ({ value, cost: 0, edits: [], consistent: true })) }, issues };
    // The symbol has several meanings and the book's currency is none of them: a person chooses.
    issues.push({ code: "currency_ambiguous", severity: "review", field: "currency", vars: { options: common.join(",") } });
    return { field: { ...emptyField<string>(), status: "ambiguous", provenance, confidence, alternatives: common.map((value) => ({ value, cost: 0, edits: [], consistent: true })), evidence: [{ kind: "format", code: "currency_symbol" }] }, issues };
  }
  if (device) return { field: { ...emptyField<string>(), value: device, status: "read", evidence: [{ kind: "context", code: "book_currency_default" }] }, issues };
  issues.push({ code: "currency_unknown", severity: "review", field: "currency" });
  return { field: emptyField<string>(), issues };
}

/** The most recognized lines one document may hold. A 200-page statement has about 10 000; nothing real has more. */
export const MAX_ANALYZED_LINES = 12_000;

/**
 * The recognition result with everything that violates its type removed: entries that are not objects, text that is not
 * a string, a missing words list. Engines are separate programs (a native bridge, a worker); what they hand over is
 * checked here, once, so that nothing downstream can throw on it.
 */
function wellFormed(given: OcrResult): { result: OcrResult; lines: number } {
  const element = <T extends { text: string }>(item: T | null | undefined): item is T => typeof item === "object" && item !== null && typeof item.text === "string";
  const source = (typeof given === "object" && given !== null ? given : {}) as Partial<OcrResult>;
  let lines = 0;
  const pages = (Array.isArray(source.pages) ? source.pages : []).filter((page) => typeof page === "object" && page !== null).map((page) => {
    // A run of thousands of spaces carries no more than a run of eight, and costs every later pattern match dearly.
    const squeeze = <T extends { text: string }>(item: T): T => (item.text.length > 64 && /\s{9}/.test(item.text) ? { ...item, text: item.text.replace(/\s{9,}/g, "        ") } : item);
    const kept = (Array.isArray(page.lines) ? page.lines : []).filter(element).map((line) => ({ ...squeeze(line), words: (Array.isArray(line.words) ? line.words : []).filter(element).map(squeeze) }));
    lines += kept.length;
    return { ...page, lines: kept };
  });
  return {
    result: { ...(source as OcrResult), engine: source.engine ?? { id: "unknown", version: "" }, languages: Array.isArray(source.languages) ? source.languages : [], pages, errors: Array.isArray(source.errors) ? source.errors : [], unsupported: Array.isArray(source.unsupported) ? source.unsupported : [] },
    lines,
  };
}

/** Understands one recognized financial document. Never throws on odd input: an unreadable document is `unknown` with nothing accepted. */
export function analyzeFinancialDocument(given: OcrResult, options: AnalyzeOptions): FinancialDocument {
  const { result, lines } = wellFormed(given);
  if (lines > MAX_ANALYZED_LINES) {
    // Far beyond any document a person imports: not analysed at all rather than analysed in part.
    const empty = analyzeFinancialDocument({ ...result, pages: [] }, options);
    return { ...empty, accept: false, issues: [...empty.issues, { code: "input_too_large", severity: "review", vars: { lines, limit: MAX_ANALYZED_LINES } }] };
  }
  // Conventions first: the currency decides the precision, the precision decides how "1,234" reads.
  const rough = layoutDocument(result, { decimal: null, exponent: 2 });
  const roughSegments = rough.flatMap((page) => page.rows.flatMap((row) => row.segments));
  const currency = detectCurrency(roughSegments, options);
  // An undecided currency still has a precision when every option agrees, or the printed decimals say so.
  const options_ = currency.field.value ? [currency.field.value] : currency.field.alternatives.map((item) => item.value);
  const exponents = [...new Set(options_.map((code) => currencyExponent(code)))];
  const exponent = exponents.length === 1 ? exponents[0] : printedDecimals(roughSegments) === 2 || exponents.length === 0 ? 2 : exponents[0];
  const numeric = roughSegments.map((segment) => segment.text).filter((text) => /\d[.,]\d|\d{4}/.test(text) && !/[/:]|\d{1,2}[.-]\d{1,2}[.-]\d{2,4}/.test(text));
  const decimal = options.decimal ?? documentDecimal(numeric, exponent);
  const context = { decimal, exponent };
  const pages: FinPage[] = layoutDocument(result, context);
  let fusion: FusionReport | null = null;
  for (const other of (options.otherEngines ?? []).slice(0, 3)) {
    const checked = wellFormed(other);
    if (checked.lines > MAX_ANALYZED_LINES) continue;
    fusion ??= { engines: [result.engine.id], compared: 0, agreed: 0, disagreed: 0, unmatched: 0 };
    fusion.engines.push(checked.result.engine.id);
    attachAlternates(pages, layoutDocument(checked.result, context), fusion);
  }
  const rows = pages.flatMap((page) => page.rows);
  const text = rows.map((row) => row.text).join("\n").normalize("NFKC");
  const issues: DocIssue[] = [...currency.issues];
  const constraints: ConstraintCheck[] = [];

  const card = CARD.test(text);
  const invoice = looksLikeInvoice(text);
  const statementContext = { ...context, today: options.today, dateOrder: options.dateOrder ?? null, card, acceptRepairs: options.acceptRepairs === true };
  const table = understandStatement(pages, statementContext);
  const receiptOrder = options.dateOrder === "dmy" || options.dateOrder === "mdy" ? options.dateOrder : null;
  const receiptContext = { ...context, today: options.today, defaultCurrency: currency.field.value ?? options.deviceCurrency ?? null, dateOrder: receiptOrder };
  const totalRows = rows.filter((row) => { const role = roleOf(row.text); return role === "total" || role === "total_weak"; }).length;

  // Which kind of document: each kind scores on what was actually found, not on the file name or a template.
  const candidates: FinancialDocument["docTypeCandidates"] = [];
  const score = (type: FinDocType, value: number, evidence: Evidence[]) => candidates.push({ type, score: value, evidence });
  const tall = pages.length === 1 && pages[0].height / pages[0].width >= 1.7;
  if (table) {
    const held = table.constraints.reduce((sum, item) => sum + item.held, 0);
    const count = table.statement.transactions.length;
    const base = Math.min(6, count) + (held > 0 ? 4 : 0) + (table.statement.header === "found" ? 2 : 0);
    const proof: Evidence[] = [{ kind: "column_content", code: `dated_rows:${count}` }, ...(held > 0 ? [{ kind: "constraint" as const, code: "running_balance" }] : [])];
    score(card ? "card_statement" : "bank_statement", base + (card ? 1 : 0), [...proof, ...(card ? [{ kind: "label" as const, code: "card_wording" }] : [])]);
    if (tall && table.statement.header === "inferred" && held === 0) score("transaction_screenshot", base + 0.5, [...proof, { kind: "position", code: "phone_screen_shape" }]);
  }
  const list = !table ? understandList(pages, { ...context, today: options.today }) : null;
  if (list) {
    const dated = list.statement.transactions.filter((record) => record.date.value !== null).length;
    score("transaction_screenshot", 2 + (dated * 2 >= list.statement.transactions.length ? 4 : 0) + (tall ? 1 : 0) - (totalRows > 0 ? 3 : 0), [{ kind: "position", code: "amount_column_with_text_beside" }]);
  }
  const paper = understandReceipt(pages, receiptContext);
  const paperProven = paper.constraints.some((item) => item.holds);
  if (totalRows > 0 || paperProven || paper.receipt.total.value !== null) {
    const base = 3 + (paperProven ? 5 : 0) + (paper.receipt.total.value !== null ? 1 : 0) - (table && table.statement.transactions.length >= 3 && !paperProven ? 4 : 0);
    const proof: Evidence[] = [{ kind: "label", code: "total" }, ...paper.constraints.filter((item) => item.holds).map((item): Evidence => ({ kind: "constraint", code: item.code }))];
    score(invoice ? "invoice" : "receipt", base + (invoice ? 1 : 0), [...proof, ...(invoice ? [{ kind: "label" as const, code: "invoice_wording" }] : [])]);
  }
  candidates.sort((a, b) => b.score - a.score);
  let docType: FinDocType = candidates[0]?.type ?? "unknown";
  if (options.docTypeHint && options.docTypeHint !== "unknown" && options.docTypeHint !== docType) {
    // The person's word decides when the document supports it at all; the disagreement is still shown.
    if (candidates.some((candidate) => candidate.type === options.docTypeHint)) docType = options.docTypeHint;
    issues.push({ code: "doc_type_uncertain", severity: "info" });
  } else if (candidates.length > 1 && candidates[0].score - candidates[1].score < 1 && candidates[0].type !== candidates[1].type) {
    issues.push({ code: "doc_type_uncertain", severity: "review" });
  }

  let statement: FinancialDocument["statement"] = null;
  let receipt: FinancialDocument["receipt"] = null;
  if ((docType === "bank_statement" || docType === "card_statement" || docType === "transaction_screenshot") && (table || list)) {
    const source = table ?? list!;
    statement = source.statement;
    issues.push(...source.issues);
    if (table) constraints.push(...table.constraints);
  } else if (docType === "receipt" || docType === "invoice") {
    receipt = paper.receipt;
    issues.push(...paper.issues);
    constraints.push(...paper.constraints);
  }

  const segments = rows.flatMap((row) => row.segments);
  if (segments.some((segment) => segment.uncertainPage)) issues.push({ code: "page_uncertain", severity: "review" });
  const read = new Set(pages.filter((page) => page.rows.length > 0).map((page) => page.page));
  const missing = (options.expectedPages ?? []).filter((page) => !read.has(page));
  if (missing.length > 0) issues.push({ code: "missing_pages", severity: "review", vars: { pages: missing.join(",") } });
  if (decimal === null && numeric.length > 0 && exponent > 0 && statement !== null && !constraints.some((item) => item.held > 0)) issues.push({ code: "decimal_ambiguous", severity: "review", field: "amount" });

  // Institution: a labelled bank line, else the first line of a statement.
  const preamble = readPreamble(pages[0]?.rows.slice(0, 14).map((row) => [row.text]) ?? []);
  const firstRow = pages[0]?.rows[0];
  const institution: Field<string> = preamble.institution
    ? { ...emptyField<string>(), value: preamble.institution, status: "read", evidence: [{ kind: "label", code: "bank" }] }
    : statement && firstRow && /\p{L}{3}/u.test(firstRow.text) && docType !== "transaction_screenshot"
      ? { ...emptyField<string>(), value: firstRow.segments[0].text, status: "read", provenance: provenanceOf([firstRow.segments[0]]), confidence: firstRow.segments[0].confidence, evidence: [{ kind: "position", code: "first_line" }] }
      : emptyField<string>();

  const review = issues.some((item) => item.severity === "review");
  const accept = !review && currency.field.value !== null && (
    statement !== null ? statement.transactions.length > 0 && statement.transactions.every((record) => record.accept)
      : receipt !== null ? (receipt.total.status === "proven" || (receipt.total.status === "repaired" && options.acceptRepairs === true)) && receipt.date.value !== null && receipt.date.status === "read"
        : false);
  if (statement && (currency.field.status === "ambiguous" || currency.field.value === null)) for (const record of statement.transactions) record.accept = false;
  return {
    version: DOCINTEL_VERSION, docType, docTypeCandidates: candidates, pages, today: options.today, dateOrderChosen: options.dateOrder != null, ...(fusion ? { fusion } : {}), engines: [...new Set(pages.map((page) => page.engine))],
    languages: [...new Set([...(result.languages ?? []), ...result.pages.flatMap((page) => (page.language ? [page.language] : []))])],
    currency: currency.field, exponent, decimal, institution, statement, receipt, constraints, issues, accept,
  };
}
