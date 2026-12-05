// Page orientation and deskew for the PP-OCRv6 pipeline (Stage F3): the decision from line geometry and
// classifier votes, the image turn, the pipeline wiring with scripted networks, and, when the verified
// models are present, a synthetic statement read sideways, upside down and tilted.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decideOrientation, lineGeometry, rotateImage } from "../../src/services/ocr/onnx/orientation";
import { ctcAlphabet, recognizePage, rgbaToBgr, type BgrImage, type OrtSessionLike, type Point } from "../../src/services/ocr/onnx/pipeline";
import { pageFrame } from "../../src/services/ocr/onnx/onnxEngine";
import { decodePng } from "./png";
import { verifiedModelDir } from "./realModels";

/** A text-line box of the given length and thickness, centred at (cx, cy), long axis at `degrees`. */
function line(cx: number, cy: number, length: number, thickness: number, degrees: number): Point[] {
  const a = (degrees * Math.PI) / 180;
  const u: Point = [Math.cos(a), Math.sin(a)];
  const v: Point = [-u[1], u[0]];
  const corner = (s: number, t: number): Point => [cx + (s * length * u[0]) / 2 + (t * thickness * v[0]) / 2, cy + (s * length * u[1]) / 2 + (t * thickness * v[1]) / 2];
  const pts = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
  // the pipeline's corner order: by x, top/bottom within the left and right pairs
  const sorted = pts.slice().sort((p, q) => p[0] - q[0]);
  const [tl, bl] = sorted[1][1] > sorted[0][1] ? [sorted[0], sorted[1]] : [sorted[1], sorted[0]];
  const [tr, br] = sorted[3][1] > sorted[2][1] ? [sorted[2], sorted[3]] : [sorted[3], sorted[2]];
  return [tl, tr, br, bl];
}
const rows = (n: number, degrees: number) => Array.from({ length: n }, (_, i) => line(400, 100 + i * 40, 300, 24, degrees));
const solid = (width: number, height: number, fill: (x: number, y: number) => number): BgrImage => {
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.fill(fill(x, y), (y * width + x) * 3, (y * width + x) * 3 + 3);
  return { width, height, data };
};

describe("page orientation: decision from line boxes and classifier votes", () => {
  it("measures a line's length, thickness and long-axis angle whatever its corner order", () => {
    expect(lineGeometry(line(0, 0, 300, 20, 0))).toMatchObject({ length: expect.closeTo(300, 6), thickness: expect.closeTo(20, 6), angle: expect.closeTo(0, 6) });
    expect(lineGeometry(line(0, 0, 300, 20, 3)).angle).toBeCloseTo(3, 6);
    expect(lineGeometry(line(0, 0, 300, 20, -4)).angle).toBeCloseTo(-4, 6);
    expect(Math.abs(lineGeometry(line(0, 0, 300, 20, 90)).angle)).toBeCloseTo(90, 6);
  });

  it("an upright page with agreeing votes is left alone and is certain", () => {
    const decision = decideOrientation(rows(12, 0), new Array(12).fill(0.01));
    expect(decision).toMatchObject({ rotation: 0, skew: 0, uncertain: false, confidence: 1 });
  });

  it("an upside-down page: wide lines, most crops voted 180 -> turn 180", () => {
    const votes = [...new Array(10).fill(0.99), 0.02];
    expect(decideOrientation(rows(11, 0), votes)).toMatchObject({ rotation: 180, uncertain: false });
  });

  it("a sideways page: tall lines; the vote on the quarter-turned crops tells clockwise from counter-clockwise", () => {
    // turned clockwise: crops turned back counter-clockwise read upright -> undo with 270
    expect(decideOrientation(rows(10, 90), new Array(10).fill(0.02))).toMatchObject({ rotation: 270, uncertain: false });
    // turned counter-clockwise: the same crops read upside down -> undo with 90
    expect(decideOrientation(rows(10, -90), new Array(10).fill(0.98))).toMatchObject({ rotation: 90, uncertain: false });
  });

  it("measures skew from the long lines (both directions) and ignores scan-level tilt under 1 degree", () => {
    expect(decideOrientation(rows(12, 3), new Array(12).fill(0.01)).skew).toBeCloseTo(3, 6);
    expect(decideOrientation(rows(12, -4), new Array(12).fill(0.01)).skew).toBeCloseTo(-4, 6);
    expect(decideOrientation(rows(12, 0.6), new Array(12).fill(0.01)).skew).toBe(0);
    // a sideways page tilted by 3 more degrees
    const sideways = decideOrientation(rows(12, 93), new Array(12).fill(0.02));
    expect(sideways.rotation).toBe(270);
    expect(sideways.skew).toBeCloseTo(3, 6);
  });

  it("split votes or mixed line directions are reported uncertain, never silently trusted", () => {
    const split = decideOrientation(rows(10, 0), [...new Array(5).fill(0.99), ...new Array(5).fill(0.01)]);
    expect(split.uncertain).toBe(true);
    expect(split.confidence).toBeCloseTo(0.5, 6);
    const mixed = decideOrientation([...rows(6, 0), ...rows(5, 90)], new Array(11).fill(0.01));
    expect(mixed.uncertain).toBe(true);
    // a turn needs at least three clear votes; two are not enough to turn a page
    const weak = decideOrientation(rows(4, 0), [0.99, 0.99, 0.6, 0.5]);
    expect(weak.rotation).toBe(0);
  });

  it("too little text (fewer than three lines, or only short boxes) turns nothing", () => {
    expect(decideOrientation(rows(2, 0), [0.99, 0.99])).toMatchObject({ rotation: 0, skew: 0 });
    expect(decideOrientation(Array.from({ length: 8 }, (_, i) => line(50 + i * 30, 50, 20, 18, 90)), new Array(8).fill(0.99))).toMatchObject({ rotation: 0 });
    expect(decideOrientation([], [])).toMatchObject({ rotation: 0, skew: 0, uncertain: false });
  });
});

