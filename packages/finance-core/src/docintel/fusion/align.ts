// OCR Stage H5: what a second recognition engine adds to a page already read by a first.
//
// Engines do not report comparable confidences (each has its own scale, and neither is a probability of being right), and
// two engines that agree may share a mistake: they were trained on similar data and fail on similar glyphs. So nothing
// here votes and nothing compares confidences across engines. A second engine contributes two things:
//
//   alternates     where it reads a token differently, its reading becomes one more CANDIDATE for that token. The
//                  document's own arithmetic (running balance, receipt identities) chooses among candidates, exactly as it
//                  does among single-engine repairs; a candidate that wins is shown as a reading that differs from the
//                  primary text and is never accepted silently.
//   disagreement   where no arithmetic tests a token (a date), two engines reading it differently is the only signal that
//                  it may be wrong. The safety layer treats such a date as unproven.
//
// The primary engine's output is not modified: its text, boxes and confidences stay as they were, and every alternate
// names the engine it came from.
import type { FinPage, Segment } from "../ir";

export interface EngineAlternate { engine: string; text: string; confidence: number | null }

export interface FusionReport {
  engines: string[];
  /** Primary segments for which some other engine has a segment in the same place. */
  compared: number;
  agreed: number;
  disagreed: number;
  /** Primary segments no other engine has a counterpart for (different segmentation, or missed). */
  unmatched: number;
}

const canonical = (text: string) => text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();

interface Box { x0: number; y0: number; x1: number; y1: number }
const boxOf = (segment: Segment, page: FinPage): Box => ({ x0: segment.x / page.width, y0: segment.y / page.height, x1: (segment.x + segment.width) / page.width, y1: (segment.y + segment.height) / page.height });
const area = (box: Box) => Math.max(0, box.x1 - box.x0) * Math.max(0, box.y1 - box.y0);
const overlap = (a: Box, b: Box) => area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });

/**
 * Attach the other engine's differing readings to the primary segments, in place (`segment.alternates`,
 * `segment.agreedBy`). Pages are matched by number and boxes by position relative to their own page, so the engines may
 * have worked at different resolutions. A counterpart is a segment covering the same place with a similar extent; where
 * the engines cut the line differently no counterpart exists and nothing is attached.
 */
export function attachAlternates(primary: readonly FinPage[], other: readonly FinPage[], report: FusionReport): void {
  for (const page of primary) {
    const twin = other.find((candidate) => candidate.page === page.page);
    const theirs = twin ? twin.rows.flatMap((row) => row.segments).map((segment) => ({ segment, box: boxOf(segment, twin) })) : [];
    // Rows are short and sorted; a band index keeps this linear for long documents.
    const bands = new Map<number, typeof theirs>();
    const BAND = 0.01;
    for (const item of theirs) for (let band = Math.floor(item.box.y0 / BAND); band <= Math.floor(item.box.y1 / BAND); band += 1) bands.set(band, [...(bands.get(band) ?? []), item]);
    for (const segment of page.rows.flatMap((row) => row.segments)) {
      const box = boxOf(segment, page);
      const mine = area(box);
      if (!(mine > 0)) { report.unmatched += 1; continue; }
      const near = new Set<(typeof theirs)[number]>();
      for (let band = Math.floor(box.y0 / BAND); band <= Math.floor(box.y1 / BAND); band += 1) for (const item of bands.get(band) ?? []) near.add(item);
      let best: { item: (typeof theirs)[number]; share: number } | null = null;
      for (const item of near) {
        const share = overlap(box, item.box) / Math.min(mine, area(item.box) || Infinity);
        const widths = (item.box.x1 - item.box.x0) / (box.x1 - box.x0);
        if (share >= 0.6 && widths >= 0.6 && widths <= 1.6 && (!best || share > best.share)) best = { item, share };
      }
      if (!best) { report.unmatched += 1; continue; }
      report.compared += 1;
      const theirSegment = best.item.segment;
      if (canonical(theirSegment.text) === canonical(segment.text)) {
        report.agreed += 1;
        segment.agreedBy = [...(segment.agreedBy ?? []), theirSegment.engine];
      } else {
        report.disagreed += 1;
        segment.alternates = [...(segment.alternates ?? []), { engine: theirSegment.engine, text: theirSegment.text, confidence: theirSegment.confidence }];
      }
    }
  }
}
