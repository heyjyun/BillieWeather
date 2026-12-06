// PP-OCRv6 text detection + recognition pipeline: everything between decoded pixels and text lines
// except the neural networks themselves. Pure TypeScript, no DOM, no ONNX Runtime import: the
// Worker (worker.ts) and the Node tests hand it an `OrtRuntime` and three sessions.
//
//   resize -> DB detection -> boxes (connected components, minimum-area rectangle, unclip)
//   -> bicubic rotated crops -> 0/180 line classifier -> CTC recognition -> greedy decode
//
// Ported from the benchmark spike (tools/ocr-bench/runners/onnx.ts), which reproduced the Python
// reference (RapidOCR 3.10.0) line for line on clean documents (tools/ocr-bench/RESULTS.md,
// section 4). Constants are RapidOCR's defaults except:
//   - detection long side is capped at DET_MAX_SIDE = 1536 (benchmark sweep: best amount and row
//     accuracy of all sizes, less memory than the 2000 default);
//   - crops are bicubic (OpenCV INTER_CUBIC, a = -0.75), as the reference does;
//   - a recognition batch is padded to at least REC_BASE_WIDTH = 240 px instead of RapidOCR's 320 (Stage F
//     Agent C, tools/ocr-bench/RESULTS.md §14): short crops (amounts, dates) were mostly padding; recognition
//     is ~75 % of a page and its cost grows with the padded width. 240 read every benchmark document
//     (121 + stress 25 + stressA 37) with no per-document loss; 160 and no floor lost decimal points on short
//     amount crops (`-554·35`, `-224-53`), so the floor stays well above that;
//   - page orientation and skew (orientation.ts, Stage F3): after detection and the 0/180 classifier,
//     a sideways, upside-down or tilted page is turned upright and detected again before anything is
//     recognised, so lines come back in the upright frame (OcrPage.rotation semantics). A line whose
//     classifier vote disagrees with its upright page is read both ways and the more confident
//     reading is kept.
//   - bent lines (orientation.ts decideFlattening, Stage F A5): when the line direction changes across
//     the upright page (camera perspective, curled receipt) and a smooth field explains it, columns are
//     shifted so the lines become horizontal and the page is detected again; otherwise it is uncertain.
//     When the long lines alone do not decide (a statement whose long lines are only descriptions on the
//     left), neighbouring boxes of one printed row (date, amounts, balance) measure the bend instead
//     (orientation.ts rowPairSamples, Stage F A2); rows that no smooth bend lines up make the page uncertain.
//   - blurred decimal points (amountRecovery.ts, Stage F A4): a line read as an amount with a hyphen
//     for its decimal point (`82,525-38`) is re-read on sharpened views of its crop; the reading is
//     replaced only when several views agree on the same text with just the hyphen turned into a
//     decimal separator, and the line keeps `recovery.original` and a confidence below the review line.
// Nothing here guesses text: a line is what the recogniser decoded, with its mean confidence.
import { decideFlattening, decideOrientation, FLATTEN_MIN_DEGREES, FLATTEN_REFINE_DEGREES, flattenImage, rotateImage, type OrientationDecision, type QuarterTurn } from "./orientation";
import { recoverDecimalPoints, suspiciousDecimalMarks, type RecoveryTrace } from "./amountRecovery";

export const DET_MIN_SIDE = 736;
export const DET_MAX_SIDE = 1536;
export const DET_THRESHOLD = 0.3;
export const DET_BOX_THRESHOLD = 0.5;
export const DET_UNCLIP_RATIO = 1.6;
export const DET_MAX_CANDIDATES = 1000;
export const REC_HEIGHT = 48;
export const REC_BASE_WIDTH = 240;
export const REC_BATCH = 6;
export const CLS_WIDTH = 192;
export const CLS_THRESHOLD = 0.9;
export const TEXT_SCORE = 0.5;
export const PIPELINE_VERSION = 5;

export type Point = [number, number];

/** Interleaved B, G, R floats in 0..255 (the channel order the models were trained with). */
export interface BgrImage { width: number; height: number; data: Float32Array }

