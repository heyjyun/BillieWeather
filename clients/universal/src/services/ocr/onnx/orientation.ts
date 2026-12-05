// Page orientation and skew for the PP-OCRv6 pipeline, from evidence the pipeline already has:
// the geometry of the detected text-line boxes and the 0/180 line classifier's votes. No extra model.
//
//   - Quarter turns: on a sideways page the text lines are tall boxes. The pipeline turns a tall crop a
//     quarter counter-clockwise before classifying it, so the classifier's 0/180 vote on those crops
//     tells a page turned clockwise (votes "upright") from one turned counter-clockwise (votes "180").
//     On a page with wide lines, a majority of "180" votes means the page is upside down.
//   - Skew: the median angle of the long text lines against their axis.
//
// The decision is evidence, not a guess: `uncertain` is set when the votes or the line directions
// disagree, and the engine then flags the page for review (onnxEngine.ts). Nothing here changes text.
import type { BgrImage, Point } from "./pipeline";

export type QuarterTurn = 0 | 90 | 180 | 270;

/** Lines at least this many times longer than thick take part (single characters and specks do not). */
export const ORIENT_MIN_ASPECT = 2.5;
/** Clear classifier votes needed in the deciding group before a page is turned. */
export const ORIENT_MIN_VOTES = 3;
/** Share of the deciding group's clear votes that must agree; below it the page is reported uncertain. */
export const ORIENT_MIN_AGREEMENT = 0.75;
/** A classifier vote counts as clear at this probability (the classifier's own threshold). */
export const ORIENT_VOTE_PROBABILITY = 0.9;
/** Skew below this is left alone (scans are often 0.5 degrees off and read perfectly). */
export const DESKEW_MIN_DEGREES = 1;
/** Larger angles are not skew; they are left to the quarter-turn decision. */
export const DESKEW_MAX_DEGREES = 20;
/** Long lines (length / thickness) used for the skew estimate. */
export const SKEW_MIN_ASPECT = 4;

export interface LineGeometry {
  length: number;
  thickness: number;
  /** Direction of the long axis in degrees, image coordinates (y down), in (-90, 90]. */
  angle: number;
}

export function lineGeometry(quad: readonly Point[]): LineGeometry {
  const a: Point = [quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]];
  const b: Point = [quad[3][0] - quad[0][0], quad[3][1] - quad[0][1]];
  const la = Math.hypot(a[0], a[1]);
  const lb = Math.hypot(b[0], b[1]);
  const long = la >= lb ? a : b;
  let angle = (Math.atan2(long[1], long[0]) * 180) / Math.PI;
  if (angle <= -90) angle += 180;
  if (angle > 90) angle -= 180;
  return { length: Math.max(la, lb), thickness: Math.min(la, lb), angle };
}

export interface OrientationDecision {
  /** Clockwise quarter turn that makes the page upright. */
  rotation: QuarterTurn;
  /** Remaining tilt of the lines in degrees (positive = clockwise); the correction turns it back. */
  skew: number;
  /** Share of agreeing clear votes in the deciding group, 0..1 (1 when nothing disagreed). */
  confidence: number;
  /** True when the evidence conflicts: the pipeline then does not turn the page, and the page must be reviewed. */
  uncertain: boolean;
  /** Lines and votes behind the decision (numbers only, for diagnostics and tests). */
  evidence: { horizontal: number; vertical: number; upright: number; flipped: number; skewLines: number };
}

/**
 * Decides the page's orientation from its line boxes and, per box, the classifier's probability that
 * the (already straightened) crop is upside down. `p180[i]` belongs to `quads[i]`.
 */
