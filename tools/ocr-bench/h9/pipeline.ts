// H9 benchmark pipeline. The pre/post-processing helpers below are copied unchanged from runners/onnx.ts
// (resize bounds -> DB boxes -> rotated crops -> 0/180 classifier -> CTC greedy decode). Only the class at the
// end differs: configurable runtime and session options, configurable recognition batch size, per-run timing,
// and cooperative cancellation checks. Lab code, not product code.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode, type Rgba } from "../runners/image";

const HERE = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const MODELS = join(HERE, "models");
export const WEB_DIST = `${join(HERE, "node_modules/onnxruntime-web/dist")}/`;
export const CONFIGS: Record<string, [string, string]> = {
  small: ["PP-OCRv6_det_small", "PP-OCRv6_rec_small"],
  tiny: ["PP-OCRv6_det_tiny", "PP-OCRv6_rec_tiny"],
};
const CLS = "ch_ppocr_mobile_v2.0_cls_mobile";

interface Session { run(feeds: Record<string, unknown>, options?: Record<string, unknown>): Promise<Record<string, { data: Float32Array; dims: readonly number[] }>>; release?(): Promise<void>; inputNames: readonly string[]; outputNames: readonly string[] }

// ------------------------------------------------------------------ images (BGR float planes)
interface Bgr { w: number; h: number; c: Float32Array } // interleaved BGR, 0..255

function toBgr(img: Rgba): Bgr {
  const n = img.width * img.height;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    const a = img.data[i * 4 + 3] / 255;
    // transparent pixels over white, like RapidOCR's LoadImage for RGBA
    c[i * 3] = img.data[i * 4 + 2] * a + 255 * (1 - a);
    c[i * 3 + 1] = img.data[i * 4 + 1] * a + 255 * (1 - a);
    c[i * 3 + 2] = img.data[i * 4] * a + 255 * (1 - a);
  }
  return { w: img.width, h: img.height, c };
}

/** cv2.resize INTER_LINEAR semantics (half-pixel centres, edge clamp). */
function resize(src: Bgr, w: number, h: number): Bgr {
  const out = new Float32Array(w * h * 3);
  const sx = src.w / w; const sy = src.h / h;
  for (let y = 0; y < h; y += 1) {
    let fy = (y + 0.5) * sy - 0.5; if (fy < 0) fy = 0;
    let y0 = Math.floor(fy); if (y0 > src.h - 1) y0 = src.h - 1;
    const y1 = Math.min(y0 + 1, src.h - 1); const wy = Math.min(1, fy - y0);
    for (let x = 0; x < w; x += 1) {
      let fx = (x + 0.5) * sx - 0.5; if (fx < 0) fx = 0;
      let x0 = Math.floor(fx); if (x0 > src.w - 1) x0 = src.w - 1;
      const x1 = Math.min(x0 + 1, src.w - 1); const wx = Math.min(1, fx - x0);
      const a = (y0 * src.w + x0) * 3; const b = (y0 * src.w + x1) * 3; const c = (y1 * src.w + x0) * 3; const d = (y1 * src.w + x1) * 3;
      const o = (y * w + x) * 3;
      for (let k = 0; k < 3; k += 1) {
        out[o + k] = (src.c[a + k] * (1 - wx) + src.c[b + k] * wx) * (1 - wy) + (src.c[c + k] * (1 - wx) + src.c[d + k] * wx) * wy;
      }
    }
  }
  return { w, h, c: out };
}

function round32(v: number): number { return Math.round(v / 32) * 32; }

/** NCHW float tensor data, (x/255 - 0.5)/0.5, written into `out` at batch offset, padded width `W`. */
function normInto(img: Bgr, out: Float32Array, offset: number, W: number, H: number): void {
  const plane = W * H;
  for (let y = 0; y < img.h; y += 1) for (let x = 0; x < img.w; x += 1) {
    const s = (y * img.w + x) * 3; const d = y * W + x;
    out[offset + d] = img.c[s] / 127.5 - 1;
    out[offset + plane + d] = img.c[s + 1] / 127.5 - 1;
    out[offset + 2 * plane + d] = img.c[s + 2] / 127.5 - 1;
  }
}

