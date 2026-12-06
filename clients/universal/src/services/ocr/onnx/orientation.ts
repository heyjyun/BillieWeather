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

// ------------------------------------------------------------------ flattening (Stage F A5)
// A camera photo of a page held at an angle (perspective) or a curled receipt bends the text lines:
// their direction changes across the page (top to bottom for a page turned sideways in front of the
// camera, left to right for a bowed page). One global deskew cannot straighten them, and rows then mix.
// The line boxes already measure the direction field: a weighted least-squares fit
//   angle = c0 + cy * v + cx * u      (u, v: line centre, -0.5..0.5 across the page)
// gives how much it varies. When it varies by FLATTEN_MIN_DEGREES or more, the variation is
// significant (FLATTEN_MIN_T standard errors: few or clustered lines are not evidence) and the fit
// explains the lines (residual below FLATTEN_MAX_RESIDUAL), every column is shifted vertically so the lines become
// horizontal: out(x, y) = in(x, y + d(x, y)) with d the integral of tan(angle - c0) along x. Columns stay
// columns. When the variation is large but the fit does not explain it, the page is reported uncertain.

/** Angle variation across the page (degrees, either direction) from which a page is flattened. */
export const FLATTEN_MIN_DEGREES = 2;
/** The fit must explain the lines this well (weighted RMS degrees), otherwise the page is uncertain. */
export const FLATTEN_MAX_RESIDUAL = 0.6;
/**
 * A bow (left-to-right variation) is extrapolated from the long lines; when they cover less than this
 * share of the page's text width (a statement whose long lines are all descriptions on the left), the
 * shape of the right-hand side is a guess: the page is not flattened, it is reported uncertain.
 */
export const FLATTEN_MIN_COVERAGE = 0.7;
/** After one flattening, a remaining variation of this many degrees (significant) is refined once more. */
export const FLATTEN_REFINE_DEGREES = 1;
/** Long lines needed for a flattening decision. */
export const FLATTEN_MIN_LINES = 6;
/** A variation counts only when it is this many standard errors away from zero (clean pages: below 3; bent: 4.4 to 34). */
export const FLATTEN_MIN_T = 4;

export interface FlatteningDecision {
  /** Mean direction of the lines at the page centre (degrees); removed together with the variation. */
  c0: number;
  /** Degrees of line direction change from the top to the bottom (cy) and from the left to the right (cx) of the page. */
  cy: number;
  cx: number;
  /** Weighted RMS of the fit, degrees. */
  residual: number;
  /** True: the page should be flattened with (cy, cx). */
  apply: boolean;
  /** True: the lines bend by a lot but not in a way the fit explains; the page must be reviewed. */
  uncertain: boolean;
  /** True: a bow fitted from long lines that cover too little of the text width (FLATTEN_MIN_COVERAGE): do not flatten, review. */
  extrapolated: boolean;
  lines: number;
  /** True: decided with row pairs (rowPairSamples) because the long lines alone did not decide. */
  rows?: boolean;
}

function solve3(m: number[][], b: number[]): number[] | null {
  const a = m.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < 3; c += 1) {
    let pivot = c;
    for (let r = c + 1; r < 3; r += 1) if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r;
    if (Math.abs(a[pivot][c]) < 1e-9) return null;
    [a[c], a[pivot]] = [a[pivot], a[c]];
    for (let r = 0; r < 3; r += 1) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k < 4; k += 1) a[r][k] -= f * a[c][k];
    }
  }
  return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
}

/** One measurement of the line direction field: angle (degrees) at (u, v), weight, and the x span it covers (pixels). */
interface DirectionSample { u: number; v: number; angle: number; weight: number; x0: number; x1: number }

interface FieldFit { c: number[]; residual: number; cy: number; cx: number }

/** Weighted least squares angle = c0 + cy * v + cx * u; cy / cx are kept only when significant (FLATTEN_MIN_T). */
function fitField(samples: readonly DirectionSample[]): FieldFit | null {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  for (const s of samples) {
    const row = [1, s.v, s.u];
    for (let i = 0; i < 3; i += 1) { b[i] += s.weight * row[i] * s.angle; for (let j = 0; j < 3; j += 1) m[i][j] += s.weight * row[i] * row[j]; }
  }
  const c = solve3(m, b);
  if (!c) return null;
  let sum = 0; let weight = 0;
  for (const s of samples) { const r = s.angle - (c[0] + c[1] * s.v + c[2] * s.u); sum += s.weight * r * r; weight += s.weight; }
  const residual = Math.sqrt(sum / weight);
  // Standard errors of the coefficients: sigma^2 * diag((A' W A)^-1).
  const sigma2 = sum / Math.max(1, samples.length - 3);
  const se = [1, 2].map((k) => { const column = solve3(m, [0, 1, 2].map((i) => (i === k ? 1 : 0))); return column ? Math.sqrt(Math.max(0, sigma2 * column[k])) : Infinity; });
  const significant = (value: number, error: number) => Math.abs(value) >= FLATTEN_MIN_T * Math.max(error, 1e-6);
  return { c, residual, cy: significant(c[1], se[0]) ? c[1] : 0, cx: significant(c[2], se[1]) ? c[2] : 0 };
}

