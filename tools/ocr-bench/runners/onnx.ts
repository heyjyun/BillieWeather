// No-Python PP-OCR pipeline: the same ONNX models RapidOCR uses, run with onnxruntime-node (native
// ONNX Runtime, the library Rust `ort` links) or onnxruntime-web (WebAssembly, what a WebView runs),
// with pre/post-processing written here in plain TypeScript (no OpenCV):
//   resize bounds -> DB text detection -> boxes (connected components + minimum-area rectangle +
//   unclip) -> rotated crops -> 0/180 classifier -> CTC recognition -> greedy decode.
// It follows RapidOCR 3.10.0's steps and constants (rapidocr/main.py, ch_ppocr_det/utils.py,
// ch_ppocr_cls/main.py, ch_ppocr_rec/main.py). Known differences, kept on purpose because they
// are what a dependency-free port does: connected components instead of cv2.findContours (inner
// hole contours are ignored), bilinear instead of bicubic crops, rectangle unclip computed
// analytically instead of pyclipper, no vertical padding for extreme aspect ratios.
//
//   node onnx/onnx-runner.mjs <jobs.json> --backend node|wasm --config v6small|v6tiny|v5mobile|v5korean [--threads 4]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode, type Rgba } from "./image";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const MODELS = join(HERE, "models");
const CONFIGS: Record<string, [string, string]> = {
  v6small: ["PP-OCRv6_det_small", "PP-OCRv6_rec_small"],
  v6tiny: ["PP-OCRv6_det_tiny", "PP-OCRv6_rec_tiny"],
  v5mobile: ["ch_PP-OCRv5_det_mobile", "ch_PP-OCRv5_rec_mobile"],
  v5korean: ["ch_PP-OCRv5_det_mobile", "korean_PP-OCRv5_rec_mobile"],
};
const CLS = "ch_ppocr_mobile_v2.0_cls_mobile";

type Ort = typeof import("onnxruntime-node");
interface Session { run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array; dims: readonly number[] }>>; inputNames: readonly string[]; outputNames: readonly string[] }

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

// ------------------------------------------------------------------ pipeline
export class PpOcr {
  private constructor(private ort: Ort, private det: Session, private cls: Session, private rec: Session, private chars: string[]) {}

