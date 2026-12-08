// OCR Stage H6: the structure of a sale document, found by arithmetic.
//
// The receipt reader names amounts by the words beside them. Words run out: a Polish "DO ZAPŁATY", a Swedish "SUMMA",
// a shop's own term. The figures themselves still say what they are:
//
//   items        a run of lines whose amounts add up to a line below them (that line is a subtotal or the total)
//   surcharge    a line that, added to the running figure, gives a figure printed further down (tax added, service)
//   included tax a line with a printed rate r whose amount is running × r / (100 + r): part of the figure, not added
//   deduction    a negative line that, added to the running figure, gives the next one (discount, or an advance paid)
//   tender       lines after the last running figure that add up to it, or exceed it by the last line (the change)
//
// The last running figure before any advance payment is deducted is what the purchase cost: the total. What is left
// after an advance is the amount still due, a different figure; cash handed over and change are different again. None of
// the three may stand in for the total.
//
// This reading is offered only when the arithmetic closes. It does not replace the labelled reading: `understandReceipt`
// uses it where the labels give no proven total, and to tell a total from an amount due or a payment.
import type { Segment, VisualRow } from "./ir";
import { cluster1d, rightOf } from "./layout";
import { amountReadings, dateReadings, type AmountContext } from "./lexical";

export interface SaleLine { row: VisualRow; segment: Segment; minor: number; label: string; rate: number | null }

export interface SaleStructure {
  items: SaleLine[];
  /** Σ items. The subtotal when surcharges follow, else the total. */
  itemsSum: SaleLine;
  surcharges: SaleLine[];
  includedTaxes: SaleLine[];
  /** Negative lines that are not advance payments (discounts by position and sign). */
  discounts: SaleLine[];
  /** What the purchase cost: after surcharges and discounts, before advance payments. */
  total: SaleLine;
  /** Advance payments deducted after the total, and what is then still due. */
  prepaid: SaleLine[];
  amountDue: SaleLine | null;
  tenders: SaleLine[];
  change: SaleLine | null;
  /** Lines after the items that no identity explains. */
  unexplained: SaleLine[];
  /** Rows below the items with something in the price column that did not read as a price. */
  unreadBelow: number;
  /** Every figure below the items is explained: only then does the structure prove anything. */
  complete: boolean;
  identities: string[];
}

/** Money already paid before this document: deducting it leaves an amount due, it does not make the purchase cheaper. */
export const PREPAID = /\b(advance|deposit\s*(paid|received)|down\s*payment|prepa(id|yment)|paid\s*on\s*account|already\s*paid|less\s*payments?|payments?\s*received|anzahlung|abschlag(szahlung)?|vorauszahlung|bereits\s*(gezahlt|bezahlt)|acompte|arrhes|d[ée]j[àa]\s*pay[ée]|anticipo|pago\s*a\s*cuenta|entrega\s*a\s*cuenta|acconto|caparra|voorschot|aanbetaling|adiantamento|sinal|zaliczk\w*|przedpłat\w*|förskott|handpenning|forskud|forskudd|ennakko\w*)\b|已付|已收|预付|預付|订金|訂金|定金|内金|前受金?|入金済|お預り金|선수금|계약금|기납부/i;

function lines(rows: readonly VisualRow[], context: AmountContext): { all: SaleLine[]; edge: number; tolerance: number } {
  const candidates = rows.flatMap((row) => {
    const segment = row.segments[row.segments.length - 1];
    if (!segment || row.segments.length < 2 || !/\d/.test(segment.text) || /%\s*$/.test(segment.text.trim())) return [];
    if (dateReadings(segment.text, null).some((reading) => reading.iso !== null && reading.cost === 0)) return [];
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(segment.text.trim())) return [];
    const reading = amountReadings(segment.text, context).find((item) => item.cost === 0);
    if (!reading) return [];
    // The minor unit must be printed: a bare count ("3") or a postcode is not a price.
    if (context.exponent > 0 && !new RegExp(`[.,]\\d{${context.exponent}}(?!\\d)`).test(segment.text.normalize("NFKC"))) return [];
    const label = row.segments.slice(0, -1).map((item) => item.text).join(" ");
    const rate = /(\d{1,2}(?:[.,]\d{1,2})?)\s*%/.exec(row.text.normalize("NFKC"));
    return [{ row, segment, minor: reading.minor, label, rate: rate ? Number(rate[1].replace(",", ".")) : null }];
  });
  if (candidates.length < 3) return { all: [], edge: 0, tolerance: 0 };
  // Prices share a right edge; a figure elsewhere on a line (a unit price, a quantity) is not in the column.
  const height = candidates.map((item) => item.segment.height).sort((a, b) => a - b)[Math.floor(candidates.length / 2)];
  const column = cluster1d(candidates, (item) => rightOf(item.segment), height * 1.2).sort((a, b) => b.length - a.length)[0] ?? [];
  const edges = column.map((item) => rightOf(item.segment)).sort((a, b) => a - b);
  return { all: candidates.filter((item) => column.includes(item)), edge: edges[Math.floor(edges.length / 2)] ?? 0, tolerance: height * 1.5 };
}

