// Statement understanding: finds the transaction table on any layout and proves its rows.
//
// No template, and a header row is optional. The table is found from content: rows that carry a
// date in a shared left-aligned column and at least one amount; numeric columns are the clusters of
// right edges of those amounts. Which numeric column is the amount, the debit, the credit or the
// running balance is decided by testing every assignment against the statement's own arithmetic
// (previous balance + amount = balance); a header row is evidence, not a requirement. Wrapped
// descriptions, repeated page headers and rows continuing over a page break are part of the model.
import { detectDecimalSeparator } from "../universal/amount";
import { currencyExponent, KNOWN_CURRENCIES } from "../universal/currency";
import { groupsToIso, settleGroupOrder, twoDigitGroups } from "./conventions";
import { detectDateOrder, type DateOrder } from "../universal/dates";
import { fieldForHeader, type MappedField } from "../universal/mapping";
import { CLOSING_EXTRA, OPENING_EXTRA, supplementaryHeaderField, widen } from "./terms";

/**
 * A header cell's column role: the shared table's exact names first, then the H4 supplementary languages
 * (docintel/terms.ts), then the shared table's tolerant matching (which would read the Romanian "Sold" as "Soll").
 */
const headerField = (text: string): MappedField | null => fieldForHeader(text) ?? supplementaryHeaderField(text) ?? fieldForHeader(text, true);
import { ocrStatementPeriod, resolveYearless, yearlessOrder } from "../universal/period";
import { LOW_CONFIDENCE } from "../universal/schema";
import { solveChain, type Candidate, type ChainRow } from "./constraints";
import {
  emptyField, lowestConfidence, provenanceOf,
  type ColumnRole, type ConstraintCheck, type DocIssue, type Evidence, type Field, type FieldStatus, type FinPage, type Segment, type StatementUnderstanding,
  type StatementSection, type TableColumn, type TransactionRecord, type VisualRow,
} from "./ir";
import { cluster1d, leftOf, median, rightOf } from "./layout";
import { amountReadings, segmentAmountReadings, dateReadings, tokenKind, type AmountContext, type AmountReading, type DateReading } from "./lexical";

export interface StatementContext extends AmountContext {
  today: string;
  /** A person's choice of day/month order, when one was made. */
  dateOrder: DateOrder | null;
  /** Card statements print charges as positive amounts. */
  card: boolean;
  /** Accept values whose reading differs from the recognized text when two identities prove them. Default false. */
  acceptRepairs: boolean;
}

const OPENING = widen(/opening balance|beginning balance|previous balance|balance brought forward|brought forward|starting balance|期初余额|期初餘額|上期余额|上期餘額|上期结余|anfangssaldo|alter saldo|solde initial|solde pr[ée]c[ée]dent|ancien solde|saldo inicial|saldo anterior|前月繰越|前回繰越|繰越残高|前月残高|전월 ?이월|이월 ?잔액/i, OPENING_EXTRA);
const CLOSING = widen(/closing balance|ending balance|new balance|balance carried forward|final balance|期末余额|期末餘額|本期余额|本期餘額|本期结余|endsaldo|schlusssaldo|neuer saldo|solde final|nouveau solde|saldo final|nuevo saldo|次月繰越|翌月繰越|現在残高|차월 ?이월/i, CLOSING_EXTRA);
/** Rows that are never a transaction or part of a description. */
const FURNITURE = /^(?:page|seite|página|pagina|p\.)\s*\d+|^\d+\s*(?:\/|of|von|de|sur)\s*\d+$|第\s*\d+\s*[页頁]|\d+\s*\/\s*\d+\s*(?:ページ|页|頁)|^(?:balance )?carried forward|^übertrag\b(?! auf)|^report[ée]? [àa] nouveau|^suma y sigue|^承前|^次[页頁]|^continued|^fortsetzung|^suite page/i;
const SUMMARY = /^(?:total|totals|subtotal|sum|summe|gesamt|合计|合計|小计|小計|总计|總計|本页合计|totale?)\b|total (?:debits?|credits?|deposits?|withdrawals?|payments?|purchases?|fees?)|payments?(?: and credits)?:|purchases?:|fees charged|interest charged|minimum payment|credit limit|available credit/i;

const nx = (page: FinPage, x: number) => (x * 1000) / page.width;

interface Cell { segment: Segment; row: VisualRow; page: FinPage; kind: ReturnType<typeof tokenKind> }

interface NumericColumn { right: number; left: number; cells: Cell[]; header: MappedField | null; headerText: string | null }

type NumericRole = "amount" | "debit" | "credit" | "balance" | "other";

interface Anchor {
  row: VisualRow;
  page: FinPage;
  date: Segment | null;
  posting: Segment | null;
  /** Numeric column index -> segments in it. */
  numeric: Map<number, Segment[]>;
  description: Segment[];
  extra: VisualRow[];
  crossPage: boolean;
  uncertainColumn: boolean;
}

const HEADER_ROLE: Partial<Record<MappedField, NumericRole>> = { amount: "amount", debit: "debit", credit: "credit", balance: "balance" };

/** Decimal mark the document's amounts prove; null when they prove nothing or disagree. */
export function documentDecimal(texts: readonly string[], exponent: number): "." | "," | null {
  const detection = detectDecimalSeparator(texts, exponent);
  return detection.conflict ? null : detection.decimal;
}

function toCandidates(readings: readonly AmountReading[], sign: (reading: AmountReading) => number[]): Candidate[] {
  const out: Candidate[] = [];
  for (const reading of readings) {
    for (const minor of sign(reading)) if (!out.some((known) => known.minor === minor)) out.push({ minor, cost: reading.cost, edits: reading.edits });
  }
  return out;
}

function amountField(chosen: Candidate | null, status: FieldStatus, candidates: readonly Candidate[], segments: readonly Segment[], evidence: Evidence[], implied: number | null = null): Field<number> {
  if (!chosen) return { ...emptyField<number>(), provenance: provenanceOf(segments), confidence: lowestConfidence(segments) };
  const alternatives = candidates.filter((candidate) => candidate.minor !== chosen.minor).map((candidate) => ({ value: candidate.minor, cost: candidate.cost, edits: candidate.edits, consistent: false }));
  if (implied !== null && implied !== chosen.minor) alternatives.unshift({ value: implied, cost: 9, edits: ["implied_by_balances"], consistent: true });
  return {
    value: chosen.minor, status, alternatives, provenance: provenanceOf(segments), edits: chosen.edits, confidence: lowestConfidence(segments),
    evidence: [...evidence, ...chosen.edits.map((code): Evidence => ({ kind: "ocr_edit", code }))],
  };
}

type TableResult = { statement: StatementUnderstanding; constraints: ConstraintCheck[]; issues: DocIssue[] };
const failuresOf = (result: TableResult | null): number => (result ? result.constraints.reduce((sum, item) => sum + (item.tested - item.held), 0) : Infinity);
const heldOf = (result: TableResult | null): number => (result ? result.constraints.reduce((sum, item) => sum + item.held, 0) : 0);
const SECTION_SCOPED = new Set<string>(["column_uncertain", "direction_unproven"]);
const ISO_CODE = /(?<![A-Za-z])([A-Z]{3})(?![A-Za-z])/g;
const NOT_A_CODE = new Set(["ALL", "TOP", "CUP", "PEN", "TRY", "MAD", "GEL", "SOS", "BAM", "LAK", "MOP", "RON", "COP", "ARS", "BOB", "STD", "CDF", "PAB", "END"]);

/**
 * The statement on these pages, or null when no transaction table is found.
 *
 * A document may hold several independent tables: sub-accounts, one table per currency. They are recognised by
 * structure and tested by arithmetic, not by wording: the same header line printed more than once on a page marks
 * candidate boundaries, and the document is read as sections only when every part then reconciles better than the whole
 * (a single running balance read across two accounts breaks at the boundary; two chains do not).
 */
