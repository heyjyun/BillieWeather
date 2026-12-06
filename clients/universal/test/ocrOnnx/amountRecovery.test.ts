// Blurred decimal point recovery (amountRecovery.ts, Stage F A4): which readings are candidates, which
// re-reads are accepted, the vote, the review cap and trace, and the page flow with scripted networks.
import { describe, expect, it } from "vitest";
import {
  acceptDecimalReread, gammaCrop, padVertical, RECOVERED_CONFIDENCE, RECOVERY_VIEWS, recoverDecimalPoints, sharpenCrop, suspiciousDecimalMarks, type Reading,
} from "../../src/services/ocr/onnx/amountRecovery";
import { ctcAlphabet, recognizePage, type BgrImage, type OrtSessionLike } from "../../src/services/ocr/onnx/pipeline";
import { LOW_CONFIDENCE } from "@billie/finance-core";

function solid(width: number, height: number, value: (x: number, y: number) => number): BgrImage {
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.fill(value(x, y), (y * width + x) * 3, (y * width + x) * 3 + 3);
  return { width, height, data };
}

describe("blurred decimal point: candidates", () => {
  it("amount-shaped tokens with a hyphen for a decimal point are candidates", () => {
    expect(suspiciousDecimalMarks("82,525-38")).toEqual([6]);
    expect(suspiciousDecimalMarks("-43-20")).toEqual([3]);
    expect(suspiciousDecimalMarks("-483-30")).toEqual([4]);
    expect(suspiciousDecimalMarks("(1,234-56)")).toEqual([6]);
    expect(suspiciousDecimalMarks("1.234-56")).toEqual([5]); // decimal-comma locale, grouped with a point
    expect(suspiciousDecimalMarks("Total $1,004-5 paid")).toEqual([12]);
    expect(suspiciousDecimalMarks("−12-50")).toEqual([3]);
  });

  it("a decimal comma read as the grouping point is not a candidate (it stays unreadable in finance-core)", () => {
    for (const text of ["60.143.53", "1,286,56", "164.95"]) expect(suspiciousDecimalMarks(text), text).toEqual([]);
  });

  it("dates, codes and well-formed amounts are not candidates", () => {
    for (const text of ["08-02", "12-31", "2026-03-01", "2026-03", "05/01/2026 - 05/28/2026", "INV-2026-01", "82,525.38", "-43.20", "1.234,56", "Page 1-2", "A-12-34", "4521-07-2026"]) {
      expect(suspiciousDecimalMarks(text), text).toEqual([]);
    }
  });
});

describe("blurred decimal point: accepting a re-read", () => {
  it("accepts only the same text with each suspicious hyphen turned into a decimal separator", () => {
    expect(acceptDecimalReread("82,525-38", "82,525.38")).toBe("82,525.38");
    expect(acceptDecimalReread("-43-20", "-43.20")).toBe("-43.20");
    expect(acceptDecimalReread("1.234-56", "1.234,56")).toBe("1.234,56");
  });

  it("refuses any other change: a digit, a separator elsewhere, a remaining hyphen, the grouping mark, a length change", () => {
    expect(acceptDecimalReread("82,525-38", "82,526.38")).toBeNull(); // a digit changed
    expect(acceptDecimalReread("82,525-38", "82.525.38")).toBeNull(); // grouping comma changed too
    expect(acceptDecimalReread("82,525-38", "82,525-38")).toBeNull(); // still a hyphen
    expect(acceptDecimalReread("82,525-38", "82,525,38")).toBeNull(); // the grouping mark is not a decimal point
    expect(acceptDecimalReread("-43-20", "43.20")).toBeNull(); // the sign was lost
    expect(acceptDecimalReread("-43-20", "-43.200")).toBeNull();
    expect(acceptDecimalReread("4,512-07", "4,512:07")).toBeNull();
    expect(acceptDecimalReread("08-02", "08.02")).toBeNull(); // not a candidate at all
  });
});

describe("blurred decimal point: the vote", () => {
  const crop = solid(60, 20, (x) => (x % 7 < 2 ? 40 : 230));
  const views = RECOVERY_VIEWS.length;
  const answer = (texts: string[], confidence = 0.95) => async (crops: BgrImage[]) => { expect(crops).toHaveLength(texts.length); return texts.map((text) => ({ text, confidence })); };

  it("enough agreeing views recover the amount, capped below the review line, with the original kept", async () => {
    const readings: Reading[] = [{ text: "Coffee", confidence: 0.99 }, { text: "82,525-38", confidence: 0.96 }];
    const out = await recoverDecimalPoints(readings, [crop, crop], answer(["82,525.38", "82,525-38", "82,525.38", "82.525.38", "82,525-38"]));
    expect(out[0]).toBeUndefined();
    expect(out[1]).toEqual({ text: "82,525.38", confidence: RECOVERED_CONFIDENCE, recovery: { original: "82,525-38", method: "decimal_reread" } });
    expect(RECOVERED_CONFIDENCE).toBeLessThan(LOW_CONFIDENCE); // the row is still reviewed
  });

  it("one agreeing view, conflicting views or unconfident views keep the original", async () => {
    const reading = [{ text: "-43-20", confidence: 0.95 }];
    expect((await recoverDecimalPoints(reading, [crop], answer(["-43.20", "-43-20", "43.20", "-43-20", "-43-20"])))[0]).toBeUndefined();
    expect((await recoverDecimalPoints(reading, [crop], answer(["-43.20", "-43.20", "-43,20", "-43-20", "-43-20"])))[0]).toBeUndefined();
    expect((await recoverDecimalPoints(reading, [crop], answer(["-43.20", "-43.20", "-43.20", "-43.20", "-43.20"], 0.8)))[0]).toBeUndefined();
  });

  it("a crisp hyphen in a code stays a hyphen: the views read it as a hyphen again", async () => {
    const out = await recoverDecimalPoints([{ text: "Ref 4521-07", confidence: 0.99 }], [crop], answer(new Array(views).fill("Ref 4521-07")));
    expect(out[0]).toBeUndefined();
  });

  it("no candidate, no re-read", async () => {
    let called = false;
    const out = await recoverDecimalPoints([{ text: "2026-03-01", confidence: 0.99 }, { text: "-43.20", confidence: 0.99 }], [crop, crop], async () => { called = true; return []; });
    expect(called).toBe(false);
    expect(out).toEqual([undefined, undefined]);
  });
});