describe("page orientation: turning the image", () => {
  const marked = () => solid(4, 3, (x, y) => y * 10 + x); // every pixel is distinct
  const at = (image: BgrImage, x: number, y: number) => image.data[(y * image.width + x) * 3];

  it("quarter turns move pixels exactly and swap the frame", () => {
    const image = marked();
    const cw = rotateImage(image, 90);
    expect([cw.width, cw.height]).toEqual([3, 4]);
    expect(at(cw, 2, 0)).toBe(at(image, 0, 0)); // top-left goes to top-right
    const half = rotateImage(image, 180);
    expect(at(half, 3, 2)).toBe(at(image, 0, 0));
    const ccw = rotateImage(image, 270);
    expect(at(ccw, 0, 3)).toBe(at(image, 0, 0)); // top-left goes to bottom-left
    expect(rotateImage(rotateImage(image, 90), 270).data).toEqual(image.data);
    expect(rotateImage(image, 0)).toBe(image);
    expect(rotateImage(image, -90).data).toEqual(ccw.data);
  });

  it("a small turn enlarges the canvas, fills the corners white and keeps the centre", () => {
    const image = solid(200, 100, () => 0);
    const turned = rotateImage(image, 5);
    expect(turned.width).toBeGreaterThan(200);
    expect(turned.height).toBeGreaterThan(100);
    expect(at(turned, 0, 0)).toBe(255);
    expect(at(turned, Math.floor(turned.width / 2), Math.floor(turned.height / 2))).toBe(0);
  });
});

describe("page orientation: the engine reads the frame defensively", () => {
  it("keeps valid rotation/skew/uncertain and drops anything malformed", () => {
    expect(pageFrame({ rotation: 90, skew: -3.2, orientation: { confidence: 0.6, uncertain: true } })).toEqual({ rotation: 90, skew: -3.2, uncertain: true });
    expect(pageFrame({})).toEqual({ rotation: 0, skew: 0, uncertain: false });
    expect(pageFrame({ rotation: 45, skew: 80, orientation: { uncertain: "yes" } })).toEqual({ rotation: 0, skew: 0, uncertain: false });
    expect(pageFrame({ rotation: "270", skew: Number.NaN })).toEqual({ rotation: 270, skew: 0, uncertain: false });
  });
});