export interface OrtTensorLike { data: ArrayLike<number>; dims: readonly number[] }
export interface OrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensorLike>>;
}
/** The one thing the pipeline needs from ONNX Runtime besides sessions: a float tensor constructor. */
export type TensorFactory = (data: Float32Array, dims: number[]) => unknown;

export interface PipelineLine {
  text: string;
  /** Mean probability of the decoded characters, 0..1. */
  confidence: number;
  /** Four corners in page pixels: top-left, top-right, bottom-right, bottom-left of the text line. */
  polygon: Point[];
  /**
   * Present when the text is a blurred-decimal recovery (amountRecovery.ts): `original` is what the
   * recogniser read first. The confidence of such a line is capped below the review line.
   */
  recovery?: RecoveryTrace;
}

export interface PipelineTiming { prepare: number; detect: number; boxes: number; classify: number; recognize: number; /** Present when the page was turned: the time spent turning it (its second detection is in detect/boxes/classify). */ orient?: number; /** Present when the page was flattened: the time spent warping it. */ flatten?: number; /** Present when lines were re-read for a blurred decimal point (amountRecovery.ts). */ recover?: number }

/** The frame the lines are in, and how it was obtained from the decoded image. */
export interface PipelinePage {
  lines: PipelineLine[];
  timing: PipelineTiming;
  /** Size of the upright frame (width and height are swapped after a quarter turn). */
  width: number;
  height: number;
  /** Clockwise quarter turn applied to make the page upright. */
  rotation: QuarterTurn;
  /** Clockwise tilt in degrees that was removed after the quarter turn (0 when none). */
  skew: number;
  /** The orientation decision: `uncertain` pages must be reviewed (also set when bent lines could not be flattened). */
  orientation: Pick<OrientationDecision, "confidence" | "uncertain">;
  /** Present when bent lines were flattened (orientation.ts, Stage F A5): the direction at the centre (c0) and its change top to bottom (cy) and left to right (cx) that were removed, degrees. */
  flatten?: { c0: number; cy: number; cx: number };
}

/** Thrown between stages when the caller's `shouldStop` turns true. */
export class PipelineStopped extends Error {
  constructor() { super("stopped"); this.name = "PipelineStopped"; }
}

// ------------------------------------------------------------------ pixels
/** RGBA bytes (canvas ImageData layout) to BGR floats; transparent pixels are composited over white. */
export function rgbaToBgr(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): BgrImage {
  const count = width * height;
  const data = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const alpha = rgba[i * 4 + 3] / 255;
    const white = 255 * (1 - alpha);
    data[i * 3] = rgba[i * 4 + 2] * alpha + white;
    data[i * 3 + 1] = rgba[i * 4 + 1] * alpha + white;
    data[i * 3 + 2] = rgba[i * 4] * alpha + white;
  }
  return { width, height, data };
}

/** Bilinear resize with OpenCV's INTER_LINEAR geometry (half-pixel centres, clamped edges). */
export function resizeBilinear(source: BgrImage, width: number, height: number): BgrImage {
  const out = new Float32Array(width * height * 3);
  const scaleX = source.width / width;
  const scaleY = source.height / height;
  for (let y = 0; y < height; y += 1) {
    let fy = (y + 0.5) * scaleY - 0.5;
    if (fy < 0) fy = 0;
    let y0 = Math.floor(fy);
    if (y0 > source.height - 1) y0 = source.height - 1;
    const y1 = Math.min(y0 + 1, source.height - 1);
    const wy = Math.min(1, fy - y0);
    for (let x = 0; x < width; x += 1) {
      let fx = (x + 0.5) * scaleX - 0.5;
      if (fx < 0) fx = 0;
      let x0 = Math.floor(fx);
      if (x0 > source.width - 1) x0 = source.width - 1;
      const x1 = Math.min(x0 + 1, source.width - 1);
      const wx = Math.min(1, fx - x0);
      const a = (y0 * source.width + x0) * 3;
      const b = (y0 * source.width + x1) * 3;
      const c = (y1 * source.width + x0) * 3;
      const d = (y1 * source.width + x1) * 3;
      const o = (y * width + x) * 3;
      for (let k = 0; k < 3; k += 1) {
        out[o + k] = (source.data[a + k] * (1 - wx) + source.data[b + k] * wx) * (1 - wy) + (source.data[c + k] * (1 - wx) + source.data[d + k] * wx) * wy;
      }
    }
  }
  return { width, height, data: out };
}