/** The sale structure of these rows, or null when no run of lines adds up to a line below it. */
export function findSaleStructure(rows: readonly VisualRow[], context: AmountContext): SaleStructure | null {
  const { all, edge, tolerance } = lines(rows, context);
  const sum = (list: readonly SaleLine[]) => list.reduce((total, item) => total + item.minor, 0);
  // The longest run of at least two lines that adds up to the line right below it.
  // Prefix sums: lines start..at-1 add up to line `at` when prefix[at] - prefix[start] equals it. The earliest start with a
  // given prefix value gives the longest run; one pass, whatever the length of the document.
  let found: { start: number; at: number } | null = null;
  const earliest = new Map<number, number>();
  let prefix = 0;
  for (let at = 0; at < all.length && !found; at += 1) {
    if (!earliest.has(prefix)) earliest.set(prefix, at);
    const start = all[at].minor !== 0 ? earliest.get(prefix - all[at].minor) : undefined;
    if (start !== undefined && start <= at - 2) found = { start, at };
    prefix += all[at].minor;
  }
  if (!found) return null;
  const items = all.slice(found.start, found.at);
  // Dated lines that add up to a line below them are a statement's column total, not a sale.
  const dated = items.filter((line) => line.row.segments.some((segment) => dateReadings(segment.text, null).some((reading) => reading.cost === 0 && (reading.iso !== null || reading.partial !== null)))).length;
  if (dated * 2 >= items.length) return null;
  const itemsSum = all[found.at];
  const identities = ["items=sum"];
  const rest = all.slice(found.at + 1);
  const surcharges: SaleLine[] = [];
  const includedTaxes: SaleLine[] = [];
  const discounts: SaleLine[] = [];
  const prepaid: SaleLine[] = [];
  const unexplained: SaleLine[] = [];
  let running = itemsSum;
  let total = itemsSum;
  let amountDue: SaleLine | null = null;
  let index = 0;
  while (index < rest.length) {
    const line = rest[index];
    // A figure that is the running figure again ("Total" under "Subtotal" with nothing between).
    if (line.minor === running.minor && amountDue === null && !/\d\s*%/.test(line.label) && index + 1 < rest.length && prepaid.length === 0 && surcharges.length + discounts.length === 0 && rest.slice(index + 1).some((later) => later.minor !== line.minor)
      && !isTenderRun(rest.slice(index), running.minor)) { running = line; total = line; identities.push("sum=total"); index += 1; continue; }
    if (line.rate !== null && Math.abs(line.minor - Math.round((running.minor * line.rate) / (100 + line.rate))) <= 1 && line.minor > 0) { includedTaxes.push(line); identities.push("included_tax=rate"); index += 1; continue; }
    // One to three lines that, added to the running figure, give the line after them.
    let step = 0;
    for (let count = 1; count <= 3 && index + count < rest.length; count += 1) {
      const group = rest.slice(index, index + count);
      if (running.minor + sum(group) === rest[index + count].minor && group.every((item) => item.minor !== 0)) { step = count; break; }
    }
    if (step > 0 && amountDue === null) {
      const group = rest.slice(index, index + step);
      const next = rest[index + step];
      const advance = group.every((item) => item.minor < 0 && PREPAID.test(item.label.normalize("NFKC")));
      if (advance) { prepaid.push(...group); amountDue = next; identities.push("total-prepaid=due"); }
      else {
        for (const item of group) (item.minor > 0 ? surcharges : discounts).push(item);
        total = next;
        identities.push(group.every((item) => item.minor > 0) ? "sum+surcharges=total" : "sum-discounts=total");
      }
      running = next;
      index += step + 1;
      continue;
    }
    break;
  }
  // What follows the last running figure: payment.
  const after = rest.slice(index);
  const payable = (amountDue ?? total).minor;
  let tenders: SaleLine[] = [];
  let change: SaleLine | null = null;
  const tail = after.filter((line) => !(line.rate !== null && Math.abs(line.minor - Math.round((total.minor * line.rate) / (100 + line.rate))) <= 1));
  for (const line of after) if (!tail.includes(line)) { includedTaxes.push(line); identities.push("included_tax=rate"); }
  if (tail.length > 0) {
    if (sum(tail) === payable) { tenders = tail; identities.push("tenders=payable"); }
    else if (tail.length >= 2 && sum(tail.slice(0, -1)) - tail[tail.length - 1].minor === payable && tail[tail.length - 1].minor > 0) { tenders = tail.slice(0, -1); change = tail[tail.length - 1]; identities.push("tenders-change=payable"); }
    else if (tail[0].minor === payable) { tenders = [tail[0]]; unexplained.push(...tail.slice(1)); identities.push("tenders=payable"); }
    else unexplained.push(...tail);
  }
  // Something in the price column below the items that is not a readable price (a damaged total, a tax line the engine
  // garbled) means the figures found are not all the figures there are.
  const read = new Set(all.map((line) => line.row.id));
  const from = rows.findIndex((row) => row.id === itemsSum.row.id);
  const unreadBelow = rows.slice(from + 1).filter((row) => {
    const last = row.segments[row.segments.length - 1];
    return !read.has(row.id) && last !== undefined && row.segments.length >= 2 && /\d/.test(last.text) && Math.abs(rightOf(last) - edge) <= tolerance;
  }).length;
  return { items, itemsSum, surcharges, includedTaxes, discounts, total, prepaid, amountDue, tenders, change, unexplained, unreadBelow, complete: unexplained.length === 0 && unreadBelow === 0, identities };
}

function isTenderRun(tail: readonly SaleLine[], payable: number): boolean {
  const total = tail.reduce((value, item) => value + item.minor, 0);
  return total === payable || (tail.length >= 2 && total - 2 * tail[tail.length - 1].minor === payable);
}