describe("blurred decimal point: views", () => {
  it("sharpening leaves a flat crop flat and keeps every value in 0..255", () => {
    const flat = sharpenCrop(solid(30, 10, () => 128));
    expect([...flat.data].every((v) => Math.abs(v - 128) < 1e-3)).toBe(true);
    const edge = sharpenCrop(solid(30, 10, (x) => (x < 15 ? 90 : 160)));
    expect(Math.min(...edge.data)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...edge.data)).toBeLessThanOrEqual(255);
    expect(edge.data[0]).toBeCloseTo(0, 0); // contrast stretched: the dark side becomes black
    expect(edge.data[(10 * 30 - 1) * 3]).toBeCloseTo(255, 0);
  });

  it("padding adds white rows; gamma darkens mid-tones and keeps black and white", () => {
    const padded = padVertical(solid(10, 10, () => 0), 0.2);
    expect([padded.width, padded.height]).toEqual([10, 14]);
    expect(padded.data[0]).toBe(255);
    expect(padded.data[(2 * 10) * 3]).toBe(0);
    const g = gammaCrop(solid(3, 1, (x) => [0, 128, 255][x]), 2);
    expect([g.data[0], Math.round(g.data[3]), g.data[6]]).toEqual([0, 64, 255]);
  });
});

describe("blurred decimal point: page flow with scripted networks", () => {
  // The first recognition reads "424-24"; every later call (the sharpened views) reads "424.24".
  const alphabet = ctcAlphabet("4\n2\n-\n.");
  function models(): Parameters<typeof recognizePage>[1] & { calls: number[] } {
    const calls: number[] = [];
    const session = (run: OrtSessionLike["run"]): OrtSessionLike => ({ inputNames: ["x"], outputNames: ["y"], run });
    return {
      calls, alphabet,
      detector: session(async (feeds) => {
        const [, , h, w] = (feeds.x as { dims: number[] }).dims;
        const map = new Float32Array(w * h);
        for (let y = Math.round(h * 0.3); y < Math.round(h * 0.3) + 24; y += 1) for (let x = Math.round(w * 0.1); x < Math.round(w * 0.7); x += 1) map[y * w + x] = 0.9;
        return { y: { data: map, dims: [1, 1, h, w] } };
      }),
      classifier: session(async (feeds) => { const n = (feeds.x as { dims: number[] }).dims[0]; return { y: { data: new Float32Array(n * 2).map((_, i) => (i % 2 === 0 ? 0.99 : 0.01)), dims: [n, 2] } }; }),
      recognizer: session(async (feeds) => {
        const n = (feeds.x as { dims: number[] }).dims[0];
        calls.push(n);
        const text = calls.length === 1 ? [1, 2, 1, 3, 2, 1] : [1, 2, 1, 4, 2, 1];
        const steps = text.length; const classes = alphabet.length;
        const data = new Float32Array(n * steps * classes);
        for (let k = 0; k < n; k += 1) text.forEach((best, step) => { data[(k * steps + step) * classes + best] = 0.95; });
        return { y: { data, dims: [n, steps, classes] } };
      }),
    };
  }
  const tensor = (data: Float32Array, dims: number[]) => ({ data, dims });
  const page = solid(640, 800, () => 255);

  it("re-reads the candidate line on its views and returns the traced, reviewed recovery", async () => {
    const m = models();
    const result = await recognizePage(page, m, tensor);
    expect(m.calls).toEqual([1, RECOVERY_VIEWS.length]); // one page read, then one batch of views (REC_BATCH 6 >= 5 views)
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ text: "424.24", confidence: RECOVERED_CONFIDENCE, recovery: { original: "424-24", method: "decimal_reread" } });
    expect(result.timing.recover).toBeGreaterThanOrEqual(0);
  });

  it("recover: false reads the page once and keeps the original text", async () => {
    const m = models();
    const result = await recognizePage(page, m, tensor, { recover: false });
    expect(m.calls).toEqual([1]);
    expect(result.lines[0].text).toBe("424-24");
    expect(result.lines[0]).not.toHaveProperty("recovery");
    expect(result.timing).not.toHaveProperty("recover");
  });
});