  static async create(backend: "node" | "wasm", config: string, threads: number): Promise<PpOcr> {
    let ort: Ort;
    if (backend === "node") {
      ort = await import("onnxruntime-node");
    } else {
      ort = (await import("onnxruntime-web")) as unknown as Ort;
      const env = (ort as unknown as { env: { wasm: { numThreads: number; wasmPaths: string; simd?: boolean } } }).env;
      env.wasm.numThreads = threads;
      env.wasm.wasmPaths = `${join(HERE, "node_modules/onnxruntime-web/dist")}/`; // local files only, never a CDN
    }
    const [detName, recName] = CONFIGS[config];
    const opts = backend === "node"
      ? { executionProviders: ["cpu"], intraOpNumThreads: threads, interOpNumThreads: 1, enableCpuMemArena: false, graphOptimizationLevel: "all" }
      : { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
    const load = (name: string) => (ort.InferenceSession.create(new Uint8Array(readFileSync(join(MODELS, `${name}.onnx`))), opts as never) as unknown as Promise<Session>);
    const [det, cls, rec] = await Promise.all([load(detName), load(CLS), load(recName)]);
    const chars = ["blank", ...readFileSync(join(MODELS, `${recName}.dict.txt`), "utf8").split("\n"), " "];
    return new PpOcr(ort, det, cls, rec, chars);
  }

  private tensor(data: Float32Array, dims: number[]) { return new this.ort.Tensor("float32", data, dims); }

  async recognize(bytes: Uint8Array): Promise<{ width: number; height: number; lines: Array<{ text: string; box: Pt[]; conf: number }>; timing: Record<string, number> }> {
    const t0 = performance.now();
    const rgba = decode(bytes);
    const ori = toBgr(rgba);
    // Global preprocess: max side 2000, min side 30 (rounded to 32)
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
    // Det resize: limit_type min, 736
    const r = Math.min(img.w, img.h) < 736 ? 736 / Math.min(img.w, img.h) : 1;
    const dw = round32(Math.trunc(img.w * r)); const dh = round32(Math.trunc(img.h * r));
    const detImg = dw === img.w && dh === img.h ? img : resize(img, dw, dh);
    const detIn = new Float32Array(3 * dw * dh);
    normInto(detImg, detIn, 0, dw, dh);
    const t1 = performance.now();
    const detOut = await this.det.run({ [this.det.inputNames[0]]: this.tensor(detIn, [1, 3, dh, dw]) });
    const prob = detOut[this.det.outputNames[0]];
    const t2 = performance.now();
    const boxes = dbBoxes(prob.data as Float32Array, prob.dims[3], prob.dims[2], img.w, img.h);
    let crops = boxes.map((q) => crop(img, q));
    const t3 = performance.now();
    crops = await this.classify(crops);
    const t4 = performance.now();
    const texts = await this.read(crops);
    const t5 = performance.now();
    const lines = boxes.map((q, i) => ({ text: texts[i][0], conf: texts[i][1], box: q.map(([x, y]) => [Math.min(ori.w, Math.max(0, x * rw)), Math.min(ori.h, Math.max(0, y * rh))] as Pt) }))
      .filter((l) => l.text.trim() !== "" && l.conf >= 0.5);
    return { width: ori.w, height: ori.h, lines, timing: { pre: t1 - t0, det: t2 - t1, post: t3 - t2, cls: t4 - t3, rec: t5 - t4 } };
  }

  private async classify(crops: Bgr[]): Promise<Bgr[]> {
    const order = crops.map((c, i) => [c.w / c.h, i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const out = crops.slice();
    for (let s = 0; s < order.length; s += 6) {
      const ids = order.slice(s, s + 6);
      const data = new Float32Array(ids.length * 3 * 48 * 192);
      ids.forEach((id, k) => {
        const c = crops[id]; const rw = Math.min(192, Math.ceil(48 * (c.w / c.h)));
        normInto(resize(c, rw, 48), data, k * 3 * 48 * 192, 192, 48);
      });
      const res = await this.cls.run({ [this.cls.inputNames[0]]: this.tensor(data, [ids.length, 3, 48, 192]) });
      const p = res[this.cls.outputNames[0]].data as Float32Array;
      ids.forEach((id, k) => { if (p[k * 2 + 1] > p[k * 2] && p[k * 2 + 1] > 0.9) out[id] = rot180(crops[id]); });
    }
    return out;
  }

  private async read(crops: Bgr[]): Promise<Array<[string, number]>> {
    const order = crops.map((c, i) => [c.w / c.h, i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const out: Array<[string, number]> = new Array(crops.length);
    for (let s = 0; s < order.length; s += 6) {
      const ids = order.slice(s, s + 6);
      const maxRatio = Math.max(320 / 48, ...ids.map((id) => crops[id].w / crops[id].h));
      const W = Math.trunc(48 * maxRatio);
      const data = new Float32Array(ids.length * 3 * 48 * W);
      ids.forEach((id, k) => {
        const c = crops[id]; const rw = Math.min(W, Math.ceil(48 * (c.w / c.h)));
        normInto(resize(c, rw, 48), data, k * 3 * 48 * W, W, 48);
      });
      const res = await this.rec.run({ [this.rec.inputNames[0]]: this.tensor(data, [ids.length, 3, 48, W]) });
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

// ------------------------------------------------------------------ CLI runner
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const jobs = JSON.parse(readFileSync(args[0], "utf8")) as Array<{ id: string; files: string[] }>;
  const flag = (name: string, fallback: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
  const backend = flag("backend", "node") as "node" | "wasm";
  const threads = Number(flag("threads", "4"));
  const loadStart = performance.now();
  const ocr = await PpOcr.create(backend, flag("config", "v6small"), threads);
  const loadMs = performance.now() - loadStart;
  for (const job of jobs) {
    const started = performance.now();
    const pages: unknown[] = []; const errors: unknown[] = []; const timing: Record<string, number>[] = [];
    for (const [i, file] of job.files.entries()) {
      try {
        const r = await ocr.recognize(new Uint8Array(readFileSync(file)));
        pages.push({ page: i + 1, width: r.width, height: r.height, lines: r.lines.map((l) => {
          const xs = l.box.map((p) => p[0]); const ys = l.box.map((p) => p[1]);
          return { text: l.text, conf: l.conf, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
        }) });
        timing.push(r.timing);
      } catch (error) {
        errors.push({ page: i + 1, code: error instanceof Error && error.message === "undecodable" ? "decode_failed" : "recognition_failed", message: String(error).slice(0, 200) });
      }
    }
    process.stdout.write(`${JSON.stringify({ id: job.id, ms: performance.now() - started, load_ms: loadMs, pages, errors, timing })}\n`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
