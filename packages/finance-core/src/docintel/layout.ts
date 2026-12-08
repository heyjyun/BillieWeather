// Layout: from an engine's lines to visual rows in reading order, on every page.
//
// Engines differ in what a "line" is: PP-OCR returns one line per text segment (a table row is
// several lines), Apple Vision joins neighbouring cells into one line, and both return word boxes
// that are only estimates. Layout therefore works on segments, splits a segment only where its own
// content proves a cell boundary (an amount or a date at either end), removes residual skew, and
// groups segments into rows by their vertical centres. No template and no fixed positions.
import type { OcrLine, OcrPage, OcrResult } from "../universal/ocr";
import { amountReadings, dateReadings, type AmountContext } from "./lexical";
import type { FinPage, Segment, VisualRow } from "./ir";

/** Left and right edge of a segment in the de-skewed frame. */
export const leftOf = (segment: Segment): number => segment.cx - segment.width / 2;
export const rightOf = (segment: Segment): number => segment.cx + segment.width / 2;

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** A trailing or leading word run that is an amount or a date on its own: a cell the engine merged in. */
function peel(line: OcrLine, context: AmountContext): Array<{ text: string; x: number; width: number }> {
  const whole = [{ text: line.text, x: line.x, width: line.width }];
  const words = line.words.filter((word) => word.text.trim() !== "");
  if (words.length < 2 || words.map((word) => word.text).join(" ").replace(/\s+/g, " ") !== line.text.replace(/\s+/g, " ").trim()) return whole;
  const isAmount = (text: string) => /\d/.test(text) && /[.,]\d|[$€£¥₩₹円元]|\d{1,3}(?:[.,]\d{3})+/.test(text) && amountReadings(text, context).some((reading) => reading.cost === 0);
  const isDate = (text: string) => dateReadings(text, null).some((reading) => reading.cost === 0);
  // A line that is one number as a whole ("86 110,41" with a thousands blank) is not two cells.
  if (isAmount(line.text) && words.every((word) => /^[-+(−‒–]?[\d.,']+\)?[-−]?$|^[A-Z]{3}$|^[$€£¥₩円元]$|^(?:CR|DR)$/.test(word.text))) return whole;
  const span = (from: number, to: number) => {
    const part = words.slice(from, to);
    const right = Math.max(...part.map((word) => word.x + word.width));
    return { text: part.map((word) => word.text).join(" "), x: part[0].x, width: right - part[0].x };
  };
  let [start, end] = [0, words.length];
  const head: Array<{ text: string; x: number; width: number }> = [];
  const tail: Array<{ text: string; x: number; width: number }> = [];
  // Dates lead a row, amounts close it. A sign, currency code or CR/DR next to the number stays with it.
  for (const size of [3, 2, 1]) {
    if (end - start > size && isDate(span(start, start + size).text) && !isAmount(span(start, start + size).text)) {
      head.push(span(start, start + size));
      start += size;
      break;
    }
  }
  for (let guard = 0; guard < 4 && end - start > 1; guard += 1) {
    const size = [3, 2, 1].find((count) => end - start > count && isAmount(span(end - count, end).text)
      && (count === 1 || !isAmount(span(end - count + 1, end).text) || /^(?:[A-Z]{3}|[-+]|CR|DR|[$€£¥])$/i.test(words[end - count].text) || /^\d{1,3}$/.test(words[end - count].text)));
    if (!size) break;
    tail.unshift(span(end - size, end));
    end -= size;
  }
  if (head.length === 0 && tail.length === 0) return whole;
  return [...head, ...(end > start ? [span(start, end)] : []), ...tail];
}

/** Residual skew in radians, from the direction to each segment's nearest neighbour on its right. */
function residualSkew(lines: readonly OcrLine[]): number {
  if (lines.length < 6) return 0;
  const angles: number[] = [];
  for (const line of lines) {
    const [cx, cy] = [line.x + line.width / 2, line.y + line.height / 2];
    let best: { distance: number; angle: number } | null = null;
    for (const other of lines) {
      if (other === line) continue;
      const dx = other.x - (line.x + line.width);
      const dy = other.y + other.height / 2 - cy;
      const reach = other.x + other.width / 2 - cx;
      // Within a +-10 degree cone to the right, and far enough for the angle to mean something.
      if (dx < line.height || Math.abs(dy) > 0.18 * reach + 0.3 * line.height) continue;
      if (!best || dx < best.distance) best = { distance: dx, angle: Math.atan2(dy, reach) };
    }
    if (best) angles.push(best.angle);
  }
  if (angles.length >= 5) {
    const angle = median(angles);
    // Only a consistent tilt: half of the pairs within a degree of the median.
    const agreeing = angles.filter((value) => Math.abs(value - angle) < 0.0175).length;
    if (Math.abs(angle) > 0.003 && Math.abs(angle) <= Math.PI / 18 && agreeing * 2 >= angles.length) return angle;
    if (Math.abs(angle) <= 0.003 && agreeing * 4 >= angles.length * 3) return 0;
  }
  return profileSkew(lines);
}

/**
 * Skew from the projection profile: the angle at which the segment centres fall into the fewest, fullest rows. Used where
 * neighbours disagree (wrapped descriptions put a different row to the right of many segments). An angle is accepted only
 * when it sharpens the profile clearly over the page as read.
 */
function profileSkew(lines: readonly OcrLine[]): number {
  const bin = median(lines.map((line) => line.height)) * 0.5;
  if (!(bin > 0)) return 0;
  const points = lines.map((line) => [line.x + line.width / 2, line.y + line.height / 2] as const);
  const sharpness = (angle: number): number => {
    const tangent = Math.tan(angle);
    let total = 0;
    for (const offset of [0, 0.5]) {
      const counts = new Map<number, number>();
      for (const [x, y] of points) {
        const key = Math.floor((y - x * tangent) / bin + offset);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      for (const count of counts.values()) total += count * count;
    }
    return total;
  };
  const flat = sharpness(0);
  let best = { angle: 0, score: flat };
  const search = (from: number, to: number, step: number) => {
    for (let angle = from; angle <= to + 1e-9; angle += step) {
      const score = sharpness(angle);
      if (score > best.score) best = { angle, score };
    }
  };
  const degree = Math.PI / 180;
  search(-5 * degree, 5 * degree, 0.25 * degree);
  if (best.angle !== 0) search(best.angle - 0.25 * degree, best.angle + 0.25 * degree, 0.05 * degree);
  return best.score >= flat * 1.15 ? best.angle : 0;
}

export function layoutPage(page: OcrPage, engine: string, context: AmountContext, firstSegment: number, firstRow: number): FinPage {
  const skew = residualSkew(page.lines);
  const [cos, sin] = [Math.cos(-skew), Math.sin(-skew)];
  const [px, py] = [page.width / 2, page.height / 2];
  const segments: Segment[] = [];
  page.lines.forEach((line, index) => {
    if (line.text.trim() === "") return;
    for (const part of peel(line, context)) {
      const [x, y] = [part.x + part.width / 2 - px, line.y + line.height / 2 - py];
      segments.push({
        id: firstSegment + segments.length, page: page.page, line: index, text: part.text.trim(), confidence: line.confidence, engine,
        uncertainPage: page.orientationUncertain === true, x: part.x, y: line.y, width: part.width, height: line.height,
        cx: px + x * cos - y * sin, cy: py + x * sin + y * cos,
      });
    }
  });
  // Rows: a segment joins the row whose centre line passes through its middle half.
  const typical = median(segments.map((segment) => segment.height));
  const sorted = [...segments].sort((a, b) => a.cy - b.cy);
  const groups: Segment[][] = [];
  let centre = 0;
  for (const segment of sorted) {
    const current = groups[groups.length - 1];
    if (current && Math.abs(segment.cy - centre) <= 0.5 * Math.min(Math.max(segment.height, typical * 0.6), typical * 1.4)) {
      current.push(segment);
      centre = current.reduce((sum, item) => sum + item.cy, 0) / current.length;
    } else {
      groups.push([segment]);
      centre = segment.cy;
    }
  }
  const rows: VisualRow[] = groups.map((members, index) => {
    members.sort((a, b) => a.cx - a.width / 2 - (b.cx - b.width / 2));
    // A thousands blank the engine took for a cell gap ("85" "717,00"): one number again, as printed.
    const group: Segment[] = [];
    for (const segment of members) {
      const before = group[group.length - 1];
      const glyph = segment.width / Math.max(1, [...segment.text].length);
      if (before && /^[-+(]?\d{1,3}$/.test(before.text) && /^\d{3}(?:[ .,']\d{3})*(?:[.,]\d{1,3})?\)?$/.test(segment.text) && before.line !== segment.line
        && leftOf(segment) - rightOf(before) <= glyph * 1.6 && leftOf(segment) >= rightOf(before) - glyph * 0.5) {
        const right = rightOf(segment);
        const left = leftOf(before);
        group[group.length - 1] = {
          ...before, text: `${before.text} ${segment.text}`, width: right - left, height: Math.max(before.height, segment.height), cx: (left + right) / 2, cy: (before.cy + segment.cy) / 2,
          confidence: before.confidence === null || segment.confidence === null ? null : Math.min(before.confidence, segment.confidence),
        };
      } else if (before && /\d$/.test(before.text) && !/[.,]\d{1,2}$/.test(before.text) && /^[.,]\d{2}\)?$/.test(segment.text) && before.line !== segment.line
        && leftOf(segment) - rightOf(before) <= glyph * 1.6 && leftOf(segment) >= rightOf(before) - glyph * 0.5) {
        // A decimal tail the engine returned as its own cell ("$137" ".05").
        const right = rightOf(segment);
        const left = leftOf(before);
        group[group.length - 1] = {
          ...before, text: `${before.text}${segment.text}`, width: right - left, height: Math.max(before.height, segment.height), cx: (left + right) / 2, cy: (before.cy + segment.cy) / 2,
          confidence: before.confidence === null || segment.confidence === null ? null : Math.min(before.confidence, segment.confidence),
        };
      } else if (before && leftOf(segment) - rightOf(before) <= glyph * 2.5 && /^\d{2,4}$/.test(segment.text) && !dateReadings(before.text, null).some((reading) => reading.iso !== null)
        && dateReadings(`${before.text} ${segment.text}`, null).some((reading) => reading.iso !== null && reading.cost === 0)) {
        // A date whose year the engine returned as its own segment ("2 Jul" "2026").
        const [left, right] = [leftOf(before), rightOf(segment)];
        group[group.length - 1] = {
          ...before, text: `${before.text} ${segment.text}`, width: right - left, cx: (left + right) / 2,
          confidence: before.confidence === null || segment.confidence === null ? null : Math.min(before.confidence, segment.confidence),
        };
      } else group.push(segment);
    }
    return {
      id: firstRow + index, page: page.page, segments: group, top: Math.min(...group.map((item) => item.cy - item.height / 2)),
      bottom: Math.max(...group.map((item) => item.cy + item.height / 2)), text: group.map((item) => item.text).join(" "),
    };
  });
  return { page: page.page, width: page.width, height: page.height, rotation: page.rotation, skew, engine, rows };
}

/** Every page of a result as rows of segments. Pages keep their own engine when a unified result names one. */
export function layoutDocument(result: OcrResult, context: AmountContext): FinPage[] {
  const pages: FinPage[] = [];
  let [segments, rows] = [0, 0];
  for (const page of [...result.pages].sort((a, b) => a.page - b.page)) {
    const engine = (page as { engine?: unknown }).engine;
    const laid = layoutPage(page, typeof engine === "string" ? engine : result.engine.id, context, segments, rows);
    // Ids stay unique across pages even where cells were merged (fewer segments than ids handed out).
    segments = Math.max(segments + laid.rows.reduce((sum, row) => sum + row.segments.length, 0), ...laid.rows.flatMap((row) => row.segments.map((segment) => segment.id + 1)));
    rows += laid.rows.length;
    pages.push(laid);
  }
  return pages;
}


/** One-dimensional clusters: sorted values split where the gap exceeds `tolerance`. */
export function cluster1d<T>(items: readonly T[], value: (item: T) => number, tolerance: number): T[][] {
  const sorted = [...items].sort((a, b) => value(a) - value(b));
  const clusters: T[][] = [];
  for (const item of sorted) {
    const current = clusters[clusters.length - 1];
    if (current && value(item) - value(current[current.length - 1]) <= tolerance) current.push(item);
    else clusters.push([item]);
  }
  return clusters;
}

export { median };
