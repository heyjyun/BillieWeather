// Pre- and post-processing of the PP-OCRv6 engine, without any neural network: geometry, the
// detection-map-to-boxes step, crops, CTC decoding, and the whole page flow with scripted sessions.
import { describe, expect, it } from "vitest";
import {
  boxesFromProbability, convexHull, cropQuad, ctcAlphabet, ctcDecode, DET_MAX_SIDE, detectionSize, minAreaRect, normalizeInto, PipelineStopped, recognizePage, rectCorners,
  read, REC_BASE_WIDTH, REC_HEIGHT, resizeBilinear, rgbaToBgr, rotateHalf, rotateQuarterCounterClockwise, sortBoxes, type BgrImage, type OrtSessionLike, type Point,
} from "../../src/services/ocr/onnx/pipeline";

function solid(width: number, height: number, value: (x: number, y: number) => number): BgrImage {
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.fill(value(x, y), (y * width + x) * 3, (y * width + x) * 3 + 3);
  return { width, height, data };
}

describe("PP-OCR pipeline: pixels", () => {
  it("converts RGBA to BGR and composites transparency over white", () => {
    const image = rgbaToBgr(new Uint8Array([10, 20, 30, 255, 0, 0, 0, 0]), 2, 1);
    expect(Array.from(image.data)).toEqual([30, 20, 10, 255, 255, 255]);
  });

  it("detection size: enlarges small pages to a 736 short side, caps the long side at 1536, multiples of 32", () => {
    expect(DET_MAX_SIDE).toBe(1536);
    expect(detectionSize(640, 812)).toEqual({ width: 736, height: 928 });        // receipt: short side up to 736
    expect(detectionSize(1170, 2532)).toEqual({ width: 704, height: 1536 });     // phone screenshot: long side capped
    expect(detectionSize(2480, 3508)).toEqual({ width: 1088, height: 1536 });    // 300 dpi A4
    expect(detectionSize(1000, 800)).toEqual({ width: 992, height: 800 });       // already large enough: only rounded
    expect(detectionSize(10, 4000)).toEqual({ width: 32, height: 1536 });        // never below one stride
    for (const [w, h] of [[640, 812], [1170, 2532], [333, 777]]) {
      const size = detectionSize(w, h);
      expect(size.width % 32).toBe(0);
      expect(size.height % 32).toBe(0);
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(1536);
    }
  });

  it("bilinear resize keeps a constant image constant and an identity resize identical", () => {
    const flat = solid(7, 5, () => 200);
    expect(Array.from(resizeBilinear(flat, 13, 9).data).every((v) => Math.abs(v - 200) < 1e-3)).toBe(true);
    const ramp = solid(6, 4, (x, y) => x * 10 + y);
    expect(Array.from(resizeBilinear(ramp, 6, 4).data)).toEqual(Array.from(ramp.data));
  });

  it("normalises to -1..1 in CHW order and leaves the padding at zero", () => {
    const image: BgrImage = { width: 1, height: 1, data: new Float32Array([0, 127.5, 255]) };
    const out = new Float32Array(3 * 2);
    normalizeInto(image, out, 0, 2, 1);
    expect(Array.from(out)).toEqual([-1, 0, 0, 0, 1, 0]);
  });

  it("rotations move pixels to the expected corners", () => {
    const image = solid(3, 2, (x, y) => y * 3 + x); // 0 1 2 / 3 4 5
    expect(Array.from(rotateHalf(image).data.filter((_, i) => i % 3 === 0))).toEqual([5, 4, 3, 2, 1, 0]);
    const quarter = rotateQuarterCounterClockwise(image);
    expect([quarter.width, quarter.height]).toEqual([2, 3]);
    expect(Array.from(quarter.data.filter((_, i) => i % 3 === 0))).toEqual([2, 5, 1, 4, 0, 3]);
  });
});