describe("page orientation in the pipeline (scripted networks)", () => {
  const alphabet = ctcAlphabet("4\n2\n.");
  const tensor = (data: Float32Array, dims: number[]) => ({ data, dims });
  /** Detector that sees `count` tall text columns on a sideways page and wide rows on an upright one. */
  function sessions(calls: string[], vote: (pass: number) => number) {
    let pass = 0;
    const detector: OrtSessionLike = { inputNames: ["x"], outputNames: ["map"], run: async (feeds) => {
      const [, , h, w] = (feeds.x as { dims: number[] }).dims;
      pass += 1;
      calls.push(`det ${w}x${h}`);
      const map = new Float32Array(w * h);
      const tall = h < w; // the page is landscape: its text runs vertically
      for (let k = 0; k < 5; k += 1) {
        if (tall) for (let y = Math.round(h * 0.1); y < Math.round(h * 0.8); y += 1) for (let x = 40 + k * 60; x < 60 + k * 60; x += 1) map[y * w + x] = 0.9;
        else for (let y = 40 + k * 60; y < 60 + k * 60; y += 1) for (let x = Math.round(w * 0.1); x < Math.round(w * 0.8); x += 1) map[y * w + x] = 0.9;
      }
      return { map: { data: map, dims: [1, 1, h, w] } };
    } };
    const classifier: OrtSessionLike = { inputNames: ["x"], outputNames: ["p"], run: async (feeds) => {
      const n = (feeds.x as { dims: number[] }).dims[0];
      calls.push(`cls ${n}`);
      const p = vote(pass);
      return { p: { data: new Float32Array(n * 2).map((_, i) => (i % 2 === 0 ? 1 - p : p)), dims: [n, 2] } };
    } };
    const recognizer: OrtSessionLike = { inputNames: ["x"], outputNames: ["p"], run: async (feeds) => {
      const dims = (feeds.x as { dims: number[] }).dims;
      calls.push(`rec ${dims[0]}`);
      const steps = 4; const classes = alphabet.length;
      const data = new Float32Array(dims[0] * steps * classes);
      for (let k = 0; k < dims[0]; k += 1) [1, 2, 3, 1].forEach((best, step) => { data[(k * steps + step) * classes + best] = 0.95; });
      return { p: { data, dims: [dims[0], steps, classes] } };
    } };
    return { detector, classifier, recognizer, alphabet };
  }

  it("a sideways page is turned before recognition: lines come back in the upright, swapped frame", async () => {
    const calls: string[] = [];
    const result = await recognizePage(solid(1200, 800, () => 255), sessions(calls, () => 0.02), tensor);
    expect(result.rotation).toBe(270);
    expect([result.width, result.height]).toEqual([800, 1200]);
    expect(result.orientation.uncertain).toBe(false);
    expect(calls.filter((call) => call.startsWith("det"))).toHaveLength(2); // detected again on the turned page
    expect(calls.filter((call) => call.startsWith("rec"))).toHaveLength(1); // recognised once
    expect(result.lines).toHaveLength(5);
    for (const lineOut of result.lines) for (const [x, y] of lineOut.polygon) { expect(x).toBeLessThanOrEqual(800); expect(y).toBeLessThanOrEqual(1200); }
    expect(result.timing.orient).toBeGreaterThanOrEqual(0);
  });

  it("an upright page is detected once and gets no orient timing; orient:false restores the old behaviour", async () => {
    const calls: string[] = [];
    const result = await recognizePage(solid(800, 1200, () => 255), sessions(calls, () => 0.02), tensor);
    expect(result).toMatchObject({ rotation: 0, skew: 0, width: 800, height: 1200 });
    expect(calls.filter((call) => call.startsWith("det"))).toHaveLength(1);
    expect(result.timing.orient).toBeUndefined();
    const off: string[] = [];
    const sideways = await recognizePage(solid(1200, 800, () => 255), sessions(off, () => 0.02), tensor, { orient: false });
    expect(sideways.rotation).toBe(0);
    expect(off.filter((call) => call.startsWith("det"))).toHaveLength(1);
  });

  it("a turn that still does not look upright afterwards is reported uncertain", async () => {
    const calls: string[] = [];
    // first pass: votes say upside down; after turning, the votes still say upside down
    const result = await recognizePage(solid(800, 1200, () => 255), sessions(calls, () => 0.99), tensor);
    expect(result.rotation).toBe(180);
    expect(result.orientation.uncertain).toBe(true);
  });

  it("lines voted upside down are read both ways and the more confident reading is kept (no text is invented)", async () => {
    const calls: string[] = [];
    // split votes on an upright page: nothing is turned, the page is uncertain, every flipped line is read twice
    let call = 0;
    const s = sessions(calls, () => 0.5);
    s.classifier.run = async (feeds) => {
      const n = (feeds.x as { dims: number[] }).dims[0];
      call += 1;
      return { p: { data: new Float32Array(n * 2).map((_, i) => ((Math.floor(i / 2) + call) % 2 === 0 ? (i % 2 ? 0.99 : 0.01) : (i % 2 ? 0.01 : 0.99))), dims: [n, 2] } };
    };
    const result = await recognizePage(solid(800, 1200, () => 255), s, tensor);
    expect(result.rotation).toBe(0);
    expect(result.orientation.uncertain).toBe(true);
    const recognised = calls.filter((c) => c.startsWith("rec")).map((c) => Number(c.split(" ")[1])).reduce((a, b) => a + b, 0);
    expect(recognised).toBeGreaterThan(5); // the flipped lines were read a second time
    expect(result.lines.every((l) => l.text === "42.4")).toBe(true);
  });
});