// Row pairs (Stage F A2). On a statement the long lines are often only the descriptions, all in one band on the
// left, so they cannot show how a curled page bends across its width. The rows can: the date, the amount
// columns and the balance of one printed row sit at one height, so two neighbouring boxes of the same row
// measure the line direction between their centres. A box is paired with its nearest right neighbour of a
// similar height that overlaps it vertically by at least half; such pairs are only a fallback when the long
// lines alone do not decide (see decideFlattening), and a fit they cannot explain makes the page uncertain.
/** Row pairs need this much vertical overlap (share of the thinner box). */
export const ROW_PAIR_MIN_OVERLAP = 0.5;
/** Row pairs need boxes of similar thickness (thinner / thicker). */
export const ROW_PAIR_MIN_HEIGHT_RATIO = 0.7;
/** Row pairs need centres at least this many box thicknesses apart (short baselines are noise). */
export const ROW_PAIR_MIN_SPAN = 3;
/** Row pairs need a gap below this share of the page width. */
export const ROW_PAIR_MAX_GAP = 0.4;
/** Samples further than this from the first row-pair fit (degrees, or 2.5 residuals) are dropped once; more than this weight share dropped: uncertain. */
export const ROW_PAIR_OUTLIER_DEGREES = 1.5;
export const ROW_PAIR_MAX_OUTLIER_SHARE = 0.25;

export function rowPairSamples(quads: readonly (readonly Point[])[], width: number, height: number): DirectionSample[] {
  const boxes = quads.map((quad) => {
    const ys = quad.map((p) => p[1]);
    const xs = quad.map((p) => p[0]);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), cx: xs.reduce((s, x) => s + x, 0) / 4, cy: ys.reduce((s, y) => s + y, 0) / 4, h: lineGeometry(quad).thickness };
  }).filter((box) => box.h > 0);
  const samples: DirectionSample[] = [];
  for (const a of boxes) {
    let best: (typeof boxes)[number] | null = null;
    for (const b of boxes) {
      if (b === a || b.x0 < a.x1 - 0.25 * a.h || b.x0 - a.x1 > ROW_PAIR_MAX_GAP * width) continue;
      if (Math.min(a.h, b.h) < ROW_PAIR_MIN_HEIGHT_RATIO * Math.max(a.h, b.h)) continue;
      const overlap = Math.min(a.cy + a.h / 2, b.cy + b.h / 2) - Math.max(a.cy - a.h / 2, b.cy - b.h / 2);
      if (overlap < ROW_PAIR_MIN_OVERLAP * Math.min(a.h, b.h)) continue;
      if (!best || b.x0 < best.x0) best = b;
    }
    if (!best) continue;
    const dx = best.cx - a.cx;
    if (dx < ROW_PAIR_MIN_SPAN * Math.max(a.h, best.h)) continue;
    samples.push({ u: (a.cx + best.cx) / 2 / width - 0.5, v: (a.cy + best.cy) / 2 / height - 0.5, angle: (Math.atan2(best.cy - a.cy, dx) * 180) / Math.PI, weight: dx, x0: a.cx, x1: best.cx });
  }
  return samples;
}