describe("PP-OCR pipeline: geometry", () => {
  it("minimum-area rectangle of an axis-aligned and of a rotated rectangle", () => {
    const axis = minAreaRect(convexHull([[0, 0], [10, 0], [10, 4], [0, 4], [5, 2]]));
    expect([axis.width, axis.height].sort((a, b) => a - b)).toEqual([4, 10]);
    const angle = Math.PI / 6;
    const rotated: Point[] = ([[0, 0], [20, 0], [20, 6], [0, 6]] as Point[]).map(([x, y]) => [x * Math.cos(angle) - y * Math.sin(angle) + 50, x * Math.sin(angle) + y * Math.cos(angle) + 50]);
    const rect = minAreaRect(convexHull(rotated));
    expect(Math.max(rect.width, rect.height)).toBeCloseTo(20, 6);
    expect(Math.min(rect.width, rect.height)).toBeCloseTo(6, 6);
  });

  it("orders corners top-left, top-right, bottom-right, bottom-left and grows evenly", () => {
    const rect = minAreaRect(convexHull([[10, 20], [110, 20], [110, 50], [10, 50]]));
    expect(rectCorners(rect).map(([x, y]) => [Math.round(x), Math.round(y)])).toEqual([[10, 20], [110, 20], [110, 50], [10, 50]]);
    expect(rectCorners(rect, 5).map(([x, y]) => [Math.round(x), Math.round(y)])).toEqual([[5, 15], [115, 15], [115, 55], [5, 55]]);
  });

  it("sorts boxes into rows, then left to right", () => {
    const box = (x: number, y: number): Point[] => [[x, y], [x + 50, y], [x + 50, y + 20], [x, y + 20]];
    const sorted = sortBoxes([box(300, 103), box(10, 100), box(10, 200), box(300, 196)]);
    expect(sorted.map((b) => b[0])).toEqual([[10, 100], [300, 103], [10, 200], [300, 196]]); // tops within 10 px share a row
  });
});

describe("PP-OCR pipeline: detection map to boxes", () => {
  const W = 200;
  const H = 100;
  function map(regions: Array<[number, number, number, number, number]>): Float32Array {
    const probability = new Float32Array(W * H);
    for (const [x0, y0, x1, y1, p] of regions) for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) probability[y * W + x] = p;
    return probability;
  }

  it("finds each text region, unclips it and scales it to the page", () => {
    const boxes = boxesFromProbability(map([[20, 10, 99, 21, 0.9], [120, 60, 179, 71, 0.8]]), W, H, W * 2, H * 2);
    expect(boxes).toHaveLength(2);
    const [first, second] = boxes.map((quad) => ({ x0: quad[0][0], y0: quad[0][1], x1: quad[2][0], y1: quad[2][1] }));
    // region 20..100 x 10..22 after the 2x2 dilation (80 x 12); unclip distance = 80*12*1.6 / (2*92) = 8.35; then doubled
    expect(Math.abs(first.x0 - 23)).toBeLessThanOrEqual(3);
    expect(Math.abs(first.y0 - 3)).toBeLessThanOrEqual(3);
    expect(Math.abs(first.x1 - 217)).toBeLessThanOrEqual(3);
    expect(Math.abs(first.y1 - 61)).toBeLessThanOrEqual(3);
    expect(second.x0).toBeGreaterThan(first.x1);
    expect(second.y0).toBeGreaterThan(first.y1);
  });

  it("drops faint regions, specks and everything below the threshold; never returns a box outside the page", () => {
    expect(boxesFromProbability(map([[20, 10, 99, 21, 0.25]]), W, H, W, H)).toEqual([]);           // below the pixel threshold
    expect(boxesFromProbability(map([[20, 10, 99, 21, 0.4]]), W, H, W, H)).toEqual([]);            // region score below the box threshold
    expect(boxesFromProbability(map([[50, 50, 50, 50, 0.99]]), W, H, W, H)).toEqual([]);           // a speck
    const edge = boxesFromProbability(map([[0, 0, 199, 11, 0.95]]), W, H, W, H);
    expect(edge).toHaveLength(1);
    for (const [x, y] of edge[0]) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(W); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(H); }
  });
});