// ------------------------------------------------------------------ geometry
type Pt = [number, number];

function hull(points: Pt[]): Pt[] {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Pt[] = []; const upper: Pt[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i -= 1) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Minimum-area rectangle (rotating calipers over hull edges): centre, axis unit vectors, half sizes. */
function minAreaRect(h: Pt[]): { cx: number; cy: number; ux: Pt; uy: Pt; w: number; hgt: number } {
  if (h.length === 1) return { cx: h[0][0], cy: h[0][1], ux: [1, 0], uy: [0, 1], w: 0, hgt: 0 };
  let best = { area: Infinity, cx: 0, cy: 0, ux: [1, 0] as Pt, uy: [0, 1] as Pt, w: 0, hgt: 0 };
  for (let i = 0; i < h.length; i += 1) {
    const a = h[i]; const b = h[(i + 1) % h.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len === 0) continue;
    const ux: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len]; const uy: Pt = [-ux[1], ux[0]];
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of h) { const u = p[0] * ux[0] + p[1] * ux[1]; const v = p[0] * uy[0] + p[1] * uy[1]; if (u < minU) minU = u; if (u > maxU) maxU = u; if (v < minV) minV = v; if (v > maxV) maxV = v; }
    const area = (maxU - minU) * (maxV - minV);
    if (area < best.area) {
      const cu = (minU + maxU) / 2; const cv = (minV + maxV) / 2;
      best = { area, cx: cu * ux[0] + cv * uy[0], cy: cu * ux[1] + cv * uy[1], ux, uy, w: maxU - minU, hgt: maxV - minV };
    }
  }
  return best;
}

function corners(r: { cx: number; cy: number; ux: Pt; uy: Pt; w: number; hgt: number }, grow = 0): Pt[] {
  const hw = r.w / 2 + grow; const hh = r.hgt / 2 + grow;
  const pts: Pt[] = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([u, v]) => [r.cx + u * r.ux[0] + v * r.uy[0], r.cy + u * r.ux[1] + v * r.uy[1]]);
  // RapidOCR get_mini_boxes ordering: by x, then top/bottom within the left and right pairs
  pts.sort((a, b) => a[0] - b[0]);
  const [l1, l2] = pts[1][1] > pts[0][1] ? [pts[0], pts[1]] : [pts[1], pts[0]];
  const [r1, r2] = pts[3][1] > pts[2][1] ? [pts[2], pts[3]] : [pts[3], pts[2]];
  return [l1, r1, r2, l2];
}

function insideQuad(q: Pt[], x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = q[i]; const b = q[(i + 1) % 4];
    const c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (Math.abs(c) < 1e-9) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s; else if (s !== sign) return false;
  }
  return true;
}