export function understandStatement(pages: readonly FinPage[], context: StatementContext): TableResult | null {
  const whole = understandTable(pages, context);
  const kinds = (segment: Segment) => tokenKind(segment.text, context).kind;
  // Header-like rows: text only, three or more cells. A key printed twice on one page is a repeated table header.
  const keyOf = (row: VisualRow) => (row.segments.length >= 3 && row.segments.every((segment) => kinds(segment) === "text") ? row.text.toLowerCase().replace(/\s+/g, " ").trim() : null);
  const counts = new Map<string, number>();
  for (const page of pages) {
    const seen = new Map<string, number>();
    for (const row of page.rows) { const key = keyOf(row); if (key) seen.set(key, (seen.get(key) ?? 0) + 1); }
    for (const [key, count] of seen) counts.set(key, Math.max(counts.get(key) ?? 0, count));
  }
  const repeated = new Set([...counts].filter(([, count]) => count >= 2).map(([key]) => key));
  if (repeated.size === 0) return whole;
  const ordered = pages.flatMap((page) => page.rows.map((row) => ({ row, page })));
  const starts: number[] = [];
  const headers: number[] = [];
  ordered.forEach(({ row }, index) => {
    const key = keyOf(row);
    if (!key || !repeated.has(key)) return;
    // The single line right above a header that carries no figure and no date introduces the section ("USD sub-account").
    const above = index > 0 && ordered[index - 1].page === ordered[index].page ? ordered[index - 1].row : null;
    const titled = above !== null && above.segments.length === 1 && kinds(above.segments[0]) === "text" && !(headers.length > 0 && index - 1 <= headers[headers.length - 1]);
    starts.push(titled ? index - 1 : index);
    headers.push(index);
  });
  if (starts.length < 2) return whole;
  // Everything above the first table (period, account, holder) belongs to every section.
  const head = ordered.slice(0, headers[0]);
  const parts = starts.map((start, index) => ordered.slice(start, starts[index + 1] ?? ordered.length));
  const results = parts.map((part) => {
    const ids = new Set([...head, ...part].map((item) => item.row.id));
    const subset = pages.map((page) => ({ ...page, rows: page.rows.filter((row) => ids.has(row.id)) })).filter((page) => page.rows.length > 0);
    // A section that names its currency is read with that currency's precision.
    const codes = new Set(part.flatMap(({ row }) => [...row.text.normalize("NFKC").matchAll(ISO_CODE)].map((match) => match[1])).filter((code) => KNOWN_CURRENCIES.has(code) && !NOT_A_CODE.has(code)));
    const code = codes.size === 1 ? [...codes][0] : null;
    const table = understandTable(subset, code ? { ...context, exponent: currencyExponent(code) } : context);
    return { part, code, table, headerKey: part.map(({ row }) => keyOf(row)).find((key) => key !== null && repeated.has(key)) ?? null };
  });
  // Tables printed under the identical header line have the same columns. Where one of them proves its column roles by
  // arithmetic and a shorter sibling reads the same roles without enough rows to prove them, the sibling's doubt is
  // about its length, not its layout.
  const rolesOf = (table: TableResult) => table.statement.columns.map((column) => column.role).join(",");
  const provenLayouts = new Set(results.filter((item) => item.table && item.headerKey && !item.table.issues.some((issue) => issue.code === "column_uncertain"))
    .map((item) => `${item.headerKey}|${rolesOf(item.table!)}`));
  for (const item of results) {
    if (!item.table || !item.headerKey || !provenLayouts.has(`${item.headerKey}|${rolesOf(item.table)}`)) continue;
    if (!item.table.issues.some((issue) => issue.code === "column_uncertain")) continue;
    item.table = {
      ...item.table, issues: item.table.issues.filter((issue) => issue.code !== "column_uncertain"),
      statement: { ...item.table.statement, transactions: item.table.statement.transactions.map((record) => (record.amount.status === "conflict" ? record : { ...record, issues: record.issues.filter((issue) => issue.code !== "column_uncertain") })) },
    };
  }
  const parsed = results.filter((item) => item.table !== null);
  const [sectionFailures, sectionHeld] = [parsed.reduce((sum, item) => sum + failuresOf(item.table), 0), parsed.reduce((sum, item) => sum + heldOf(item.table), 0)];
  const better = parsed.length >= 2 && (whole === null || (sectionFailures < failuresOf(whole) && sectionHeld >= heldOf(whole)));
  if (!better) return whole;

  const transactions: TransactionRecord[] = [];
  const sections: StatementSection[] = [];
  const constraints: ConstraintCheck[] = [];
  const issues: DocIssue[] = [];
  for (const item of results) {
    if (!item.table) {
      // Rows of a part that did not read as a table are not silently dropped: the document is then incomplete.
      if (item.part.some(({ row }) => row.segments.some((segment) => kinds(segment) === "amount"))) issues.push({ code: "row_incomplete", severity: "review", vars: { unreadSection: sections.length + 1 } });
      continue;
    }
    const { statement } = item.table;
    const labels = item.part.filter(({ row }) => !statement.transactions.some((record) => record.rows.includes(row.id)) && item.code !== null && row.text.includes(item.code)).flatMap(({ row }) => row.segments);
    const currency: Field<string> = item.code
      ? { ...emptyField<string>(), value: item.code, status: "read", provenance: provenanceOf(labels.slice(0, 3)), confidence: lowestConfidence(labels.slice(0, 3)), evidence: [{ kind: "label", code: "section_currency_code" }] }
      : emptyField<string>();
    const index = sections.length;
    sections.push({ index, title: item.part[0]?.row.text ?? null, currency, opening: statement.opening, closing: statement.closing, sign: statement.sign, header: statement.header, issues: item.table.issues.filter((issue) => SECTION_SCOPED.has(issue.code)), first: transactions.length, count: statement.transactions.length });
    for (const record of statement.transactions) transactions.push({ ...record, id: `t${transactions.length + 1}`, section: index, ...(item.code ? { currency } : {}) });
    constraints.push(...item.table.constraints);
    for (const issue of item.table.issues) if (!SECTION_SCOPED.has(issue.code) && !issues.some((known) => known.code === issue.code && known.field === issue.field)) issues.push(issue);
  }
  const first = parsed[0].table!.statement;
  const signs = new Set(sections.map((section) => section.sign));
  return {
    statement: {
      columns: first.columns, header: parsed.every((item) => item.table!.statement.header === "found") ? "found" : "inferred", opening: emptyField<number>(), closing: emptyField<number>(),
      periodStart: first.periodStart, periodEnd: first.periodEnd, transactions, sign: signs.size === 1 ? [...signs][0] : "unproven", repeatedHeaders: 0, sections,
    },
    constraints, issues,
  };
}

