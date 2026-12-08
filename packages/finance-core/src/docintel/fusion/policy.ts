// OCR Stage H5: when a second engine is worth running.
//
// A second recognition pass costs time and battery, and most pages do not need it. It can help only where the trouble is
// what was READ: an amount that breaks the arithmetic, a cell that is no number, a date that is no date, a token the
// engine itself flagged. It cannot help where the trouble is what the page MEANS (which currency, whose expense, which
// of two totals): those wait for a person whatever any engine reads. So the request is made from the safety assessment's
// reasons, names the rows concerned, and is empty for a clean document.
import type { FinancialDocument, VisualRow } from "../ir";

/** Reasons a different reading of the pixels could resolve. Everything else is semantic. */
export const READING_REASONS: ReadonlySet<string> = new Set([
  "identity_fails", "amount_not_read", "several_readings_fit", "recognition_flagged", "engine_flagged_low_confidence", "date_not_read",
  "date_reading_differs_from_text", "reading_differs_from_text", "total_not_read", "row_separation_poor", "engines_disagree_on_date",
]);

export interface SecondReadingRequest {
  needed: boolean;
  pages: number[];
  /** Areas to re-recognize, in the primary page's pixels, padded by one line height. */
  regions: Array<{ page: number; x: number; y: number; width: number; height: number; reasons: string[] }>;
  reasons: Record<string, number>;
}

interface UnitLike { decision: string; reasons: readonly string[]; fields?: ReadonlyArray<{ reasons: readonly string[] }> }
interface AssessmentLike { transactions?: readonly UnitLike[]; receipt?: UnitLike | null }

export interface SecondReadingOptions {
  /**
   * Also ask for a second reading of every date that nothing on the page tests (a date bounded only by its neighbours).
   * Off by default: it makes most statements need the second engine. A product may turn it on for imports a person asked
   * to double-check.
   */
  verifyUntestedDates?: boolean;
}

export function secondReadingRequest(document: FinancialDocument, assessment: AssessmentLike, options: SecondReadingOptions = {}): SecondReadingRequest {
  const rowsById = new Map<number, { row: VisualRow; page: number }>();
  for (const page of document.pages) for (const row of page.rows) rowsById.set(row.id, { row, page: page.page });
  const reasons: Record<string, number> = {};
  const regions: SecondReadingRequest["regions"] = [];
  const wanted = (unit: UnitLike): string[] => {
    if (unit.decision === "verified_candidate") return [];
    const all = [...unit.reasons, ...(unit.fields ?? []).flatMap((field) => field.reasons)].flatMap((reason) => reason.split(/[:+]/));
    return [...new Set(all.filter((reason) => READING_REASONS.has(reason) || (options.verifyUntestedDates === true && (reason === "date_bounded_on_one_side_only" || reason === "read_as_printed"))))];
  };
  const add = (rows: readonly number[], why: string[]) => {
    for (const reason of why) reasons[reason] = (reasons[reason] ?? 0) + 1;
    const found = rows.map((id) => rowsById.get(id)).filter((item): item is { row: VisualRow; page: number } => item !== undefined && item.row.segments.length > 0);
    if (found.length === 0) return;
    const segments = found.flatMap((item) => item.row.segments);
    const pad = Math.max(...segments.map((segment) => segment.height));
    const [x0, y0] = [Math.min(...segments.map((segment) => segment.x)), Math.min(...segments.map((segment) => segment.y))];
    const [x1, y1] = [Math.max(...segments.map((segment) => segment.x + segment.width)), Math.max(...segments.map((segment) => segment.y + segment.height))];
    regions.push({ page: found[0].page, x: Math.max(0, x0 - pad), y: Math.max(0, y0 - pad), width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad, reasons: why });
  };
  (assessment.transactions ?? []).forEach((unit, index) => {
    const why = wanted(unit);
    const record = document.statement?.transactions[index];
    if (why.length > 0 && record) add(record.rows, why);
  });
  if (assessment.receipt && document.receipt) {
    const why = wanted(assessment.receipt);
    if (why.length > 0) {
      const segments = new Set([...document.receipt.total.provenance, ...document.receipt.date.provenance].map((source) => source.segment));
      const rows = document.pages.flatMap((page) => page.rows).filter((row) => row.segments.some((segment) => segments.has(segment.id))).map((row) => row.id);
      // A total or date that was not read at all has no place to point at: the whole page is asked for.
      if (rows.length > 0) add(rows, why);
      else { for (const reason of why) reasons[reason] = (reasons[reason] ?? 0) + 1; for (const page of document.pages) regions.push({ page: page.page, x: 0, y: 0, width: page.width, height: page.height, reasons: why }); }
    }
  }
  return { needed: regions.length > 0, pages: [...new Set(regions.map((region) => region.page))].sort((a, b) => a - b), regions, reasons };
}