// ------------------------------------------------------------------ detection post-processing
function dbBoxes(prob: Float32Array, W: number, H: number, destW: number, destH: number): Pt[][] {
  const bin = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i += 1) bin[i] = prob[i] > 0.3 ? 1 : 0;
  const mask = new Uint8Array(W * H); // 2x2 dilation, anchor (1,1): max of (x-1..x, y-1..y)
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const i = y * W + x;
    mask[i] = bin[i] | (x > 0 ? bin[i - 1] : 0) | (y > 0 ? bin[i - W] : 0) | (x > 0 && y > 0 ? bin[i - W - 1] : 0);
  }
  const label = new Int32Array(W * H);
  const stack = new Int32Array(W * H);
  let next = 0;
  const boxes: Pt[][] = [];
  for (let start = 0; start < W * H && next < 1000; start += 1) {
    if (!mask[start] || label[start]) continue;
    next += 1;
    let sp = 0; stack[sp++] = start; label[start] = next;
    const boundary: Pt[] = [];
    while (sp > 0) {
      const i = stack[--sp]; const x = i % W; const y = (i - x) / W;
      let edge = false;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nx = x + dx; const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) { edge = true; continue; }
        const j = ny * W + nx;
        if (!mask[j]) { if (!dx || !dy) edge = true; continue; }
        if (!label[j]) { label[j] = next; stack[sp++] = j; }
      }
      if (edge) boundary.push([x, y]);
    }
    const rect = minAreaRect(hull(boundary));
    if (Math.min(rect.w, rect.hgt) < 3) continue;
    const q = corners(rect);
    // box_score_fast: mean probability inside the rectangle (integer pixel grid)
    const xs = q.map((p) => p[0]); const ys = q.map((p) => p[1]);
    const x0 = Math.max(0, Math.min(W - 1, Math.floor(Math.min(...xs)))); const x1 = Math.max(0, Math.min(W - 1, Math.ceil(Math.max(...xs))));
    const y0 = Math.max(0, Math.min(H - 1, Math.floor(Math.min(...ys)))); const y1 = Math.max(0, Math.min(H - 1, Math.ceil(Math.max(...ys))));
    const qi = q.map(([a, b]) => [Math.trunc(a), Math.trunc(b)] as Pt);
    let sum = 0; let n = 0;
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) if (insideQuad(qi, x, y)) { sum += prob[y * W + x]; n += 1; }
    const score = n ? sum / n : 0;
    if (score < 0.5) continue;
    // unclip: offset distance = area * 1.6 / perimeter; for a rectangle the result's min-area rect grows by d per side
    const d = (rect.w * rect.hgt * 1.6) / (2 * (rect.w + rect.hgt));
    const grown = { ...rect, w: rect.w + 2 * d, hgt: rect.hgt + 2 * d };
    if (Math.min(grown.w, grown.hgt) < 5) continue;
    const box = corners(grown).map(([a, b]) => [Math.min(destW, Math.max(0, Math.round((a / W) * destW))), Math.min(destH, Math.max(0, Math.round((b / H) * destH)))] as Pt);
    if (Math.trunc(Math.hypot(box[0][0] - box[1][0], box[0][1] - box[1][1])) <= 3 || Math.trunc(Math.hypot(box[0][0] - box[3][0], box[0][1] - box[3][1])) <= 3) continue;
    boxes.push(box);
  }
  // sorted_boxes: by top-left y, then lines (dy >= 10), then x
  boxes.sort((a, b) => a[0][1] - b[0][1]);
  let line = 0; const ids = boxes.map((b, i) => { if (i > 0 && b[0][1] - boxes[i - 1][0][1] >= 10) line += 1; return line; });
  return boxes.map((b, i) => ({ b, id: ids[i], i })).sort((p, q) => p.id - q.id || p.b[0][0] - q.b[0][0] || p.i - q.i).map((p) => p.b);
}

/** get_rotate_crop_image with an affine map of the rectangle (bilinear, replicated border). */
function crop(img: Bgr, q: Pt[]): Bgr {
  const w = Math.max(1, Math.trunc(Math.max(Math.hypot(q[0][0] - q[1][0], q[0][1] - q[1][1]), Math.hypot(q[2][0] - q[3][0], q[2][1] - q[3][1]))));
  const h = Math.max(1, Math.trunc(Math.max(Math.hypot(q[0][0] - q[3][0], q[0][1] - q[3][1]), Math.hypot(q[1][0] - q[2][0], q[1][1] - q[2][1]))));
  const out = new Float32Array(w * h * 3);
  const ex: Pt = [(q[1][0] - q[0][0]) / w, (q[1][1] - q[0][1]) / w];
  const ey: Pt = [(q[3][0] - q[0][0]) / h, (q[3][1] - q[0][1]) / h];
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const sx = Math.min(img.w - 1, Math.max(0, q[0][0] + x * ex[0] + y * ey[0]));
    const sy = Math.min(img.h - 1, Math.max(0, q[0][1] + x * ex[1] + y * ey[1]));
    const x0 = Math.floor(sx); const y0 = Math.floor(sy); const x1 = Math.min(x0 + 1, img.w - 1); const y1 = Math.min(y0 + 1, img.h - 1);
    const wx = sx - x0; const wy = sy - y0;
    const a = (y0 * img.w + x0) * 3; const b = (y0 * img.w + x1) * 3; const c = (y1 * img.w + x0) * 3; const d = (y1 * img.w + x1) * 3;
    const o = (y * w + x) * 3;
    for (let k = 0; k < 3; k += 1) out[o + k] = (img.c[a + k] * (1 - wx) + img.c[b + k] * wx) * (1 - wy) + (img.c[c + k] * (1 - wx) + img.c[d + k] * wx) * wy;
  }
  let res: Bgr = { w, h, c: out };
  if (h / w >= 1.5) res = rot90ccw(res);
  return res;
}