/** One transaction table. */
function understandTable(pages: readonly FinPage[], context: StatementContext): { statement: StatementUnderstanding; constraints: ConstraintCheck[]; issues: DocIssue[] } | null {
  const kinds = new Map<number, ReturnType<typeof tokenKind>>();
  const kindOf = (segment: Segment) => {
    let kind = kinds.get(segment.id);
    if (!kind) kinds.set(segment.id, kind = tokenKind(segment.text, context));
    return kind;
  };
  const cells: Cell[] = pages.flatMap((page) => page.rows.flatMap((row) => row.segments.map((segment) => ({ segment, row, page, kind: kindOf(segment) }))));
  const heights = cells.map((cell) => nx(cell.page, cell.segment.height));
  const charWidth = Math.max(4, median(heights) * 0.55);
  const tolerance = charWidth * 1.3;

  // 1. The date column: the largest cluster of left edges among the first date-like segment of each row.
  const firstDates = pages.flatMap((page) => page.rows.flatMap((row) => {
    const segment = row.segments.find((item) => kindOf(item).alsoDate);
    return segment && row.segments.some((item) => item !== segment && kindOf(item).alsoAmount) ? [{ segment, row, page, kind: kindOf(segment) }] : [];
  }));
  const dateClusters = cluster1d(firstDates, (cell) => nx(cell.page, leftOf(cell.segment)), tolerance * 1.5).sort((a, b) => b.length - a.length);
  const dateCluster = dateClusters[0] ?? [];
  if (dateCluster.length < 2) return null;
  const dateLeft = median(dateCluster.map((cell) => nx(cell.page, leftOf(cell.segment))));
  const dateRight = Math.max(...dateCluster.map((cell) => nx(cell.page, rightOf(cell.segment))));
  const inDateColumn = (page: FinPage, segment: Segment) => Math.abs(nx(page, leftOf(segment)) - dateLeft) <= tolerance * 1.5 && kindOf(segment).alsoDate;
  const anchorRows = new Map<number, Cell>(dateCluster.map((cell) => [cell.row.id, cell]));

  // A second date column (posting or value date): date-like segments right of the first, in most anchor rows.
  const secondDates = [...anchorRows.values()].flatMap((anchor) => {
    const segment = anchor.row.segments.find((item) => item !== anchor.segment && kindOf(item).kind === "date" && leftOf(item) > rightOf(anchor.segment));
    return segment ? [{ segment, row: anchor.row, page: anchor.page, kind: kindOf(segment) }] : [];
  });
  const postingCluster = cluster1d(secondDates, (cell) => nx(cell.page, leftOf(cell.segment)), tolerance * 1.5).sort((a, b) => b.length - a.length)[0] ?? [];
  const posting = new Map<number, Segment>(postingCluster.length * 2 >= anchorRows.size ? postingCluster.map((cell) => [cell.row.id, cell.segment]) : []);

  // 2. Numeric columns: clusters of right edges of the amounts in anchor rows.
  const numericCells = [...anchorRows.values()].flatMap((anchor) => anchor.row.segments
    .filter((segment) => segment !== anchor.segment && segment !== posting.get(anchor.row.id) && kindOf(segment).kind === "amount" && (leftOf(segment) > rightOf(anchor.segment) || rightOf(segment) < leftOf(anchor.segment)))
    .map((segment) => ({ segment, row: anchor.row, page: anchor.page, kind: kindOf(segment) })));
  const rightClusters = cluster1d(numericCells, (cell) => nx(cell.page, rightOf(cell.segment)), tolerance);
  const strong = rightClusters.filter((group) => group.length >= 2);
  if (strong.length === 0) return null;
  let columns: NumericColumn[] = strong.map((group) => ({
    right: median(group.map((cell) => nx(cell.page, rightOf(cell.segment)))), left: Math.min(...group.map((cell) => nx(cell.page, leftOf(cell.segment)))), cells: group, header: null, headerText: null,
  }));

  // A column that only undated rows fill (an end-of-day balance printed on the last line of each day): amounts inside
  // the table's vertical extent, in rows without a date, that line up with each other and with no column found so far.
  {
    const strayCells: Cell[] = pages.flatMap((page) => {
      const tops = page.rows.filter((row) => anchorRows.has(row.id)).map((row) => row.top);
      if (tops.length === 0) return [];
      const [from, to] = [Math.min(...tops), Math.max(...tops)];
      const pitchHere = tops.length > 1 ? (to - from) / (tops.length - 1) : 0;
      return page.rows.filter((row) => !anchorRows.has(row.id) && row.top > from && row.top <= to + pitchHere * 1.5)
        .flatMap((row) => row.segments.filter((segment) => kindOf(segment).kind === "amount" && /[.,]\d|\d{3}/.test(segment.text)).map((segment) => ({ segment, row, page, kind: kindOf(segment) })));
    }).filter((cell) => !columns.some((column) => Math.abs(column.right - nx(cell.page, rightOf(cell.segment))) <= tolerance * 4));
    for (const group of cluster1d(strayCells, (cell) => nx(cell.page, rightOf(cell.segment)), tolerance)) {
      if (group.length < 2 || columns.length >= 5) continue;
      const stray = { right: median(group.map((cell) => nx(cell.page, rightOf(cell.segment)))), left: Math.min(...group.map((cell) => nx(cell.page, leftOf(cell.segment)))), cells: group, header: null, headerText: null };
      // Anchor rows may hold a cell of it too (the one day with a single transaction).
      for (const lone of rightClusters.filter((cluster) => cluster.length === 1).map((cluster) => cluster[0])) if (Math.abs(nx(lone.page, rightOf(lone.segment)) - stray.right) <= tolerance * 1.5) stray.cells.push(lone);
      columns.push(stray);
    }
  }

  // 3. A header row: evidence for the roles, and the mark of a repeated page header.
  const isHeaderRow = (row: VisualRow) => {
    const fields = row.segments.map((segment) => headerField(segment.text)).filter((field): field is MappedField => field !== null);
    return new Set(fields).size >= 2 && fields.some((field) => field === "transactionDate" || field === "postingDate")
      && fields.some((field) => field === "amount" || field === "debit" || field === "credit" || field === "balance" || field === "description");
  };
  const headerRows = pages.flatMap((page) => page.rows.filter(isHeaderRow).map((row) => ({ row, page })));
  let headerPosting: "first" | "second" | null = null;
  // The first column is the posting date only where another column is headed as the transaction's own date. Beside a
  // value date ("Valuta"), the booking date is the date of the transaction.
  let transactionHeaderAside = false;
  for (const { row, page } of headerRows) {
    for (const segment of row.segments) {
      const field = headerField(segment.text);
      if (!field) continue;
      const [left, right] = [nx(page, leftOf(segment)), nx(page, rightOf(segment))];
      if (field === "postingDate" || field === "transactionDate") {
        if (field === "transactionDate" && Math.abs(left - dateLeft) > tolerance * 3) transactionHeaderAside = true;
        if (field === "postingDate" && headerPosting === null) headerPosting = Math.abs(left - dateLeft) <= tolerance * 3 ? "first" : "second";
        continue;
      }
      if (!HEADER_ROLE[field]) continue;
      // The header sits over its column: right edges agree, or the header lies within the column's extent.
      let best: { column: NumericColumn; distance: number } | null = null;
      for (const column of columns) {
        const overlap = Math.min(right, column.right) - Math.max(left, column.left);
        const distance = overlap > 0 ? 0 : Math.min(Math.abs(right - column.right), Math.abs((left + right) / 2 - (column.left + column.right) / 2));
        if (!best || distance < best.distance) best = { column, distance };
      }
      // A header over a column no anchor row filled twice (a rare credit): a single cell right under it is that column.
      const lone = !best || best.distance > tolerance * 2
        ? rightClusters.filter((group) => group.length === 1).map((group) => group[0]).find((cell) => Math.abs(nx(cell.page, rightOf(cell.segment)) - right) <= tolerance * 3)
        : undefined;
      if (lone) columns.push({ right: nx(lone.page, rightOf(lone.segment)), left: nx(lone.page, leftOf(lone.segment)), cells: [lone], header: field, headerText: segment.text });
      else if (best && best.distance <= tolerance * 6 && best.column.header === null) {
        best.column.header = field;
        best.column.headerText = segment.text;
      }
    }
  }
  // A single amount standing between the columns, in no column's reach: a column only one row filled (the month's one
  // credit under a header in words this reader does not know). Its role is then decided like any other, by the arithmetic.
  const [numericLeft, numericRight] = [Math.min(...columns.map((column) => column.left)), Math.max(...columns.map((column) => column.right))];
  for (const group of rightClusters) {
    if (group.length !== 1 || columns.length >= 5) continue;
    const [cell] = group;
    const [left, right] = [nx(cell.page, leftOf(cell.segment)), nx(cell.page, rightOf(cell.segment))];
    if (left < numericLeft || right > numericRight || !/[.,]\d{2}\)?$|^\D*\d{1,3}(?:[,. ]\d{3})+\D*$/.test(cell.segment.text.trim())) continue;
    if (columns.some((column) => Math.abs(column.right - right) <= tolerance * 4 || column.cells.includes(cell))) continue;
    columns.push({ right, left, cells: [cell], header: null, headerText: null });
  }
  columns.sort((a, b) => a.right - b.right);
  if (columns.length > 5) columns = [...columns].sort((a, b) => b.cells.length - a.cells.length).slice(0, 5).sort((a, b) => a.right - b.right);
  const columnFor = (page: FinPage, segment: Segment): { index: number; certain: boolean } | null => {
    const right = nx(page, rightOf(segment));
    let best = -1;
    columns.forEach((column, index) => { if (best < 0 || Math.abs(column.right - right) < Math.abs(columns[best].right - right)) best = index; });
    const distance = Math.abs(columns[best].right - right);
    return distance <= tolerance * 4 ? { index: best, certain: distance <= tolerance * 1.5 } : null;
  };
  const firstNumericLeft = Math.min(...columns.map((column) => column.left));
  // The order of the columns is not assumed. Where the amounts are printed left of the dates, the table starts at the
  // amounts and the description is whatever text stands outside the date and the numeric columns.
  const amountsFirst = Math.max(...columns.map((column) => column.right)) < dateLeft;
  const tableLeft = Math.min(dateLeft, firstNumericLeft) - tolerance * 2;
  const tableRight = (amountsFirst ? Infinity : Math.max(...columns.map((column) => column.right))) + tolerance * 2;
  const numericRightEdge = Math.max(...columns.map((column) => column.right));
  /** Where description text stands: between the dates and the amounts, or right of both when the amounts come first. */
  const inDescriptionZone = (page: FinPage, segment: Segment): boolean => {
    const left = nx(page, leftOf(segment));
    return amountsFirst ? left > Math.max(dateRight, numericRightEdge) - tolerance : left > dateRight - tolerance && left < firstNumericLeft;
  };

  // 4. Records: an anchor row and the description lines wrapped under it.
  const headerIds = new Set(headerRows.map((item) => item.row.id));
  const anchors: Anchor[] = [];
  const loose: Array<{ row: VisualRow; page: FinPage }> = [];
  const pitch = median(pages.flatMap((page) => page.rows.slice(1).map((row, index) => row.top - page.rows[index].top)).filter((value) => value > 0)) || 40;
  let descriptionLeft = Infinity;
  for (const page of pages) {
    let current: Anchor | null = null;
    let headerSeen = false;
    let previousBottom = -Infinity;
    const pending: VisualRow[] = [];
    // A dated line of text with no amounts: the first line of a record whose amounts are printed on the next.
    let lead: { row: VisualRow; date: Segment; words: Segment[] } | null = null;
    for (const row of page.rows) {
      if (headerIds.has(row.id)) {
        headerSeen = true;
        current = null;
        previousBottom = row.bottom;
        continue;
      }
      const anchorCell = anchorRows.get(row.id);
      const inTable = row.segments.filter((segment) => nx(page, leftOf(segment)) >= tableLeft && nx(page, rightOf(segment)) <= tableRight);
      const dateSegment = anchorCell?.segment ?? inTable.find((segment) => inDateColumn(page, segment)) ?? null;
      const numericHere = inTable.filter((segment) => segment !== dateSegment && segment !== posting.get(row.id) && kindOf(segment).alsoAmount && kindOf(segment).kind !== "date"
        && nx(page, rightOf(segment)) >= firstNumericLeft && (!amountsFirst || nx(page, rightOf(segment)) < dateLeft) && columnFor(page, segment) !== null);
      // A dated row is a transaction whatever its description says ("Transfer: opening deposit"); labels name the other rows.
      const undated = row.segments.filter((segment) => segment !== dateSegment).map((segment) => segment.text).join(" ").trim();
      const labelled = dateSegment ? new RegExp(`^(?:${OPENING.source}|${CLOSING.source})`, "i").test(undated) && numericHere.length <= 1
        : OPENING.test(row.text) || CLOSING.test(row.text) || SUMMARY.test(row.text) || FURNITURE.test(row.text.trim());
      if (!labelled && dateSegment && (numericHere.length > 0 || anchorCell)) {
        const anchor: Anchor = { row, page, date: dateSegment, posting: posting.get(row.id) ?? null, numeric: new Map(), description: [], extra: [], crossPage: false, uncertainColumn: false };
        for (const segment of numericHere) {
          const place = columnFor(page, segment)!;
          anchor.numeric.set(place.index, [...(anchor.numeric.get(place.index) ?? []), segment]);
          if (!place.certain) anchor.uncertainColumn = true;
        }
        anchor.description = inTable.filter((segment) => segment !== dateSegment && segment !== anchor.posting && !numericHere.includes(segment));
        // A description column printed right of the amounts.
        if (anchor.description.length === 0) anchor.description = row.segments.filter((segment) => nx(page, leftOf(segment)) > tableRight - tolerance * 2 && kindOf(segment).kind === "text");
        if (lead && anchor.description.length === 0 && !anchor.posting && row.top - lead.row.bottom <= pitch * 0.9) {
          // Two lines, two dates: the first line's date is the transaction's, the second line's is its value date.
          anchor.posting = dateSegment;
          anchor.date = lead.date;
          anchor.description = lead.words;
          anchor.extra.push({ ...lead.row, segments: [] });
          if (loose[loose.length - 1]?.row === lead.row) loose.pop();
        }
        lead = null;
        for (const segment of anchor.description) descriptionLeft = Math.min(descriptionLeft, nx(page, leftOf(segment)));
        // Description lines printed above the first row of a page continue the previous page's last row.
        if (pending.length > 0 && anchors.length > 0 && anchors[anchors.length - 1].page !== page) {
          const before = anchors[anchors.length - 1];
          before.extra.push(...pending);
          before.crossPage = true;
        }
        pending.length = 0;
        anchors.push(anchor);
        current = anchor;
        previousBottom = row.bottom;
        continue;
      }
      if (!labelled && !dateSegment && numericHere.length > 0 && current && row.top - previousBottom <= pitch * 0.9) {
        const place = (target: Anchor) => {
          for (const segment of numericHere) {
            const at = columnFor(page, segment)!;
            target.numeric.set(at.index, [...(target.numeric.get(at.index) ?? []), segment]);
            if (!at.certain) target.uncertainColumn = true;
          }
        };
        const words = inTable.filter((segment) => !numericHere.includes(segment));
        // One figure repeating the last row's balance under a label ("Saldo neu  10.600,27") closes the table.
        const lastCells = [...current.numeric.values()].flat();
        // The same for a day's or a page's summary line ("Day's net movement  -13.20  19,710.52"): it restates the
        // balance the last transaction reached, so it is not a movement of its own.
        const lastMinors = lastCells.map((cell) => amountReadings(cell.text, context)[0]?.minor);
        const repeats = current.numeric.size > 0 && words.length > 0 && lastMinors.includes(amountReadings(numericHere[numericHere.length - 1].text, context)[0]?.minor);
        if (repeats) { loose.push({ row, page }); previousBottom = row.bottom; continue; }
        if (current.numeric.size === 0) {
          // A record printed on two lines: the date and description first, the amounts under them.
          place(current);
          current.description.push(...words);
          current.extra.push({ ...row, segments: [] });
          previousBottom = row.bottom;
          continue;
        }
        if (words.length > 0) {
          // Text and amounts in the table's columns without a date: a transaction whose date was not read, never a wrapped line.
          const anchor: Anchor = { row, page, date: null, posting: null, numeric: new Map(), description: words, extra: [], crossPage: false, uncertainColumn: false };
          place(anchor);
          anchors.push(anchor);
          current = anchor;
          previousBottom = row.bottom;
          continue;
        }
      }
      const leadWords = dateSegment && numericHere.length === 0 && !labelled ? inTable.filter((segment) => segment !== dateSegment && kindOf(segment).kind === "text") : [];
      lead = dateSegment && leadWords.length > 0 ? { row, date: dateSegment, words: leadWords } : null;
      // A wrapped description line: text only, under the description, close to the row above.
      const textOnly = inTable.length > 0 && !labelled && inTable.every((segment) => kindOf(segment).kind === "text" || (amountsFirst ? inDescriptionZone(page, segment) : nx(page, rightOf(segment)) < firstNumericLeft))
        && !inTable.some((segment) => inDateColumn(page, segment)) && inTable.some((segment) => inDescriptionZone(page, segment));
      const close = row.top - previousBottom <= pitch * 0.9;
      if (textOnly && current && close) current.extra.push(row);
      else if (textOnly && !current && (headerSeen || headerRows.length === 0) && page !== pages[0] && anchors.length > 0 && anchors[anchors.length - 1].page !== page) pending.push(row);
      else {
        if (!textOnly || !close) current = current && numericHere.length === 0 && !labelled && textOnly ? current : null;
        loose.push({ row, page });
        pending.length = 0;
      }
      previousBottom = row.bottom;
    }
  }
  if (anchors.length < 2) return null;

  // 5. Opening and closing balances, and the statement period, from the rows outside the table.
  const readings = (segments: readonly Segment[]) => (segments.length === 1 ? segmentAmountReadings(segments[0], context) : amountReadings(segments.map((segment) => segment.text).join(" "), context));
  const labelledBalance = (pattern: RegExp): { segments: Segment[]; readings: AmountReading[] } | null => {
    for (let index = 0; index < loose.length; index += 1) {
      const { row } = loose[index];
      if (!pattern.test(row.text)) continue;
      const own = row.segments.filter((segment) => kindOf(segment).kind === "amount");
      const next = loose[index + 1]?.row;
      const source = own.length > 0 ? [own[own.length - 1]] : next && next.page === row.page && next.segments.every((segment) => kindOf(segment).kind === "amount") ? [next.segments[next.segments.length - 1]] : [];
      // "Opening balance: 1,234.56" in one segment.
      const inline = source.length === 0 ? row.segments.flatMap((segment) => {
        const match = /([-+(]?\s*[$€£¥]?\s*[\dOoIlSB][\dOoIlSB.,' ]*\d\)?\s*(?:CR|DR)?[-+]?)\s*(?:[A-Z]{3}|[€£¥円元])?$/.exec(segment.text);
        return match ? [{ ...segment, text: match[0] }] : [];
      }) : [];
      const from = source.length > 0 ? source : inline.slice(-1);
      if (from.length > 0 && readings(from).length > 0) return { segments: from, readings: readings(from) };
    }
    return null;
  };
  let openingSource = labelledBalance(OPENING);
  let closingSource = labelledBalance(CLOSING);

  // 5a. A totals row: undated, and every figure in it is the sum of its column in the rows above. It is found by the
  // arithmetic, in any language, and it is a second witness of those columns, not a transaction.
  const columnTotals: ConstraintCheck[] = [];
  const cellMinor = (anchor: Anchor, column: number): number | null => { const segments = anchor.numeric.get(column); return segments ? readings(segments)[0]?.minor ?? null : null; };
  for (let index = 2, runStart = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index];
    if (anchor.date || anchor.numeric.size === 0) continue;
    const isTotals = [...anchor.numeric.keys()].every((column) => {
      const own = cellMinor(anchor, column);
      const above = anchors.slice(runStart, index).map((other) => cellMinor(other, column)).filter((value): value is number => value !== null);
      return own !== null && above.length >= 2 && Math.abs(own) === above.reduce((sum, value) => sum + Math.abs(value), 0);
    });
    if (!isTotals) continue;
    loose.push({ row: anchor.row, page: anchor.page });
    columnTotals.push({ code: "column_totals", holds: true, tested: anchor.numeric.size, held: anchor.numeric.size, differenceMinor: 0 });
    anchors.splice(index, 1);
    runStart = index;
    index -= 1;
  }

  // 5b. Dates printed once per group of rows (a day's transactions under one date). Where undated transaction rows are
  // a habit of the document and not an accident, each takes the date of the dated row above it. The date is then
  // derived, not read on the row: it keeps the provenance of the line it came from and is marked as inherited.
  const inherited = new Set<Anchor>();
  const undatedAnchors = anchors.filter((anchor) => !anchor.date);
  if (undatedAnchors.length >= 2 && undatedAnchors.length * 100 >= anchors.length * 15) {
    anchors.forEach((anchor, index) => {
      const previous = anchors[index - 1];
      if (anchor.date || !previous?.date || previous.page !== anchor.page) return;
      anchor.date = previous.date;
      inherited.add(anchor);
    });
  }

  // 5c. An opening or closing balance without a label this reader knows: a labelled figure standing in one of the
  // table's numeric columns directly above the first or below the last transaction. It is only a candidate; it is
  // kept when the arithmetic holds better with it than without it (see below).
  const positionalBalance = (side: "before" | "after"): { segments: Segment[]; readings: AmountReading[] } | null => {
    const edge = side === "before" ? anchors[0] : anchors[anchors.length - 1];
    const near = loose.filter(({ row, page }) => page === edge.page && (side === "before" ? row.top < edge.row.top : row.top > edge.row.top) && !headerIds.has(row.id))
      .sort((a, b) => (side === "before" ? b.row.top - a.row.top : a.row.top - b.row.top)).slice(0, 4);
    for (const { row, page } of near) {
      const amounts = row.segments.filter((segment) => kindOf(segment).kind === "amount");
      if (amounts.length !== 1 || !row.segments.some((segment) => kindOf(segment).kind === "text") || SUMMARY.test(row.text)) continue;
      if (!columnFor(page, amounts[0])?.certain || readings(amounts).length === 0) continue;
      return { segments: amounts, readings: readings(amounts) };
    }
    return null;
  };

  // 6. Roles of the numeric columns: every assignment is tested against the running balance.
  const literal = (anchor: Anchor, column: number): AmountReading | null => {
    const segments = anchor.numeric.get(column);
    return segments ? readings(segments)[0] ?? null : null;
  };
  const explicitNegatives = (column: number) => anchors.filter((anchor) => literal(anchor, column)?.explicitSign === "negative").length;
  type SignMode = StatementUnderstanding["sign"];
  interface Hypothesis { roles: NumericRole[]; sign: SignMode; score: number; held: number; tested: number }
  const signedAmount = (reading: AmountReading, mode: SignMode): number[] => (mode === "from_balance" ? (reading.explicitSign || reading.absolute ? [reading.minor] : [-Math.abs(reading.minor), Math.abs(reading.minor)])
    : mode === "card_positive_is_charge" ? [-reading.minor] : [reading.minor]);
  const rowsFor = (roles: readonly NumericRole[], mode: SignMode, full: boolean): ChainRow[] => anchors.map((anchor) => {
    const amounts: Candidate[] = [];
    roles.forEach((role, column) => {
      const segments = anchor.numeric.get(column);
      if (!segments || role === "balance" || role === "other") return;
      const list = full ? readings(segments) : readings(segments).slice(0, 1);
      const signed = role === "debit" ? toCandidates(list, (reading) => [-Math.abs(reading.minor)]) : role === "credit" ? toCandidates(list, (reading) => [Math.abs(reading.minor)]) : toCandidates(list, (reading) => signedAmount(reading, mode));
      for (const candidate of signed) if (!amounts.some((known) => known.minor === candidate.minor)) amounts.push(candidate);
    });
    const balanceColumn = roles.indexOf("balance");
    const balanceSegments = balanceColumn >= 0 ? anchor.numeric.get(balanceColumn) : undefined;
    const balances = balanceSegments ? toCandidates(full ? readings(balanceSegments) : readings(balanceSegments).slice(0, 1), (reading) => [reading.minor]) : null;
    return { amounts: amounts.sort((a, b) => a.cost - b.cost), balances: balances && balances.length > 0 ? balances : null };
  });
  type BalanceSource = { segments: Segment[]; readings: AmountReading[] } | null;
  const candidatesOf = (source: BalanceSource): Candidate[] | null => (source ? toCandidates(source.readings, (reading) => [reading.minor]) : null);
  // A card statement prints what is owed: charges and the balances are positive there, and negative for the account.
  const endsFor = (mode: SignMode, candidates: Candidate[] | null): Candidate[] | null => (mode === "card_positive_is_charge" && candidates ? candidates.map((candidate) => ({ ...candidate, minor: -candidate.minor })) : candidates);
  const rank = (openingCandidates: Candidate[] | null, closingCandidates: Candidate[] | null): Hypothesis[] => {
  const hypotheses: Hypothesis[] = [];
  const assign = (column: number, roles: NumericRole[]) => {
    if (column === columns.length) {
      const has = (role: NumericRole) => roles.includes(role);
      if (!(has("amount") || has("debit") || has("credit")) || (has("amount") && (has("debit") || has("credit")))) return;
      const modes: SignMode[] = has("amount") ? (has("balance") ? ["signed", "from_balance", "card_positive_is_charge"] : ["signed", "card_positive_is_charge"]) : ["debit_credit_columns"];
      for (const mode of modes) {
        const quick = solveChain(rowsFor(roles, mode, false), endsFor(mode, openingCandidates)?.slice(0, 1) ?? null, endsFor(mode, closingCandidates)?.slice(0, 1) ?? null);
        let score = quick.held * 3 - (quick.tested - quick.held);
        roles.forEach((role, index) => {
          const header = columns[index].header ? HEADER_ROLE[columns[index].header!] : undefined;
          if (header) score += header === role ? 4 : -4;
          if (role === "other") score -= 0.5 + (header ? 0 : columns[index].cells.length / anchors.length);
        });
        // Conventions that break ties only: the balance is the last column, debit is printed before credit.
        if (roles[roles.length - 1] === "balance") score += 0.5;
        if (has("debit") && has("credit") && roles.indexOf("debit") < roles.indexOf("credit")) score += 0.25;
        const amountColumn = roles.indexOf("amount");
        if (mode === "signed" && amountColumn >= 0 && explicitNegatives(amountColumn) > 0) score += 0.25;
        if (mode === "card_positive_is_charge") score += context.card && explicitNegatives(amountColumn) * 2 < anchors.length ? 0.4 : -0.4;
        if (mode === "from_balance") score -= 0.3;
        hypotheses.push({ roles: [...roles], sign: mode, score, held: quick.held, tested: quick.tested });
      }
      return;
    }
    for (const role of ["amount", "debit", "credit", "balance", "other"] as const) {
      if (role !== "other" && roles.includes(role)) continue;
      assign(column + 1, [...roles, role]);
    }
  };
  assign(0, []);
  return hypotheses.sort((a, b) => b.score - a.score);
  };
  let hypotheses = rank(candidatesOf(openingSource), candidatesOf(closingSource));
  const positional = { opening: false, closing: false };
  {
    const [before, after] = [openingSource ? null : positionalBalance("before"), closingSource ? null : positionalBalance("after")];
    const failures = (list: Hypothesis[]) => (list[0] ? list[0].tested - list[0].held : Infinity);
    for (const [useBefore, useAfter] of [[true, true], [true, false], [false, true]] as const) {
      if ((useBefore && !before) || (useAfter && !after) || (!useBefore && !useAfter)) continue;
      const [opening, closing] = [useBefore ? before : openingSource, useAfter ? after : closingSource];
      const ranked = rank(candidatesOf(opening), candidatesOf(closing));
      if (!ranked[0] || !hypotheses[0] || ranked[0].held <= hypotheses[0].held || failures(ranked) > failures(hypotheses)) continue;
      hypotheses = ranked;
      if (useBefore) { openingSource = before; positional.opening = true; }
      if (useAfter) { closingSource = after; positional.closing = true; }
      break;
    }
  }
  const openingCandidates = candidatesOf(openingSource);
  const closingCandidates = candidatesOf(closingSource);
  const chosen = hypotheses[0];
  if (!chosen) return null;
  const rival = hypotheses.find((other) => other !== chosen && (other.roles.join() !== chosen.roles.join() || other.sign !== chosen.sign));
  const headerNames = columns.some((column) => column.header !== null);
  // Without arithmetic or a header, the roles are a convention, not a finding.
  const rolesProven = chosen.held > 0 || headerNames;
  const rolesAmbiguous = rival !== undefined && rival.score >= chosen.score - 0.3 && (rival.held >= chosen.held);
  // The balance arithmetic holds equally for a bank account and for a card's amount owed (negate everything). Where one
  // signed column prints mostly unmarked positives, which of the two frames applies is wording, not arithmetic: with card
  // wording it is a card, without it nobody has said, and the direction goes to a person.
  const chosenAmount = chosen.roles.indexOf("amount");
  const frameDoubt = chosen.sign === "signed" && !context.card && chosenAmount >= 0 && explicitNegatives(chosenAmount) * 2 < anchors.length;
  const signProven = (chosen.sign === "debit_credit_columns" ? rolesProven : chosen.held > 0) && !frameDoubt;
  const signEvidence: Evidence[] = chosen.sign === "card_positive_is_charge" ? [{ kind: "label", code: "card_statement_charges_positive" }] : [];

  // 7. Dates: the document's day/month order, yearless dates from the labelled period, sequence.
  const dateTexts = anchors.flatMap((anchor) => [anchor.date?.text ?? "", anchor.posting?.text ?? ""]).filter(Boolean);
  const detection = detectDateOrder(dateTexts);
  const order: DateOrder | null = context.dateOrder ?? detection.order;
  const allRowTexts = pages.flatMap((page) => page.rows.map((row) => row.text));
  const period = ocrStatementPeriod(allRowTexts, context.today, order === "dmy" || order === "mdy" ? order : null);
  const yearless = yearlessOrder(dateTexts, period, context.dateOrder);
  // H4: tokens of three two-digit groups carry no mark of which group is the year; the document's own dates settle it.
  const groupVerdict = settleGroupOrder(anchors.map((anchor) => anchor.date?.text ?? "").filter(Boolean), context.today, period?.startDate && period.endDate ? { start: period.startDate, end: period.endDate } : null);
  const issues: DocIssue[] = [];
  if ((detection.ambiguous || detection.conflict) && !context.dateOrder) issues.push({ code: "date_order_ambiguous", severity: "review", field: "date" });
  const readDate = (segment: Segment | null): { field: Field<string>; reading: DateReading | null; issues: DocIssue[] } => {
    if (!segment) return { field: emptyField<string>(), reading: null, issues: [{ code: "row_incomplete", severity: "review", field: "date" }] };
    const found: Array<{ iso: string; reading: DateReading; inferred: boolean }> = [];
    const groups = context.dateOrder ? null : twoDigitGroups(segment.text);
    if (groups) {
      const orders = groupVerdict.order ? [groupVerdict.order] : groupVerdict.survivors;
      for (const candidate of orders) {
        const value = groupsToIso(groups, candidate);
        if (value && !found.some((item) => item.iso === value)) found.push({ iso: value, reading: { iso: value, partial: null, cost: 0, edits: [], orderAmbiguous: groupVerdict.order === null, convention: { name: "two_digit_groups", detail: `${candidate}:${groupVerdict.basis ?? "unsettled"}` } }, inferred: false });
      }
    }
    for (const reading of groups ? [] : dateReadings(segment.text, order)) {
      if (reading.iso) found.push({ iso: reading.iso, reading, inferred: false });
      else if (reading.partial) {
        const resolved = resolveYearless(segment.text, yearless.order, period);
        if (resolved?.ok && reading.cost === 0) found.push({ iso: resolved.iso, reading, inferred: true });
      }
    }
    // H5: another engine's literal reading of the same cell. It stands in when the primary text is no date at all, and is
    // otherwise kept as an alternative: no arithmetic tests a date, so two engines disagreeing is the signal there is.
    for (const alternate of segment.alternates ?? []) {
      const literal = dateReadings(alternate.text, order).find((reading) => reading.cost === 0 && reading.iso !== null);
      if (literal?.iso && !found.some((item) => item.iso === literal.iso)) found.push({ iso: literal.iso, reading: { ...literal, cost: 1, edits: [`engine_alternate:${alternate.engine}`] }, inferred: false });
    }
    const rowIssues: DocIssue[] = [];
    const best = found[0];
    if (!best) return { field: { ...emptyField<string>(), provenance: provenanceOf([segment]), confidence: segment.confidence }, reading: null, issues: [{ code: "row_incomplete", severity: "review", field: "date" }] };
    const others = found.slice(1).filter((item) => item.iso !== best.iso);
    const ambiguous = (best.reading.orderAmbiguous && others.some((item) => item.reading.cost === best.reading.cost)) || (best.reading.convention?.name === "two_digit_groups" && best.reading.orderAmbiguous);
    if (ambiguous) rowIssues.push({ code: "date_order_ambiguous", severity: "review", field: "date" });
    if (best.reading.edits.length > 0) rowIssues.push({ code: "ocr_repaired", severity: "review", field: "date" });
    if (best.inferred) rowIssues.push({ code: "year_inferred", severity: "info", field: "date" });
    if (best.reading.convention && best.reading.convention.name !== "two_digit_groups") rowIssues.push({ code: "calendar_converted", severity: "info", field: "date", vars: { convention: best.reading.convention.name, detail: best.reading.convention.detail } });
    if (period?.startDate && period.endDate && !best.inferred && (best.iso < shift(period.startDate, -7) || best.iso > shift(period.endDate, 7))) rowIssues.push({ code: "date_outside_period", severity: "review", field: "date" });
    if (best.iso > context.today) rowIssues.push({ code: "date_outside_period", severity: "review", field: "date", vars: { future: 1 } });
    if (segment.confidence === null || segment.confidence < LOW_CONFIDENCE) rowIssues.push({ code: "low_confidence", severity: "review", field: "date" });
    return {
      field: {
        value: best.iso, status: ambiguous ? "ambiguous" : "read", edits: best.reading.edits, confidence: segment.confidence, provenance: provenanceOf([segment]),
        alternatives: others.map((item) => ({ value: item.iso, cost: item.reading.cost, edits: item.reading.edits, consistent: false })),
        evidence: [{ kind: "position", code: "date_column" }, ...(best.inferred ? [{ kind: "context" as const, code: "year_from_period" }] : []), ...best.reading.edits.map((code): Evidence => ({ kind: "ocr_edit", code })),
          ...(best.reading.convention ? [{ kind: "format" as const, code: `calendar:${best.reading.convention.name}:${best.reading.convention.detail}` }] : [])],
      },
      reading: best.reading, issues: rowIssues,
    };
  };

  // 8. Solve with every candidate reading and build the records.
  const solved = solveChain(rowsFor(chosen.roles, chosen.sign, true), endsFor(chosen.sign, openingCandidates), endsFor(chosen.sign, closingCandidates));
  const chainRows = rowsFor(chosen.roles, chosen.sign, true);
  const balanceColumn = chosen.roles.indexOf("balance");
  const amountColumns = chosen.roles.map((role, index) => (role === "amount" || role === "debit" || role === "credit" ? index : -1)).filter((index) => index >= 0);
  const firstDate = headerPosting === "first" && transactionHeaderAside ? "posting" : "transaction";
  const transactions: TransactionRecord[] = anchors.map((anchor, index) => {
    const result = solved.rows[index];
    const amountSegments = amountColumns.flatMap((column) => anchor.numeric.get(column) ?? []);
    const balanceSegments = balanceColumn >= 0 ? anchor.numeric.get(balanceColumn) ?? [] : [];
    const recordIssues: DocIssue[] = [];
    const filled = amountColumns.filter((column) => anchor.numeric.has(column));
    const evidence: Evidence[] = [
      ...filled.map((column): Evidence => (columns[column].header ? { kind: "header", code: `header:${chosen.roles[column]}` } : { kind: "column_content", code: `column:${chosen.roles[column]}` })),
      ...(result.link === "held" ? [{ kind: "constraint" as const, code: "running_balance" }] : []), ...signEvidence,
    ];
    let amountStatus = result.amountStatus;
    // Debit and credit both filled, or an amount whose column is not certain: the direction is not established.
    if (filled.length > 1) { amountStatus = "conflict"; recordIssues.push({ code: "column_uncertain", severity: "review", field: "amount" }); }
    if (anchor.uncertainColumn && amountStatus !== "proven" && amountStatus !== "repaired") recordIssues.push({ code: "column_uncertain", severity: "review", field: "amount" });
    if (rolesAmbiguous && amountStatus !== "proven" && amountStatus !== "repaired") recordIssues.push({ code: "column_uncertain", severity: "review", field: "amount" });
    if (frameDoubt && result.amount) recordIssues.push({ code: "direction_unproven", severity: "review", field: "amount" });
    if (!result.amount) recordIssues.push({ code: "row_incomplete", severity: "review", field: "amount" });
    else if (amountStatus === "conflict" && result.link === "broken") recordIssues.push({ code: "balance_chain_break", severity: "review", field: "amount", ...(result.impliedAmount !== null ? { vars: { impliedMinor: result.impliedAmount } } : {}) });
    else if (amountStatus === "repaired") recordIssues.push({ code: "ocr_repaired", severity: context.acceptRepairs ? "info" : "review", field: "amount" });
    else if (amountStatus === "ambiguous") recordIssues.push({ code: "ocr_ambiguous", severity: "review", field: "amount" });
    else if (amountStatus === "read") recordIssues.push({ code: signProven ? "unverified" : "direction_unproven", severity: "review", field: "amount" });
    if (result.balanceStatus === "repaired" || result.balanceStatus === "ambiguous") recordIssues.push({ code: result.balanceStatus === "repaired" ? "ocr_repaired" : "ocr_ambiguous", severity: "info", field: "balance" });
    if (anchor.row.segments.some((segment) => segment.uncertainPage)) recordIssues.push({ code: "page_uncertain", severity: "review" });
    const first = readDate(anchor.date);
    if (inherited.has(anchor) && first.field.value !== null) {
      first.field = { ...first.field, evidence: [{ kind: "context", code: "date_inherited_from_group" }, ...first.field.evidence.filter((item) => item.code !== "date_column")] };
      first.issues = [...first.issues, { code: "date_inherited", severity: "review", field: "date" }];
    }
    const second = anchor.posting ? readDate(anchor.posting) : null;
    const [date, postingDate] = firstDate === "posting" && second ? [second, first] : [first, second];
    recordIssues.push(...date.issues);
    const pageOfRow = (row: VisualRow) => (anchor.page.page === row.page ? anchor.page : pages.find((page) => page.page === row.page)!);
    const descriptionSegments = [...anchor.description, ...anchor.extra.flatMap((row) => row.segments.filter((segment) => nx(pageOfRow(row), leftOf(segment)) >= (amountsFirst ? Math.max(dateRight, numericRightEdge) : dateRight) - tolerance && nx(pageOfRow(row), rightOf(segment)) <= tableRight))];
    const description: Field<string> = descriptionSegments.length === 0 ? emptyField<string>() : {
      value: descriptionSegments.map((segment) => segment.text).join(" ").replace(/\s+/g, " ").trim(), status: "read", alternatives: [], edits: [], confidence: lowestConfidence(descriptionSegments),
      provenance: provenanceOf(descriptionSegments), evidence: [{ kind: "position", code: anchor.extra.length > 0 ? "description_wrapped" : "description_column" }],
    };
    // A transaction nobody can name is not finished, however well its amount adds up.
    if (description.value === null) recordIssues.push({ code: "row_incomplete", severity: "review", field: "description" });
    const review = recordIssues.some((item) => item.severity === "review");
    return {
      id: `t${index + 1}`, page: anchor.page.page, rows: [anchor.row.id, ...anchor.extra.map((row) => row.id)], date: date.field, postingDate: postingDate?.field ?? emptyField<string>(), description,
      amount: amountField(result.amount, amountStatus, chainRows[index].amounts, amountSegments, evidence, result.impliedAmount),
      balance: amountField(result.balance, result.balanceStatus, chainRows[index].balances ?? [], balanceSegments, balanceColumn >= 0 ? [{ kind: columns[balanceColumn].header ? "header" : "column_content", code: "balance" }] : []),
      continuesAcrossPage: anchor.crossPage, issues: recordIssues,
      accept: !review && (amountStatus === "proven" || (amountStatus === "repaired" && context.acceptRepairs)) && date.field.value !== null && date.field.status === "read",
    };
  });

  // 9. Sequence and duplicates across the whole statement.
  const dated = transactions.filter((record) => record.date.value !== null);
  const rising = dated.filter((record, index) => index > 0 && record.date.value! > dated[index - 1].date.value!).length;
  const falling = dated.filter((record, index) => index > 0 && record.date.value! < dated[index - 1].date.value!).length;
  const direction = rising >= falling ? 1 : -1;
  dated.forEach((record, index) => {
    const [before, after] = [dated[index - 1]?.date.value, dated[index + 1]?.date.value];
    const value = record.date.value!;
    const breaksBefore = before !== undefined && before !== null && (direction === 1 ? value < before : value > before);
    const breaksAfter = after !== undefined && after !== null && (direction === 1 ? value > after : value < after);
    // Out of order against both neighbours (or the only neighbour) while they agree with each other: this date is the odd one.
    const neighboursAgree = before === undefined || after === undefined || before === null || after === null || (direction === 1 ? before <= after : before >= after);
    if (neighboursAgree && ((breaksBefore && breaksAfter) || (breaksBefore && after === undefined && Math.abs(daysBetween(before!, value)) > 31) || (breaksAfter && before === undefined && Math.abs(daysBetween(after!, value)) > 31))) {
      record.issues.push({ code: "date_out_of_sequence", severity: "review", field: "date" });
      record.accept = false;
    }
  });
  transactions.forEach((record, index) => {
    const previous = transactions[index - 1];
    if (!previous || record.amount.value === null || record.date.value === null) return;
    const same = previous.date.value === record.date.value && previous.amount.value === record.amount.value && previous.description.value === record.description.value
      && (previous.balance.value === record.balance.value);
    if (same && (record.balance.value !== null || previous.page !== record.page)) {
      record.issues.push({ code: "duplicate_row", severity: "review" });
      record.accept = false;
    }
  });

  const constraints: ConstraintCheck[] = [...columnTotals];
  if (balanceColumn >= 0 || (openingCandidates && closingCandidates)) {
    constraints.push({ code: balanceColumn >= 0 ? "running_balance" : "opening+net=closing", holds: solved.tested > 0 && solved.held === solved.tested, tested: solved.tested, held: solved.held, differenceMinor: solved.differenceMinor });
  }
  if (solved.ambiguous) {
    issues.push({ code: "ocr_ambiguous", severity: "review", field: "amount" });
    for (const record of transactions) if (record.amount.status === "repaired") { record.amount.status = "ambiguous"; record.accept = false; record.issues.push({ code: "ocr_ambiguous", severity: "review", field: "amount" }); }
  }
  if (rolesAmbiguous || !rolesProven) issues.push({ code: "column_uncertain", severity: "review" });
  if (!signProven) issues.push({ code: "direction_unproven", severity: "review", field: "amount" });
  if (solved.tested > solved.held) issues.push({ code: balanceColumn >= 0 ? "balance_chain_break" : "sum_mismatch", severity: "review", vars: { failed: solved.tested - solved.held, ...(solved.differenceMinor !== null ? { differenceMinor: solved.differenceMinor } : {}) } });

  const role = (value: NumericRole): ColumnRole => value;
  const tableColumns: TableColumn[] = [
    { index: 0, role: firstDate === "posting" && posting.size > 0 ? "posting_date" : "date", left: dateLeft, right: dateRight, align: "left", evidence: [{ kind: "column_content", code: "dates" }] },
    ...(Number.isFinite(descriptionLeft) ? [{ index: 1, role: "description" as const, left: descriptionLeft, right: amountsFirst ? 1000 : firstNumericLeft, align: "left" as const, evidence: [{ kind: "position" as const, code: amountsFirst ? "right_of_amounts_and_date" : "between_date_and_amounts" }] }] : []),
    ...columns.map((column, index): TableColumn => ({
      index: index + 2, role: role(chosen.roles[index]), left: column.left, right: column.right, align: "right",
      evidence: [
        ...(column.header ? [{ kind: "header" as const, code: `header:${HEADER_ROLE[column.header] ?? column.header}` }] : []),
        ...(chosen.held > 0 && chosen.roles[index] !== "other" ? [{ kind: "constraint" as const, code: "running_balance" }] : []),
        { kind: "column_content", code: `amounts:${column.cells.length}` },
      ],
    })),
  ];
  const balanceField = (source: typeof openingSource, candidate: Candidate | null, status: FieldStatus, all: Candidate[] | null, code: string): Field<number> => (source
    ? amountField(candidate, status, endsFor(chosen.sign, all) ?? [], source.segments, [{ kind: "label", code }, ...(status === "proven" || status === "repaired" ? [{ kind: "constraint" as const, code: balanceColumn >= 0 ? "running_balance" : "opening+net=closing" }] : [])])
    : emptyField<number>());
  return {
    statement: {
      columns: tableColumns, header: headerNames ? "found" : "inferred",
      opening: balanceField(openingSource, solved.opening, solved.openingStatus, openingCandidates, positional.opening ? "opening_by_position" : "opening_balance"),
      closing: balanceField(closingSource, solved.closing, solved.closingStatus, closingCandidates, positional.closing ? "closing_by_position" : "closing_balance"),
      periodStart: period?.startDate ?? null, periodEnd: period?.endDate ?? null, transactions,
      sign: signProven ? chosen.sign : "unproven", repeatedHeaders: Math.max(0, headerRows.length - 1),
    },
    constraints, issues,
  };
}

function shift(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
}