function round32(value: number): number { return Math.max(32, Math.round(value / 32) * 32); }

/**
 * Detection input size: small images are enlarged until the short side is DET_MIN_SIDE, then the
 * long side is capped at `maxSide`; both sides are rounded to a multiple of 32 (network stride).
 */
export function detectionSize(width: number, height: number, maxSide = DET_MAX_SIDE, minSide = DET_MIN_SIDE): { width: number; height: number } {
  let ratio = Math.min(width, height) < minSide ? minSide / Math.min(width, height) : 1;
  if (Math.max(width, height) * ratio > maxSide) ratio = maxSide / Math.max(width, height);
  return { width: round32(Math.trunc(width * ratio)), height: round32(Math.trunc(height * ratio)) };
}

/** Writes (x / 255 - 0.5) / 0.5 as CHW planes into `out` at `offset`; the plane is `planeWidth` wide (right-padded with zeros). */
export function normalizeInto(image: BgrImage, out: Float32Array, offset: number, planeWidth: number, planeHeight: number): void {
  const plane = planeWidth * planeHeight;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const s = (y * image.width + x) * 3;
      const d = y * planeWidth + x;
      out[offset + d] = image.data[s] / 127.5 - 1;
      out[offset + plane + d] = image.data[s + 1] / 127.5 - 1;
      out[offset + 2 * plane + d] = image.data[s + 2] / 127.5 - 1;
    }
  }
}

// ------------------------------------------------------------------ geometry
/** Convex hull (monotone chain), counter-clockwise in image coordinates, without the closing point. */
export function convexHull(points: Point[]): Point[] {
  const sorted = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Point[] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const point = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

export interface RotatedRect { cx: number; cy: number; ux: Point; uy: Point; width: number; height: number }

/** Minimum-area enclosing rectangle of a convex hull (rotating calipers over its edges). */
export function minAreaRect(hull: Point[]): RotatedRect {
  if (hull.length === 0) return { cx: 0, cy: 0, ux: [1, 0], uy: [0, 1], width: 0, height: 0 };
  if (hull.length === 1) return { cx: hull[0][0], cy: hull[0][1], ux: [1, 0], uy: [0, 1], width: 0, height: 0 };
  let best: RotatedRect & { area: number } = { area: Infinity, cx: 0, cy: 0, ux: [1, 0], uy: [0, 1], width: 0, height: 0 };
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length === 0) continue;
    const ux: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const uy: Point = [-ux[1], ux[0]];
    let minU = Infinity; let maxU = -Infinity; let minV = Infinity; let maxV = -Infinity;
    for (const p of hull) {
      const u = p[0] * ux[0] + p[1] * ux[1];
      const v = p[0] * uy[0] + p[1] * uy[1];
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < best.area) {
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      best = { area, cx: cu * ux[0] + cv * uy[0], cy: cu * ux[1] + cv * uy[1], ux, uy, width: maxU - minU, height: maxV - minV };
    }
  }
  return best;
}

/** Corners ordered top-left, top-right, bottom-right, bottom-left (by x, then by y within the left and right pairs). */
export function rectCorners(rect: RotatedRect, grow = 0): Point[] {
  const hw = rect.width / 2 + grow;
  const hh = rect.height / 2 + grow;
  const corners = ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as Point[])
    .map(([u, v]): Point => [rect.cx + u * rect.ux[0] + v * rect.uy[0], rect.cy + u * rect.ux[1] + v * rect.uy[1]]);
  corners.sort((a, b) => a[0] - b[0]);
  const [topLeft, bottomLeft] = corners[1][1] > corners[0][1] ? [corners[0], corners[1]] : [corners[1], corners[0]];
  const [topRight, bottomRight] = corners[3][1] > corners[2][1] ? [corners[2], corners[3]] : [corners[3], corners[2]];
  return [topLeft, topRight, bottomRight, bottomLeft];
}

