// Statement understanding: finds the transaction table on any layout and proves its rows.
//
// No template, and a header row is optional. The table is found from content: rows that carry a
// date in a shared left-aligned column and at least one amount; numeric columns are the clusters of
// right edges of those amounts. Which numeric column is the amount, the debit, the credit or the
// running balance is decided by testing every assignment against the statement's own arithmetic
// (previous balance + amount = balance); a header row is evidence, not a requirement. Wrapped
// descriptions, repeated page headers and rows continuing over a page break are part of the model.
import { detectDecimalSeparator } from "../universal/amount";
import { detectDateOrder, type DateOrder } from "../universal/dates";
import { fieldForHeader, type MappedField } from "../universal/mapping";
import { ocrStatementPeriod, resolveYearless, yearlessOrder } from "../universal/period";
import { LOW_CONFIDENCE } from "../universal/schema";
import { solveChain, type Candidate, type ChainRow } from "./constraints";
import {
  emptyField, lowestConfidence, provenanceOf,
  type ColumnRole, type ConstraintCheck, type DocIssue, type Evidence, type Field, type FieldStatus, type FinPage, type Segment, type StatementUnderstanding,
  type TableColumn, type TransactionRecord, type VisualRow,
} from "./ir";
import { cluster1d, leftOf, median, rightOf } from "./layout";
import { amountReadings, dateReadings, tokenKind, type AmountContext, type AmountReading, type DateReading } from "./lexical";

export interface StatementContext extends AmountContext {
  today: string;
  /** A person's choice of day/month order, when one was made. */
  dateOrder: DateOrder | null;
  /** Card statements print charges as positive amounts. */
  card: boolean;
  /** Accept values whose reading differs from the recognized text when two identities prove them. Default false. */
  acceptRepairs: boolean;
}

const OPENING = /opening balance|beginning balance|previous balance|balance brought forward|brought forward|starting balance|期初余额|期初餘額|上期余额|上期餘額|上期结余|anfangssaldo|alter saldo|solde initial|solde pr[ée]c[ée]dent|ancien solde|saldo inicial|saldo anterior|前月繰越|前回繰越|繰越残高|前月残高|전월 ?이월|이월 ?잔액/i;
const CLOSING = /closing balance|ending balance|new balance|balance carried forward|final balance|期末余额|期末餘額|本期余额|本期餘額|本期结余|endsaldo|schlusssaldo|neuer saldo|solde final|nouveau solde|saldo final|nuevo saldo|次月繰越|翌月繰越|現在残高|차월 ?이월/i;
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