function rot90ccw(img: Bgr): Bgr { // np.rot90
  const out = new Float32Array(img.c.length);
  const W = img.h; const H = img.w;
  for (let y = 0; y < img.h; y += 1) for (let x = 0; x < img.w; x += 1) {
    const s = (y * img.w + x) * 3; const d = ((img.w - 1 - x) * W + y) * 3;
    out[d] = img.c[s]; out[d + 1] = img.c[s + 1]; out[d + 2] = img.c[s + 2];
  }
  return { w: W, h: H, c: out };
}

function rot180(img: Bgr): Bgr {
  const out = new Float32Array(img.c.length); const n = img.w * img.h;
  for (let i = 0; i < n; i += 1) { const j = n - 1 - i; out[j * 3] = img.c[i * 3]; out[j * 3 + 1] = img.c[i * 3 + 1]; out[j * 3 + 2] = img.c[i * 3 + 2]; }
  return { w: img.w, h: img.h, c: out };
}

// ------------------------------------------------------------------ pipeline (H9 variant)
export interface ArmSpec {
  name: string;
  backend: "wasm" | "node";
  config: "small" | "tiny";
  threads?: number;          // node: intraOpNumThreads
  inter?: number;            // node: interOpNumThreads (default 1)
  opt?: string;              // graphOptimizationLevel (default "all")
  mode?: "sequential" | "parallel";
  arena?: boolean;           // enableCpuMemArena (default: ORT default = true; the lab runner used false)
  memPattern?: boolean;
  ep?: unknown[];            // executionProviders override for all three models, e.g. ["coreml"]
  epByModel?: { det?: unknown[]; cls?: unknown[]; rec?: unknown[] }; // per-model override (wins over ep)
  batch?: number;            // recognition batch size (default 6, the shipped value)
  verbose?: boolean;         // ORT verbose logging (stderr)
}
export interface Cancel { aborted: boolean }
export class Cancelled extends Error { constructor() { super("cancelled"); } }

export async function loadOrt(backend: "wasm" | "node"): Promise<any> {
  if (backend === "node") return import("onnxruntime-node");
  const ort: any = await import(join(WEB_DIST, "ort.wasm.min.mjs")); // the shipped "extern wasm" build
  ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false; ort.env.wasm.wasmPaths = WEB_DIST; ort.env.logLevel = "error";
  return ort;
}

export function sessionOptions(a: ArmSpec, model?: "det" | "cls" | "rec"): Record<string, unknown> {
  if (a.backend === "wasm") return { executionProviders: ["wasm"], graphOptimizationLevel: "all" }; // exactly ortRuntime.ts
  const o: Record<string, unknown> = {
    executionProviders: (model && a.epByModel?.[model]) ?? a.ep ?? ["cpu"], intraOpNumThreads: a.threads ?? 1, interOpNumThreads: a.inter ?? 1,
    graphOptimizationLevel: a.opt ?? "all",
  };
  if (a.mode) o.executionMode = a.mode;
  if (a.arena !== undefined) o.enableCpuMemArena = a.arena;
  if (a.memPattern !== undefined) o.enableMemPattern = a.memPattern;
  if (a.verbose) { o.logSeverityLevel = 0; o.logVerbosityLevel = 1; }
  return o;
}