/** Measures how the direction of the (roughly horizontal) long lines changes across an upright page. */
export function decideFlattening(quads: readonly (readonly Point[])[], width: number, height: number, minDegrees = FLATTEN_MIN_DEGREES): FlatteningDecision {
  const lines = quads.map((quad) => ({ ...lineGeometry(quad), u: quad.reduce((s, p) => s + p[0], 0) / 4 / width - 0.5, v: quad.reduce((s, p) => s + p[1], 0) / 4 / height - 0.5,
    x0: Math.min(...quad.map((p) => p[0])), x1: Math.max(...quad.map((p) => p[0])) }))
    .filter((line) => line.thickness > 0 && line.length >= SKEW_MIN_ASPECT * line.thickness && Math.abs(line.angle) <= 45);
  const none: FlatteningDecision = { c0: 0, cy: 0, cx: 0, residual: 0, apply: false, uncertain: false, extrapolated: false, lines: lines.length };
  if (lines.length < FLATTEN_MIN_LINES) return none;
  // Weights = line length / mean length.
  const meanLength = lines.reduce((sum, line) => sum + line.length, 0) / lines.length;
  const longSamples: DirectionSample[] = lines.map((line) => ({ u: line.u, v: line.v, angle: line.angle, weight: line.length / meanLength, x0: line.x0, x1: line.x1 }));
  const fit = fitField(longSamples);
  const xs = (quad: readonly Point[]) => quad.map((p) => p[0]);
  const textLeft = Math.min(...quads.flatMap(xs)); const textRight = Math.max(...quads.flatMap(xs));
  const coverage = (samples: readonly DirectionSample[]) => (Math.max(...samples.map((s) => s.x1)) - Math.min(...samples.map((s) => s.x0))) / Math.max(1, textRight - textLeft);
  let primary = none;
  if (fit) {
    const { c, residual, cy, cx } = fit;
    const bent = Math.max(Math.abs(cy), Math.abs(cx)) >= minDegrees;
    const fits = residual <= FLATTEN_MAX_RESIDUAL;
    const extrapolated = bent && cx !== 0 && coverage(longSamples) < FLATTEN_MIN_COVERAGE;
    primary = bent ? { c0: c[0], cy, cx, residual, apply: fits, uncertain: !fits, extrapolated, lines: lines.length } : { ...none, c0: c[0], cy, cx, residual };
  }
  if (primary.apply && !primary.extrapolated) return primary;
  if (primary.uncertain) return primary;
  // The long lines do not decide (no bend, or a bow they cover too little of): add the row pairs.
  const pairs = rowPairSamples(quads, width, height);
  if (pairs.length < FLATTEN_MIN_LINES) return primary;
  const pairScale = meanLength;
  let samples = [...longSamples, ...pairs.map((s) => ({ ...s, weight: s.weight / pairScale }))];
  const first = fitField(samples);
  if (!first) return primary;
  const limit = Math.max(ROW_PAIR_OUTLIER_DEGREES, 2.5 * first.residual);
  const total = samples.reduce((sum, s) => sum + s.weight, 0);
  const kept = samples.filter((s) => Math.abs(s.angle - (first.c[0] + first.c[1] * s.v + first.c[2] * s.u)) <= limit);
  const dropped = 1 - kept.reduce((sum, s) => sum + s.weight, 0) / total;
  samples = kept;
  const rows = samples.length >= FLATTEN_MIN_LINES ? fitField(samples) : null;
  if (!rows) return primary;
  const rowsBent = Math.max(Math.abs(rows.cy), Math.abs(rows.cx)) >= minDegrees;
  if (!rowsBent) return primary;
  const rowsFit = rows.residual <= FLATTEN_MAX_RESIDUAL && dropped <= ROW_PAIR_MAX_OUTLIER_SHARE;
  const rowsExtrapolated = rows.cx !== 0 && coverage(samples) < FLATTEN_MIN_COVERAGE;
  return { c0: rows.c[0], cy: rows.cy, cx: rows.cx, residual: rows.residual, apply: rowsFit, uncertain: !rowsFit, extrapolated: rowsExtrapolated, lines: samples.length, rows: true };
}

/**
 * Shifts every column so that lines whose direction follows angle = c0 + cy * v + cx * u (degrees)
 * become horizontal: out(x, y) = in(x, y + d(x, y)), d = W * integral from the centre of tan(angle) du.
 * Bilinear, uncovered pixels white, same size.
 */
export function flattenImage(image: BgrImage, cy: number, cx: number, c0 = 0): BgrImage {
  const { width: W, height: H, data } = image;
  const out = new Float32Array(data.length).fill(255);
  const ry = (cy * Math.PI) / 180;
  const rx = (cx * Math.PI) / 180;
  const r0 = (c0 * Math.PI) / 180;
  for (let x = 0; x < W; x += 1) {
    const u = (x + 0.5) / W - 0.5;
    for (let y = 0; y < H; y += 1) {
      const v = (y + 0.5) / H - 0.5;
      // integral of (ry * v + rx * s) ds from 0 to u, small-angle form (tan is within 0.3 % below 5 degrees)
      const sy = y + W * (r0 * u + ry * v * u + (rx * u * u) / 2);
      if (sy < -0.5 || sy > H - 0.5) continue;
      const y0 = Math.max(0, Math.min(H - 1, Math.floor(sy)));
      const y1 = Math.min(H - 1, y0 + 1);
      const f = Math.max(0, Math.min(1, sy - y0));
      const a = (y0 * W + x) * 3; const b = (y1 * W + x) * 3; const o = (y * W + x) * 3;
      out[o] = data[a] * (1 - f) + data[b] * f; out[o + 1] = data[a + 1] * (1 - f) + data[b + 1] * f; out[o + 2] = data[a + 2] * (1 - f) + data[b + 2] * f;
    }
  }
  return { width: W, height: H, data: out };
}