function insideQuad(quad: Point[], x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const cross = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (Math.abs(cross) < 1e-9) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * DB post-processing: probability map (mapWidth × mapHeight) to text-line quadrilaterals in a
 * destWidth × destHeight image, in reading order (rows top to bottom, then left to right).
 */
export function boxesFromProbability(probability: ArrayLike<number>, mapWidth: number, mapHeight: number, destWidth: number, destHeight: number): Point[][] {
  const W = mapWidth;
  const H = mapHeight;
  const binary = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i += 1) binary[i] = probability[i] > DET_THRESHOLD ? 1 : 0;
  // 2x2 dilation (anchor at the bottom-right cell), as cv2.dilate with a 2x2 kernel
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      mask[i] = binary[i] | (x > 0 ? binary[i - 1] : 0) | (y > 0 ? binary[i - W] : 0) | (x > 0 && y > 0 ? binary[i - W - 1] : 0);
    }
  }
  const label = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  const boxes: Point[][] = [];
  let components = 0;
  for (let start = 0; start < W * H && components < DET_MAX_CANDIDATES; start += 1) {
    if (!mask[start] || label[start]) continue;
    components += 1;
    let top = 0;
    stack[top++] = start;
    label[start] = 1;
    const boundary: Point[] = [];
    while (top > 0) {
      const i = stack[--top];
      const x = i % W;
      const y = (i - x) / W;
      let edge = false;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) { edge = true; continue; }
          const j = ny * W + nx;
          if (!mask[j]) { if (!dx || !dy) edge = true; continue; }
          if (!label[j]) { label[j] = 1; stack[top++] = j; }
        }
      }
      if (edge) boundary.push([x, y]);
    }
    const rect = minAreaRect(convexHull(boundary));
    if (Math.min(rect.width, rect.height) < 3) continue;
    const quad = rectCorners(rect);
    const xs = quad.map((p) => p[0]);
    const ys = quad.map((p) => p[1]);
    const clampX = (v: number) => Math.max(0, Math.min(W - 1, v));
    const clampY = (v: number) => Math.max(0, Math.min(H - 1, v));
    const x0 = clampX(Math.floor(Math.min(...xs))); const x1 = clampX(Math.ceil(Math.max(...xs)));
    const y0 = clampY(Math.floor(Math.min(...ys))); const y1 = clampY(Math.ceil(Math.max(...ys)));
    const integerQuad = quad.map(([a, b]): Point => [Math.trunc(a), Math.trunc(b)]);
    let sum = 0;
    let count = 0;
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        if (insideQuad(integerQuad, x, y)) { sum += probability[y * W + x]; count += 1; }
      }
    }
    if (count === 0 || sum / count < DET_BOX_THRESHOLD) continue;
    // Unclip: offsetting a rectangle by d = area * ratio / perimeter grows its bounding rectangle by d on every side.
    const distance = (rect.width * rect.height * DET_UNCLIP_RATIO) / (2 * (rect.width + rect.height));
    if (Math.min(rect.width, rect.height) + 2 * distance < 5) continue;
    const box = rectCorners(rect, distance).map(([a, b]): Point => [
      Math.min(destWidth, Math.max(0, Math.round((a / W) * destWidth))),
      Math.min(destHeight, Math.max(0, Math.round((b / H) * destHeight))),
    ]);
    if (Math.trunc(Math.hypot(box[0][0] - box[1][0], box[0][1] - box[1][1])) <= 3 || Math.trunc(Math.hypot(box[0][0] - box[3][0], box[0][1] - box[3][1])) <= 3) continue;
    boxes.push(box);
  }
  return sortBoxes(boxes);
}

/** Reading order: by top-left y; boxes whose tops are within 10 px of the previous one share a row and go left to right. */
export function sortBoxes(boxes: Point[][]): Point[][] {
  const byTop = boxes.map((box, index) => ({ box, index })).sort((a, b) => a.box[0][1] - b.box[0][1] || a.index - b.index);
  let row = 0;
  const rows = byTop.map((item, i) => {
    if (i > 0 && item.box[0][1] - byTop[i - 1].box[0][1] >= 10) row += 1;
    return row;
  });
  return byTop.map((item, i) => ({ ...item, row: rows[i], order: i }))
    .sort((a, b) => a.row - b.row || a.box[0][0] - b.box[0][0] || a.order - b.order)
    .map((item) => item.box);
}