export class PpOcr {
  createMs: Record<string, number> = {};
  runs: Array<[string, number]> = []; // every session.run: [stage, ms] for the last recognize()
  tap?: (stage: string, data: Float32Array, dims: number[]) => void; // lab hook: sees every model input (used to export tensors for the CoreML probe)
  private constructor(public spec: ArmSpec, private ort: any, private det: Session, private cls: Session, private rec: Session, private chars: string[]) {}

  static async create(spec: ArmSpec, ortModule?: any): Promise<PpOcr> {
    const ort = ortModule ?? await loadOrt(spec.backend);
    if (spec.verbose && spec.backend === "node") ort.env.logLevel = "verbose";
    const [detName, recName] = CONFIGS[spec.config];
    const ms: Record<string, number> = {};
    const load = async (kind: string, name: string) => {
      const bytes = new Uint8Array(readFileSync(join(MODELS, `${name}.onnx`)));
      const t = performance.now();
      const s = await ort.InferenceSession.create(bytes, sessionOptions(spec, kind as "det")) as Session;
      ms[kind] = performance.now() - t;
      return s;
    };
    const det = await load("det", detName); const cls = await load("cls", CLS); const rec = await load("rec", recName);
    const chars = ["blank", ...readFileSync(join(MODELS, `${recName}.dict.txt`), "utf8").split("\n"), " "];
    const p = new PpOcr(spec, ort, det, cls, rec, chars);
    p.createMs = ms;
    return p;
  }

  async release(): Promise<void> { for (const s of [this.det, this.cls, this.rec]) await s.release?.(); }

  private tensor(data: Float32Array, dims: number[]) { return new this.ort.Tensor("float32", data, dims); }
  private async run(stage: string, s: Session, feeds: Record<string, unknown>) {
    if (this.tap) { const f = Object.values(feeds)[0] as { data: Float32Array; dims: number[] }; this.tap(stage, f.data, f.dims); }
    const t = performance.now();
    const out = await s.run(feeds);
    this.runs.push([stage, performance.now() - t]);
    return out;
  }

  async recognize(bytes: Uint8Array, cancel?: Cancel): Promise<{ width: number; height: number; lines: Array<{ text: string; box: Pt[]; conf: number }>; timing: Record<string, number> }> {
    const check = () => { if (cancel?.aborted) throw new Cancelled(); };
    this.runs = [];
    const t0 = performance.now();
    const rgba = decode(bytes);
    const ori = toBgr(rgba);
    let img = ori; let rw = 1; let rh = 1;
    if (Math.max(ori.w, ori.h) > 2000) {
      const r = 2000 / Math.max(ori.w, ori.h);
      const w = round32(Math.trunc(ori.w * r)); const h = round32(Math.trunc(ori.h * r));
      img = resize(ori, w, h); rw = ori.w / w; rh = ori.h / h;
    }
    if (Math.min(img.w, img.h) < 30) {
      const r = 30 / Math.min(img.w, img.h);
      const w = round32(Math.trunc(img.w * r)); const h = round32(Math.trunc(img.h * r));
      const before = img; img = resize(img, w, h); rw = (ori.w / before.w) * (before.w / w); rh = (ori.h / before.h) * (before.h / h);
    }
    const r = Math.min(img.w, img.h) < 736 ? 736 / Math.min(img.w, img.h) : 1;
    const dw = round32(Math.trunc(img.w * r)); const dh = round32(Math.trunc(img.h * r));
    const detImg = dw === img.w && dh === img.h ? img : resize(img, dw, dh);
    const detIn = new Float32Array(3 * dw * dh);
    normInto(detImg, detIn, 0, dw, dh);
    const t1 = performance.now();
    check();
    const detOut = await this.run("det", this.det, { [this.det.inputNames[0]]: this.tensor(detIn, [1, 3, dh, dw]) });
    const prob = detOut[this.det.outputNames[0]];
    const t2 = performance.now();
    check();
    const boxes = dbBoxes(prob.data as Float32Array, prob.dims[3], prob.dims[2], img.w, img.h);
    let crops = boxes.map((q) => crop(img, q));
    const t3 = performance.now();
    crops = await this.classify(crops, check);
    const t4 = performance.now();
    const texts = await this.read(crops, this.spec.batch ?? 6, check);
    const t5 = performance.now();
    const lines = boxes.map((q, i) => ({ text: texts[i][0], conf: texts[i][1], box: q.map(([x, y]) => [Math.min(ori.w, Math.max(0, x * rw)), Math.min(ori.h, Math.max(0, y * rh))] as Pt) }))
      .filter((l) => l.text.trim() !== "" && l.conf >= 0.5);
    return { width: ori.w, height: ori.h, lines, timing: { pre: t1 - t0, det: t2 - t1, post: t3 - t2, cls: t4 - t3, rec: t5 - t4 } };
  }