export function decideOrientation(quads: readonly (readonly Point[])[], p180: readonly number[]): OrientationDecision {
  const lines = quads.map((quad, index) => ({ ...lineGeometry(quad), p: p180[index] ?? 0.5 }))
    .filter((line) => line.thickness > 0 && line.length >= ORIENT_MIN_ASPECT * line.thickness);
  const vertical = lines.filter((line) => Math.abs(line.angle) > 45);
  const horizontal = lines.filter((line) => Math.abs(line.angle) <= 45);
  const sideways = vertical.length >= ORIENT_MIN_VOTES && vertical.length > 2 * horizontal.length;
  const group = sideways ? vertical : horizontal;
  const flipped = group.filter((line) => line.p >= ORIENT_VOTE_PROBABILITY).length;
  const upright = group.filter((line) => line.p <= 1 - ORIENT_VOTE_PROBABILITY).length;
  const clear = flipped + upright;
  const mostlyFlipped = clear >= ORIENT_MIN_VOTES && flipped > upright;
  let rotation: QuarterTurn = 0;
  // A tall crop is turned counter-clockwise before classification: "upright" means the page was turned
  // clockwise (undo with 270), "flipped" means it was turned counter-clockwise (undo with 90).
  if (sideways) rotation = mostlyFlipped ? 90 : 270;
  else if (mostlyFlipped) rotation = 180;
  const confidence = clear === 0 ? 1 : Math.max(flipped, upright) / clear;
  // Mixed directions (a real table of rotated headers aside) or split votes: report, do not trust.
  const mixed = vertical.length >= ORIENT_MIN_VOTES && horizontal.length >= ORIENT_MIN_VOTES
    && Math.min(vertical.length, horizontal.length) / Math.max(vertical.length, horizontal.length) > 0.5;
  const split = clear >= 2 && confidence < ORIENT_MIN_AGREEMENT;
  const weakTurn = rotation !== 0 && clear < ORIENT_MIN_VOTES;
  // Skew of the long lines against their own axis (vertical lines measured against 90 degrees).
  const tilts = group.filter((line) => line.length >= SKEW_MIN_ASPECT * line.thickness)
    .map((line) => (sideways ? (line.angle > 0 ? line.angle - 90 : line.angle + 90) : line.angle))
    .sort((x, y) => x - y);
  let skew = 0;
  if (tilts.length >= ORIENT_MIN_VOTES) {
    const median = tilts[Math.floor(tilts.length / 2)];
    if (Math.abs(median) >= DESKEW_MIN_DEGREES && Math.abs(median) <= DESKEW_MAX_DEGREES) skew = median;
  }
  return {
    rotation, skew, confidence, uncertain: mixed || split || weakTurn,
    evidence: { horizontal: horizontal.length, vertical: vertical.length, upright, flipped, skewLines: tilts.length },
  };
}

/**
 * The page turned clockwise by `degrees` on a canvas large enough to hold it, uncovered corners white.
 * Exact quarter turns move pixels; any other angle is sampled bilinearly.
 */
export function rotateImage(image: BgrImage, degrees: number): BgrImage {
  const turn = ((degrees % 360) + 360) % 360;
  if (turn === 0) return image;
  const { width: W, height: H, data } = image;
  if (turn === 90 || turn === 180 || turn === 270) {
    const width = turn === 180 ? W : H;
    const height = turn === 180 ? H : W;
    const out = new Float32Array(data.length);
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const [dx, dy] = turn === 90 ? [H - 1 - y, x] : turn === 180 ? [W - 1 - x, H - 1 - y] : [y, W - 1 - x];
        const s = (y * W + x) * 3;
        const d = (dy * width + dx) * 3;
        out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2];
      }
    }
    return { width, height, data: out };
  }
  const radians = (turn * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const width = Math.ceil(Math.abs(W * cos) + Math.abs(H * sin));
  const height = Math.ceil(Math.abs(W * sin) + Math.abs(H * cos));
  const out = new Float32Array(width * height * 3).fill(255);
  const [scx, scy] = [W / 2, H / 2];
  const [dcx, dcy] = [width / 2, height / 2];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // inverse map: source = R(-angle) * (dest - destCentre) + sourceCentre (pixel centres)
      const u = x + 0.5 - dcx;
      const v = y + 0.5 - dcy;
      const sx = u * cos + v * sin + scx - 0.5;
      const sy = -u * sin + v * cos + scy - 0.5;
      if (sx < -0.5 || sy < -0.5 || sx > W - 0.5 || sy > H - 0.5) continue;
      const x0 = Math.max(0, Math.min(W - 1, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(H - 1, Math.floor(sy)));
      const x1 = Math.min(W - 1, x0 + 1);
      const y1 = Math.min(H - 1, y0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fy = Math.max(0, Math.min(1, sy - y0));
      const a = (y0 * W + x0) * 3; const b = (y0 * W + x1) * 3; const c = (y1 * W + x0) * 3; const e = (y1 * W + x1) * 3;
      const o = (y * width + x) * 3;
      for (let k = 0; k < 3; k += 1) {
        out[o + k] = (data[a + k] * (1 - fx) + data[b + k] * fx) * (1 - fy) + (data[c + k] * (1 - fx) + data[e + k] * fx) * fy;
      }
    }
  }
  return { width, height, data: out };
}