function cubicWeights(t: number, out: Float64Array): void {
  const a = -0.75; // OpenCV INTER_CUBIC
  out[0] = ((a * (t + 1) - 5 * a) * (t + 1) + 8 * a) * (t + 1) - 4 * a;
  out[1] = ((a + 2) * t - (a + 3)) * t * t + 1;
  out[2] = ((a + 2) * (1 - t) - (a + 3)) * (1 - t) * (1 - t) + 1;
  out[3] = 1 - out[0] - out[1] - out[2];
}

/**
 * The text line inside `quad`, straightened (bicubic, replicated border). A crop at least 1.5 times
 * taller than wide is vertical text and is turned a quarter counter-clockwise, as the reference does.
 */
export function cropQuad(image: BgrImage, quad: Point[]): BgrImage {
  const width = Math.max(1, Math.trunc(Math.max(Math.hypot(quad[0][0] - quad[1][0], quad[0][1] - quad[1][1]), Math.hypot(quad[2][0] - quad[3][0], quad[2][1] - quad[3][1]))));
  const height = Math.max(1, Math.trunc(Math.max(Math.hypot(quad[0][0] - quad[3][0], quad[0][1] - quad[3][1]), Math.hypot(quad[1][0] - quad[2][0], quad[1][1] - quad[2][1]))));
  const out = new Float32Array(width * height * 3);
  const ex: Point = [(quad[1][0] - quad[0][0]) / width, (quad[1][1] - quad[0][1]) / width];
  const ey: Point = [(quad[3][0] - quad[0][0]) / height, (quad[3][1] - quad[0][1]) / height];
  const wx = new Float64Array(4);
  const wy = new Float64Array(4);
  const maxX = image.width - 1;
  const maxY = image.height - 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sx = quad[0][0] + x * ex[0] + y * ey[0];
      const sy = quad[0][1] + x * ex[1] + y * ey[1];
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      cubicWeights(sx - ix, wx);
      cubicWeights(sy - iy, wy);
      let b = 0; let g = 0; let r = 0;
      for (let j = 0; j < 4; j += 1) {
        const py = Math.min(maxY, Math.max(0, iy - 1 + j));
        for (let i = 0; i < 4; i += 1) {
          const px = Math.min(maxX, Math.max(0, ix - 1 + i));
          const w = wx[i] * wy[j];
          const s = (py * image.width + px) * 3;
          b += image.data[s] * w; g += image.data[s + 1] * w; r += image.data[s + 2] * w;
        }
      }
      const o = (y * width + x) * 3;
      out[o] = Math.min(255, Math.max(0, b)); out[o + 1] = Math.min(255, Math.max(0, g)); out[o + 2] = Math.min(255, Math.max(0, r));
    }
  }
  const crop: BgrImage = { width, height, data: out };
  return height / width >= 1.5 ? rotateQuarterCounterClockwise(crop) : crop;
}

export function rotateQuarterCounterClockwise(image: BgrImage): BgrImage {
  const out = new Float32Array(image.data.length);
  const width = image.height;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const s = (y * image.width + x) * 3;
      const d = ((image.width - 1 - x) * width + y) * 3;
      out[d] = image.data[s]; out[d + 1] = image.data[s + 1]; out[d + 2] = image.data[s + 2];
    }
  }
  return { width, height: image.width, data: out };
}

export function rotateHalf(image: BgrImage): BgrImage {
  const out = new Float32Array(image.data.length);
  const count = image.width * image.height;
  for (let i = 0; i < count; i += 1) {
    const j = count - 1 - i;
    out[j * 3] = image.data[i * 3]; out[j * 3 + 1] = image.data[i * 3 + 1]; out[j * 3 + 2] = image.data[i * 3 + 2];
  }
  return { width: image.width, height: image.height, data: out };
}