  private async classify(crops: Bgr[], check: () => void): Promise<Bgr[]> {
    const order = crops.map((c, i) => [c.w / c.h, i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const out = crops.slice();
    for (let s = 0; s < order.length; s += 6) {
      check();
      const ids = order.slice(s, s + 6);
      const data = new Float32Array(ids.length * 3 * 48 * 192);
      ids.forEach((id, k) => {
        const c = crops[id]; const rw = Math.min(192, Math.ceil(48 * (c.w / c.h)));
        normInto(resize(c, rw, 48), data, k * 3 * 48 * 192, 192, 48);
      });
      const res = await this.run("cls", this.cls, { [this.cls.inputNames[0]]: this.tensor(data, [ids.length, 3, 48, 192]) });
      const p = res[this.cls.outputNames[0]].data as Float32Array;
      ids.forEach((id, k) => { if (p[k * 2 + 1] > p[k * 2] && p[k * 2 + 1] > 0.9) out[id] = rot180(crops[id]); });
    }
    return out;
  }

  private async read(crops: Bgr[], batch: number, check: () => void): Promise<Array<[string, number]>> {
    const order = crops.map((c, i) => [c.w / c.h, i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const out: Array<[string, number]> = new Array(crops.length);
    for (let s = 0; s < order.length; s += batch) {
      check();
      const ids = order.slice(s, s + batch);
      const maxRatio = Math.max(320 / 48, ...ids.map((id) => crops[id].w / crops[id].h));
      const W = Math.trunc(48 * maxRatio);
      const data = new Float32Array(ids.length * 3 * 48 * W);
      ids.forEach((id, k) => {
        const c = crops[id]; const rw = Math.min(W, Math.ceil(48 * (c.w / c.h)));
        normInto(resize(c, rw, 48), data, k * 3 * 48 * W, W, 48);
      });
      const res = await this.run("rec", this.rec, { [this.rec.inputNames[0]]: this.tensor(data, [ids.length, 3, 48, W]) });
      const t = res[this.rec.outputNames[0]]; const [, T, C] = t.dims as number[]; const p = t.data as Float32Array;
      ids.forEach((id, k) => {
        let text = ""; const confs: number[] = []; let prev = -1;
        for (let step = 0; step < T; step += 1) {
          let best = 0; let bp = -Infinity; const base = (k * T + step) * C;
          for (let c = 0; c < C; c += 1) if (p[base + c] > bp) { bp = p[base + c]; best = c; }
          if (best !== 0 && best !== prev) { text += this.chars[best] ?? ""; confs.push(Math.round(bp * 1e5) / 1e5); }
          prev = best;
        }
        out[id] = [text, confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : 0];
      });
    }
    return out;
  }
}