/** The statement on these pages, or null when no transaction table is found. */
export function understandStatement(pages: readonly FinPage[], context: StatementContext): { statement: StatementUnderstanding; constraints: ConstraintCheck[]; issues: DocIssue[] } | null {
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
    .filter((segment) => segment !== anchor.segment && segment !== posting.get(anchor.row.id) && kindOf(segment).kind === "amount" && leftOf(segment) > rightOf(anchor.segment))
    .map((segment) => ({ segment, row: anchor.row, page: anchor.page, kind: kindOf(segment) })));
  const rightClusters = cluster1d(numericCells, (cell) => nx(cell.page, rightOf(cell.segment)), tolerance);
  const strong = rightClusters.filter((group) => group.length >= 2);
  if (strong.length === 0) return null;
  let columns: NumericColumn[] = strong.map((group) => ({
    right: median(group.map((cell) => nx(cell.page, rightOf(cell.segment)))), left: Math.min(...group.map((cell) => nx(cell.page, leftOf(cell.segment)))), cells: group, header: null, headerText: null,
  }));

  // 3. A header row: evidence for the roles, and the mark of a repeated page header.
  const isHeaderRow = (row: VisualRow) => {
    const fields = row.segments.map((segment) => fieldForHeader(segment.text, true)).filter((field): field is MappedField => field !== null);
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
      const field = fieldForHeader(segment.text, true);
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
  const tableRight = Math.max(...columns.map((column) => column.right)) + tolerance * 2;
  const firstNumericLeft = Math.min(...columns.map((column) => column.left));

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
      const inTable = row.segments.filter((segment) => nx(page, leftOf(segment)) >= dateLeft - tolerance * 2 && nx(page, rightOf(segment)) <= tableRight);
      const dateSegment = anchorCell?.segment ?? inTable.find((segment) => inDateColumn(page, segment)) ?? null;
      const numericHere = inTable.filter((segment) => segment !== dateSegment && segment !== posting.get(row.id) && kindOf(segment).alsoAmount && kindOf(segment).kind !== "date"
        && nx(page, rightOf(segment)) >= firstNumericLeft && columnFor(page, segment) !== null);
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
      const textOnly = inTable.length > 0 && !labelled && inTable.every((segment) => kindOf(segment).kind === "text" || nx(page, rightOf(segment)) < firstNumericLeft)
        && !inTable.some((segment) => inDateColumn(page, segment)) && inTable.some((segment) => nx(page, leftOf(segment)) > dateRight - tolerance && nx(page, leftOf(segment)) < firstNumericLeft);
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
  const readings = (segments: readonly Segment[]) => amountReadings(segments.map((segment) => segment.text).join(" "), context);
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
  const openingSource = labelledBalance(OPENING);
  const closingSource = labelledBalance(CLOSING);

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
  const openingCandidates = openingSource ? toCandidates(openingSource.readings, (reading) => [reading.minor]) : null;
  const closingCandidates = closingSource ? toCandidates(closingSource.readings, (reading) => [reading.minor]) : null;
  // A card statement prints what is owed: charges and the balances are positive there, and negative for the account.
  const endsFor = (mode: SignMode, candidates: Candidate[] | null): Candidate[] | null => (mode === "card_positive_is_charge" && candidates ? candidates.map((candidate) => ({ ...candidate, minor: -candidate.minor })) : candidates);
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
  hypotheses.sort((a, b) => b.score - a.score);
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
  const issues: DocIssue[] = [];
  if ((detection.ambiguous || detection.conflict) && !context.dateOrder) issues.push({ code: "date_order_ambiguous", severity: "review", field: "date" });
  const readDate = (segment: Segment | null): { field: Field<string>; reading: DateReading | null; issues: DocIssue[] } => {
    if (!segment) return { field: emptyField<string>(), reading: null, issues: [{ code: "row_incomplete", severity: "review", field: "date" }] };
    const found: Array<{ iso: string; reading: DateReading; inferred: boolean }> = [];
    for (const reading of dateReadings(segment.text, order)) {
      if (reading.iso) found.push({ iso: reading.iso, reading, inferred: false });
      else if (reading.partial) {
        const resolved = resolveYearless(segment.text, yearless.order, period);
        if (resolved?.ok && reading.cost === 0) found.push({ iso: resolved.iso, reading, inferred: true });
      }
    }
    const rowIssues: DocIssue[] = [];
    const best = found[0];
    if (!best) return { field: { ...emptyField<string>(), provenance: provenanceOf([segment]), confidence: segment.confidence }, reading: null, issues: [{ code: "row_incomplete", severity: "review", field: "date" }] };
    const others = found.slice(1).filter((item) => item.iso !== best.iso);
    const ambiguous = best.reading.orderAmbiguous && others.some((item) => item.reading.cost === best.reading.cost);
    if (ambiguous) rowIssues.push({ code: "date_order_ambiguous", severity: "review", field: "date" });
    if (best.reading.edits.length > 0) rowIssues.push({ code: "ocr_repaired", severity: "review", field: "date" });
    if (best.inferred) rowIssues.push({ code: "year_inferred", severity: "info", field: "date" });
    if (period?.startDate && period.endDate && !best.inferred && (best.iso < shift(period.startDate, -7) || best.iso > shift(period.endDate, 7))) rowIssues.push({ code: "date_outside_period", severity: "review", field: "date" });
    if (best.iso > context.today) rowIssues.push({ code: "date_outside_period", severity: "review", field: "date", vars: { future: 1 } });
    if (segment.confidence === null || segment.confidence < LOW_CONFIDENCE) rowIssues.push({ code: "low_confidence", severity: "review", field: "date" });
    return {
      field: {
        value: best.iso, status: ambiguous ? "ambiguous" : "read", edits: best.reading.edits, confidence: segment.confidence, provenance: provenanceOf([segment]),
        alternatives: others.map((item) => ({ value: item.iso, cost: item.reading.cost, edits: item.reading.edits, consistent: false })),
        evidence: [{ kind: "position", code: "date_column" }, ...(best.inferred ? [{ kind: "context" as const, code: "year_from_period" }] : []), ...best.reading.edits.map((code): Evidence => ({ kind: "ocr_edit", code }))],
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
    const second = anchor.posting ? readDate(anchor.posting) : null;
    const [date, postingDate] = firstDate === "posting" && second ? [second, first] : [first, second];
    recordIssues.push(...date.issues);
    const descriptionSegments = [...anchor.description, ...anchor.extra.flatMap((row) => row.segments.filter((segment) => nx(anchor.page.page === row.page ? anchor.page : pages.find((page) => page.page === row.page)!, leftOf(segment)) >= dateRight - tolerance && nx(pages.find((page) => page.page === row.page)!, rightOf(segment)) <= tableRight))];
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

  const constraints: ConstraintCheck[] = [];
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
    ...(Number.isFinite(descriptionLeft) ? [{ index: 1, role: "description" as const, left: descriptionLeft, right: firstNumericLeft, align: "left" as const, evidence: [{ kind: "position" as const, code: "between_date_and_amounts" }] }] : []),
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
      opening: balanceField(openingSource, solved.opening, solved.openingStatus, openingCandidates, "opening_balance"),
      closing: balanceField(closingSource, solved.closing, solved.closingStatus, closingCandidates, "closing_balance"),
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