// ------------------------------------------------------------------ recognition
/** Model dictionary file (one character per line) to the CTC alphabet: blank first, space last. */
export function ctcAlphabet(dictionary: string): string[] {
  return ["", ...dictionary.replace(/\r/g, "").split("\n"), " "];
}

/** Greedy CTC decoding of one sequence: collapse repeats, drop blanks; confidence is the mean kept probability. */
export function ctcDecode(probabilities: ArrayLike<number>, offset: number, steps: number, classes: number, alphabet: readonly string[]): { text: string; confidence: number } {
  let text = "";
  let sum = 0;
  let kept = 0;
  let previous = -1;
  for (let step = 0; step < steps; step += 1) {
    const base = offset + step * classes;
    let best = 0;
    let bestProbability = -Infinity;
    for (let c = 0; c < classes; c += 1) {
      const p = probabilities[base + c];
      if (p > bestProbability) { bestProbability = p; best = c; }
    }
    if (best !== 0 && best !== previous) {
      text += alphabet[best] ?? "";
      sum += bestProbability;
      kept += 1;
    }
    previous = best;
  }
  return { text, confidence: kept === 0 ? 0 : Math.min(1, Math.max(0, sum / kept)) };
}

export interface PipelineModels { detector: OrtSessionLike; classifier: OrtSessionLike; recognizer: OrtSessionLike; alphabet: readonly string[] }

export interface PipelineOptions {
  /** Detection long-side cap. Default DET_MAX_SIDE. */
  maxSide?: number;
  /** Checked between stages and between recognition batches; true stops the page with PipelineStopped. */
  shouldStop?: () => boolean;
  now?: () => number;
  /** Page orientation and deskew (default true). */
  orient?: boolean;
  /** Flattening of bent lines (perspective, curl), default true; only with `orient`. */
  flatten?: boolean;
  /** Blurred decimal point recovery (default true): amount-shaped readings like `82,525-38` are re-read on sharpened crops. */
  recover?: boolean;
}

interface DetectedPass { image: BgrImage; quads: Point[][]; crops: BgrImage[]; p180: number[] }

async function detectPass(image: BgrImage, models: PipelineModels, tensor: TensorFactory, maxSide: number, check: () => void, now: () => number, timing: PipelineTiming): Promise<DetectedPass> {
  const t0 = now();
  const size = detectionSize(image.width, image.height, maxSide);
  const resized = size.width === image.width && size.height === image.height ? image : resizeBilinear(image, size.width, size.height);
  const input = new Float32Array(3 * size.width * size.height);
  normalizeInto(resized, input, 0, size.width, size.height);
  check();
  const t1 = now();
  const detected = await models.detector.run({ [models.detector.inputNames[0]]: tensor(input, [1, 3, size.height, size.width]) });
  const map = detected[models.detector.outputNames[0]];
  check();
  const t2 = now();
  // Boxes are mapped straight to the original pixels; crops are taken from the original image.
  const quads = boxesFromProbability(map.data, map.dims[3], map.dims[2], image.width, image.height);
  const crops = quads.map((quad) => cropQuad(image, quad));
  check();
  const t3 = now();
  const p180 = await classify(crops, models.classifier, tensor, check);
  const t4 = now();
  timing.prepare += t1 - t0; timing.detect += t2 - t1; timing.boxes += t3 - t2; timing.classify += t4 - t3;
  return { image, quads, crops, p180 };
}