const models = verifiedModelDir();
describe.skipIf(!models)(`page orientation on the real models${models ? "" : " (SKIPPED: verified PP-OCRv6 models not present)"}`, () => {
  it("a synthetic statement turned 90 and 180 degrees, and tilted 4 degrees, is read upright with its rows in order", async () => {
    const { createOrtRuntime } = await import("../../src/services/ocr/onnx/ortRuntime");
    const runtime = await createOrtRuntime(`${join(__dirname, "../../node_modules/onnxruntime-web/dist")}/`);
    const session = (name: string) => runtime.createSession(new Uint8Array(readFileSync(join(models!, name))));
    const pipelineModels = { detector: await session("PP-OCRv6_det_small.onnx"), classifier: await session("ch_ppocr_mobile_v2.0_cls_mobile.onnx"), recognizer: await session("PP-OCRv6_rec_small.onnx"),
      alphabet: ctcAlphabet(readFileSync(join(models!, "PP-OCRv6_rec_small.dict.txt"), "utf8")) };
    const tensor = runtime.tensor;
    const png = decodePng(new Uint8Array(readFileSync(join(__dirname, "../ocr-fixtures/us-debit-credit.png"))));
    const upright = rgbaToBgr(png.rgba, png.width, png.height);
    const truth = (JSON.parse(readFileSync(join(__dirname, "../ocr-fixtures/truth.json"), "utf8")) as Record<string, { rows: Array<{ date: string }> }>)["us-debit-credit.png"];
    const dates = truth.rows.map((row) => `${row.date.slice(5, 7)}/${row.date.slice(8, 10)}/${row.date.slice(0, 4)}`);
    for (const [turn, expected] of [[90, 270], [180, 180], [4, 0]] as const) {
      const result = await recognizePage(rotateImage(upright, turn), pipelineModels, tensor);
      expect(result.rotation, `turned ${turn}`).toBe(expected);
      expect(result.orientation.uncertain, `turned ${turn}`).toBe(false);
      if (turn === 4) expect(result.skew).toBeCloseTo(4, 0);
      const tops = dates.map((date) => result.lines.find((l) => l.text.includes(date)));
      expect(tops.every(Boolean), `turned ${turn}: every date read`).toBe(true);
      const ys = tops.map((l) => Math.min(...l!.polygon.map((p) => p[1])));
      expect([...ys].sort((a, b) => a - b), `turned ${turn}: rows top to bottom`).toEqual(ys);
    }
  }, 600_000);
});