describe("PP-OCR pipeline: crops and decoding", () => {
  it("an axis-aligned crop reproduces the pixels (bicubic at integer positions is exact)", () => {
    const image = solid(40, 30, (x, y) => (x * 7 + y * 13) % 256);
    const crop = cropQuad(image, [[5, 4], [25, 4], [25, 14], [5, 14]]);
    expect([crop.width, crop.height]).toEqual([20, 10]);
    for (let y = 0; y < 10; y += 1) for (let x = 0; x < 20; x += 1) expect(crop.data[(y * 20 + x) * 3]).toBeCloseTo(image.data[((y + 4) * 40 + x + 5) * 3], 3);
  });

  it("turns a tall crop a quarter turn (vertical text) and clamps bicubic overshoot to 0..255", () => {
    const image = solid(30, 60, (x) => (x < 15 ? 0 : 255));
    const crop = cropQuad(image, [[5, 5], [15, 5], [15, 45], [5, 45]]);
    expect([crop.width, crop.height]).toEqual([40, 10]);
    const skewed = cropQuad(image, [[10.5, 5.5], [20.5, 6.5], [19.5, 16.5], [9.5, 15.5]]);
    expect(Math.min(...skewed.data)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...skewed.data)).toBeLessThanOrEqual(255);
  });

  it("CTC: blank first, space last; repeats collapse, blanks separate, confidence is the mean of kept steps", () => {
    const alphabet = ctcAlphabet("1\n2\n.\r\n$");
    expect(alphabet).toEqual(["", "1", "2", ".", "$", " "]);
    const classes = alphabet.length;
    const steps = [4, 4, 0, 1, 1, 0, 1, 3, 2, 5, 0, 0]; // "$" "$" _ "1" "1" _ "1" "." "2" " " _ _
    const probabilities = new Float32Array(steps.length * classes);
    steps.forEach((best, step) => { probabilities[step * classes + best] = step === 3 ? 0.6 : 0.9; });
    const decoded = ctcDecode(probabilities, 0, steps.length, classes, alphabet);
    expect(decoded.text).toBe("$11.2 ");
    expect(decoded.confidence).toBeCloseTo((0.9 * 5 + 0.6) / 6, 6);
    expect(ctcDecode(new Float32Array(classes * 2).fill(0).map((_, i) => (i % classes === 0 ? 1 : 0)), 0, 2, classes, alphabet)).toEqual({ text: "", confidence: 0 });
  });

  it("recognition pads short crops to REC_BASE_WIDTH (240, Stage F Agent C) and a batch of wider crops to its widest", async () => {
    expect(REC_BASE_WIDTH).toBe(240);
    const widths: number[] = [];
    const session: OrtSessionLike = { inputNames: ["x"], outputNames: ["y"], run: async (feeds) => {
      const dims = (feeds.x as { dims: number[] }).dims;
      widths.push(dims[3]);
      return { y: { data: new Float32Array(dims[0] * 2 * 3), dims: [dims[0], 2, 3] } };
    } };
    const short = solid(2 * REC_HEIGHT, REC_HEIGHT, () => 255); // aspect 2, e.g. "12.34"
    await read([short, short], session, ctcAlphabet("1"), (data, dims) => ({ data, dims }));
    const wide = solid(8 * REC_HEIGHT, REC_HEIGHT, () => 255);
    await read([short, wide], session, ctcAlphabet("1"), (data, dims) => ({ data, dims }));
    expect(widths).toEqual([240, 8 * REC_HEIGHT]);
  });
});