/** One page: decoded pixels in, text lines out (in the upright frame). */
export async function recognizePage(image: BgrImage, models: PipelineModels, tensor: TensorFactory, options: PipelineOptions = {}): Promise<PipelinePage> {
  const now = options.now ?? (() => performance.now());
  const check = () => { if (options.shouldStop?.()) throw new PipelineStopped(); };
  const maxSide = options.maxSide ?? DET_MAX_SIDE;
  const timing: PipelineTiming = { prepare: 0, detect: 0, boxes: 0, classify: 0, recognize: 0 };
  let pass = await detectPass(image, models, tensor, maxSide, check, now, timing);
  let rotation: QuarterTurn = 0;
  let skew = 0;
  let orientation: PipelinePage["orientation"] = { confidence: 1, uncertain: false };
  if (options.orient !== false && pass.quads.length > 0) {
    const t0 = now();
    const decision = decideOrientation(pass.quads, pass.p180);
    orientation = { confidence: decision.confidence, uncertain: decision.uncertain };
    // An uncertain decision is not acted on: the page stays as decoded and is flagged for review instead of guessed.
    if (!decision.uncertain && (decision.rotation !== 0 || decision.skew !== 0)) {
      rotation = decision.rotation;
      skew = decision.skew;
      // One resampling: the quarter turn and the tilt correction together (exact when there is no tilt).
      const upright = rotateImage(image, rotation - skew);
      check();
      timing.orient = now() - t0;
      pass = await detectPass(upright, models, tensor, maxSide, check, now, timing);
      // The turned page must now look upright; if it does not, the turn is reported as uncertain.
      const after = decideOrientation(pass.quads, pass.p180);
      if (after.rotation !== 0 || after.uncertain) orientation = { confidence: Math.min(decision.confidence, after.confidence), uncertain: true };
    }
  }
  // Bent lines (camera perspective, curled paper): the upright page is flattened once and detected again;
  // lines that bend in a way the fit cannot explain, or still bend afterwards, make the page uncertain.
  let flatten: PipelinePage["flatten"];
  if (options.orient !== false && options.flatten !== false && !orientation.uncertain && pass.quads.length > 0) {
    const flat = decideFlattening(pass.quads, pass.image.width, pass.image.height);
    // A bow extrapolated beyond the long lines is not acted on (measured: flattening it lost rows), only reviewed.
    if (flat.uncertain || (flat.apply && flat.extrapolated)) orientation = { ...orientation, uncertain: true };
    else if (flat.apply) {
      // The field is fitted again on the flattened page; a remaining variation is added to the first one
      // and the decoded page is warped once more from the unflattened image (one resampling each time).
      const base = pass.image;
      let field = { c0: flat.c0, cy: flat.cy, cx: flat.cx };
      for (let round = 0; round < 2; round += 1) {
        const t0 = now();
        const flattened = flattenImage(base, field.cy, field.cx, field.c0);
        check();
        timing.flatten = (timing.flatten ?? 0) + now() - t0;
        pass = await detectPass(flattened, models, tensor, maxSide, check, now, timing);
        flatten = { ...field };
        const after = decideFlattening(pass.quads, pass.image.width, pass.image.height, FLATTEN_REFINE_DEGREES);
        if (after.uncertain) { orientation = { ...orientation, uncertain: true }; break; }
        if (!after.apply) break; // flat
        if (round === 1) {
          // Still bending after the refinement: a small rest is accepted, a large one is not trusted.
          if (Math.max(Math.abs(after.cy), Math.abs(after.cx)) >= FLATTEN_MIN_DEGREES) orientation = { ...orientation, uncertain: true };
          break;
        }
        field = { c0: field.c0 + after.c0, cy: field.cy + after.cy, cx: field.cx + after.cx };
      }
    }
  }
  const t5 = now();
  // Lines the classifier turned on a page that is upright are read both ways (the more confident reading
  // wins): one stained or damaged line must not be read upside down when the page around it is upright.
  const crops = pass.crops.map((crop, index) => (pass.p180[index] > CLS_THRESHOLD ? rotateHalf(crop) : crop));
  const dissenters = options.orient === false ? [] : pass.p180.map((p, index) => (p > CLS_THRESHOLD ? index : -1)).filter((index) => index >= 0);
  const decoded = await read([...crops, ...dissenters.map((index) => pass.crops[index])], models.recognizer, models.alphabet, tensor, check);
  const chosen = crops.slice();
  dissenters.forEach((index, k) => {
    const unturned = decoded[crops.length + k];
    if (unturned.confidence > decoded[index].confidence) { decoded[index] = unturned; chosen[index] = pass.crops[index]; }
  });
  timing.recognize += now() - t5;
  // Blurred decimal points: only lines read as an amount with a hyphen for its decimal point are re-read,
  // a recovery needs agreeing sharpened views, and a recovered line stays below the review line.
  const lines: PipelineLine[] = pass.quads.map((polygon, index) => ({ text: decoded[index].text, confidence: decoded[index].confidence, polygon }));
  const readings = lines.map((line) => (line.confidence >= TEXT_SCORE ? line : { text: "", confidence: 0 }));
  if (options.recover !== false && readings.some((reading) => suspiciousDecimalMarks(reading.text).length > 0)) {
    const t6 = now();
    const found = await recoverDecimalPoints(readings, chosen, (views) => read(views, models.recognizer, models.alphabet, tensor, check));
    found.forEach((reading, index) => { if (reading) lines[index] = { ...lines[index], ...reading }; });
    timing.recover = now() - t6;
  }
  return { lines: lines.filter((line) => line.text.trim() !== "" && line.confidence >= TEXT_SCORE), timing, width: pass.image.width, height: pass.image.height, rotation, skew, orientation, ...(flatten ? { flatten } : {}) };
}