describe("PP-OCR pipeline: one page with scripted networks", () => {
  const alphabet = ctcAlphabet("4\n2\n.");
  function sessions(detect: (width: number, height: number) => Float32Array, calls: string[]) {
    const detector: OrtSessionLike = { inputNames: ["x"], outputNames: ["map"], run: async (feeds) => {
      const dims = (feeds.x as { dims: number[] }).dims;
      calls.push(`det ${dims[3]}x${dims[2]}`);
      return { map: { data: detect(dims[3], dims[2]), dims: [1, 1, dims[2], dims[3]] } };
    } };
    const classifier: OrtSessionLike = { inputNames: ["x"], outputNames: ["p"], run: async (feeds) => {
      const n = (feeds.x as { dims: number[] }).dims[0];
      calls.push(`cls ${n}`);
      return { p: { data: new Float32Array(n * 2).map((_, i) => (i % 2 === 0 ? 0.99 : 0.01)), dims: [n, 2] } };
    } };
    const recognizer: OrtSessionLike = { inputNames: ["x"], outputNames: ["p"], run: async (feeds) => {
      const dims = (feeds.x as { dims: number[] }).dims;
      calls.push(`rec ${dims[0]}x${dims[3]}`);
      const steps = 4; const classes = alphabet.length; // every line reads "42.4" except a low-confidence second one
      const data = new Float32Array(dims[0] * steps * classes);
      for (let k = 0; k < dims[0]; k += 1) [1, 2, 3, 1].forEach((best, step) => { data[(k * steps + step) * classes + best] = k === 1 ? 0.3 : 0.95; });
      return { p: { data, dims: [dims[0], steps, classes] } };
    } };
    return { detector, classifier, recognizer, alphabet };
  }
  const tensor = (data: Float32Array, dims: number[]) => ({ data, dims });
  const twoLines = (width: number, height: number) => {
    const map = new Float32Array(width * height);
    for (const top of [Math.round(height * 0.2), Math.round(height * 0.6)]) for (let y = top; y < top + 20; y += 1) for (let x = Math.round(width * 0.1); x < Math.round(width * 0.6); x += 1) map[y * width + x] = 0.9;
    return map;
  };

  it("detects at the capped size, crops from the original pixels and keeps only confident, non-empty lines", async () => {
    const calls: string[] = [];
    const page = solid(1170, 2532, () => 255);
    const result = await recognizePage(page, sessions(twoLines, calls), tensor);
    expect(calls.slice(0, 2)).toEqual(["det 704x1536", "cls 2"]);
    expect(calls[2]).toMatch(/^rec 2x\d+$/); // one batch of both lines, padded to the wider one (at least 320)
    expect(Number(calls[2].split("x")[1])).toBeGreaterThanOrEqual(320);
    expect(result.lines).toHaveLength(1); // the 0.3-confidence line is dropped, not guessed
    expect(result.lines[0].text).toBe("42.4");
    expect(result.lines[0].confidence).toBeCloseTo(0.95, 5);
    for (const [x, y] of result.lines[0].polygon) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1170); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(2532); }
    expect(result.lines[0].polygon[0][0]).toBeGreaterThan(60); // page pixels, not detection-map pixels
    expect(Object.keys(result.timing).sort()).toEqual(["boxes", "classify", "detect", "prepare", "recognize"]);
  });

  it("a blank page yields no lines and never calls the classifier or the recogniser", async () => {
    const calls: string[] = [];
    const result = await recognizePage(solid(640, 800, () => 255), sessions((w, h) => new Float32Array(w * h), calls), tensor);
    expect(result.lines).toEqual([]);
    expect(calls).toEqual(["det 736x928"]);
  });

  it("crop ordering: batches are sorted by aspect ratio, yet every text goes back to its own line in reading order", async () => {
    // Three lines whose pixels say which one they are (0, 60, 120); widths make the batch order B, C, A.
    const lines = [{ y: 100, width: 600, value: 0 }, { y: 300, width: 120, value: 60 }, { y: 500, width: 300, value: 120 }];
    const inside = (x: number, y: number) => lines.find((line) => y >= line.y && y < line.y + 20 && x >= 50 && x < 50 + line.width);
    const page = solid(736, 736, (x, y) => inside(x, y)?.value ?? 255);
    const abc = ctcAlphabet("a\nb\nc");
    const batches: number[][] = [];
    const models = {
      alphabet: abc,
      detector: { inputNames: ["x"], outputNames: ["m"], run: async (feeds: Record<string, unknown>) => {
        const dims = (feeds.x as { dims: number[] }).dims;
        expect([dims[3], dims[2]]).toEqual([736, 736]); // no resize: boxes and pixels share coordinates
        return { m: { data: new Float32Array(736 * 736).map((_, i) => (inside(i % 736, Math.floor(i / 736)) ? 0.9 : 0)), dims: [1, 1, 736, 736] } };
      } },
      classifier: { inputNames: ["x"], outputNames: ["p"], run: async (feeds: Record<string, unknown>) => {
        const n = (feeds.x as { dims: number[] }).dims[0];
        return { p: { data: new Float32Array(n * 2).map((_, i) => (i % 2 === 0 ? 0.99 : 0.01)), dims: [n, 2] } };
      } },
      recognizer: { inputNames: ["x"], outputNames: ["p"], run: async (feeds: Record<string, unknown>) => {
        const { data, dims } = feeds.x as { data: Float32Array; dims: number[] };
        const [n, , h, w] = dims;
        const out = new Float32Array(n * abc.length);
        const seen: number[] = [];
        for (let k = 0; k < n; k += 1) {
          let darkest = Infinity;
          for (let x = 0; x < w; x += 1) darkest = Math.min(darkest, data[k * 3 * h * w + (h >> 1) * w + x]);
          const which = darkest < -0.8 ? 1 : darkest < -0.3 ? 2 : 3; // a, b, c
          seen.push(which);
          out[k * abc.length + which] = 0.95;
        }
        batches.push(seen);
        return { p: { data: out, dims: [n, 1, abc.length] } };
      } },
    } satisfies Parameters<typeof recognizePage>[1];
    const result = await recognizePage(page, models, tensor);
    expect(batches).toEqual([[2, 3, 1]]); // narrowest first: b, c, a
    expect(result.lines.map((line) => line.text)).toEqual(["a", "b", "c"]); // reading order restored
    expect(result.lines.map((line) => Math.round(line.polygon[0][1] / 100))).toEqual([1, 3, 5]);
  });

  it("stops between stages when asked to", async () => {
    const calls: string[] = [];
    let stop = false;
    const models = sessions((w, h) => { stop = true; return twoLines(w, h); }, calls);
    await expect(recognizePage(solid(640, 800, () => 255), models, tensor, { shouldStop: () => stop })).rejects.toBeInstanceOf(PipelineStopped);
    expect(calls).toEqual(["det 736x928"]);
  });
});