function byAspect(crops: BgrImage[]): number[] {
  return crops.map((crop, index) => [crop.width / crop.height, index] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, index]) => index);
}

/** Per crop, the classifier's probability that the crop is upside down (crops are not changed). */
async function classify(crops: BgrImage[], session: OrtSessionLike, tensor: TensorFactory, check: () => void): Promise<number[]> {
  const order = byAspect(crops);
  const out: number[] = new Array(crops.length).fill(0);
  const plane = 3 * REC_HEIGHT * CLS_WIDTH;
  for (let start = 0; start < order.length; start += REC_BATCH) {
    check();
    const ids = order.slice(start, start + REC_BATCH);
    const data = new Float32Array(ids.length * plane);
    ids.forEach((id, k) => {
      const crop = crops[id];
      const width = Math.min(CLS_WIDTH, Math.ceil(REC_HEIGHT * (crop.width / crop.height)));
      normalizeInto(resizeBilinear(crop, width, REC_HEIGHT), data, k * plane, CLS_WIDTH, REC_HEIGHT);
    });
    const result = await session.run({ [session.inputNames[0]]: tensor(data, [ids.length, 3, REC_HEIGHT, CLS_WIDTH]) });
    const scores = result[session.outputNames[0]].data;
    // A crop is turned when "180" wins and exceeds the threshold (as before); the probability is kept for the page vote.
    ids.forEach((id, k) => { out[id] = scores[k * 2 + 1] > scores[k * 2] ? scores[k * 2 + 1] : 1 - scores[k * 2]; });
  }
  return out;
}

/** Recognises crops (batched by aspect ratio); results come back in the order of `crops`. */
export async function read(crops: BgrImage[], session: OrtSessionLike, alphabet: readonly string[], tensor: TensorFactory, check: () => void = () => {}): Promise<Array<{ text: string; confidence: number }>> {
  const order = byAspect(crops);
  const out: Array<{ text: string; confidence: number }> = new Array(crops.length);
  for (let start = 0; start < order.length; start += REC_BATCH) {
    check();
    const ids = order.slice(start, start + REC_BATCH);
    const widest = Math.max(REC_BASE_WIDTH / REC_HEIGHT, ...ids.map((id) => crops[id].width / crops[id].height));
    const width = Math.trunc(REC_HEIGHT * widest);
    const plane = 3 * REC_HEIGHT * width;
    const data = new Float32Array(ids.length * plane);
    ids.forEach((id, k) => {
      const crop = crops[id];
      const resizedWidth = Math.min(width, Math.ceil(REC_HEIGHT * (crop.width / crop.height)));
      normalizeInto(resizeBilinear(crop, resizedWidth, REC_HEIGHT), data, k * plane, width, REC_HEIGHT);
    });
    const result = await session.run({ [session.inputNames[0]]: tensor(data, [ids.length, 3, REC_HEIGHT, width]) });
    const output = result[session.outputNames[0]];
    const steps = output.dims[1];
    const classes = output.dims[2];
    ids.forEach((id, k) => { out[id] = ctcDecode(output.data, k * steps * classes, steps, classes, alphabet); });
  }
  return out;
}
