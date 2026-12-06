// Blurred decimal point recovery (Stage F, Agent A4). On a blurred page the recogniser sometimes
// reads the decimal point of an amount as a hyphen (`82,525-38`, `-43-20`). finance-core refuses such
// text as unreadable, so the row is reviewed with no amount. (A decimal comma read as the grouping
// point, `60.143.53`, is also unreadable in finance-core; sharpened re-reads did not fix it on the
// synthetic set, so it is not a candidate here and simply stays in review.) This module gives the reviewer a value
// back, and only when the model itself supports it:
//
//   1. A line is a candidate only when it holds an amount-shaped token with a hyphen for a decimal
//      mark: digits with a grouping separator, three or more digits, or a leading sign, before
//      `-dd` / `-d` / `-ddd` at the end of the token. Plain dates such as `08-02` are not candidates.
//   2. The line's crop is sharpened (contrast stretch + unsharp mask) and recognised again by the
//      same model. Text is never edited by this module.
//   3. The re-read is accepted only when it is identical to the first reading except that every
//      suspicious mark became a decimal separator (`.` or `,`) different from the token's
//      grouping separator, and the re-read's confidence is at least RECOVERY_MIN_CONFIDENCE.
//      Several sharpened views must agree (RECOVERY_MIN_VOTES) and none may offer another reading.
//      Anything else (a different digit, a remaining hyphen, a lower-confidence reading) keeps the
//      original text, which stays unreadable and reviewed.
//   4. An accepted re-read keeps its line in review: its confidence is capped at
//      RECOVERED_CONFIDENCE, below finance-core's LOW_CONFIDENCE (0.9), and the line carries
//      `recovery: { original, method }` so the change is traceable. A recovered amount is a
//      suggestion for the reviewer, never a confident value.
import type { BgrImage } from "./pipeline";

/** Confidence given to a recovered line: below LOW_CONFIDENCE (0.9), so the row is still reviewed. */
export const RECOVERED_CONFIDENCE = 0.85;
/** The sharpened re-read must be at least this confident to be offered at all. */
export const RECOVERY_MIN_CONFIDENCE = 0.9;
/** At most this many lines per page are re-read (bounded cost on a page full of hyphenated codes). */
export const RECOVERY_MAX_LINES = 24;

export interface RecoveryTrace { original: string; method: "decimal_reread" }

// sign? then (grouped digits | 3+ digits | 1-2 digits after a sign) then the hyphen and 1-3 decimals, then the end of the token. A hyphen right
// after the decimals (2026-03-01) makes it a date or a code, so it is not a candidate.
const CANDIDATE = /(^|[\s(+$€£¥₩₹])([-−]?)(\d{1,3}(?:[,.'\u00a0]\d{3})+|\d{3,}|\d{1,2})-(\d{1,3})(?=$|[\s)%]|CR|DR)/gu;

interface Span { mark: number; group: string | null; integer: string }

/** Positions (index into `text`) of the impossible decimal marks of amount-shaped tokens. */
export function suspiciousDecimalMarks(text: string): number[] {
  return spans(text).map((span) => span.mark);
}

function spans(text: string): Span[] {
  const out: Span[] = [];
  for (const match of text.matchAll(CANDIDATE)) {
    const [, lead, sign, integer] = match;
    const start = (match.index ?? 0) + lead.length;
    const group = /[,.'\u00a0]/.exec(integer)?.[0] ?? null;
    const signed = sign !== "" || lead === "(" || lead === "+";
    // Two digits on both sides with no sign or grouping is a date or a code (08-02, 12-31): not a candidate.
    if (!group && integer.length < 3 && !signed) continue;
    // A year and a month (2026-03) is a date.
    if (!group && !signed && /^(19|20)\d\d$/.test(integer) && match[4].length === 2 && Number(match[4]) >= 1 && Number(match[4]) <= 12) continue;
    out.push({ mark: start + sign.length + integer.length, group, integer });
  }
  return out;
}

/**
 * The accepted recovered text, or null. `reread` must equal `original` except that each suspicious
 * mark is now a decimal separator that is not the token's own grouping separator.
 */
export function acceptDecimalReread(original: string, reread: string): string | null {
  const candidates = spans(original);
  if (candidates.length === 0 || reread.length !== original.length) return null;
  const marks = new Map(candidates.map((span) => [span.mark, span]));
  for (let i = 0; i < original.length; i += 1) {
    const span = marks.get(i);
    if (!span) { if (reread[i] !== original[i]) return null; continue; }
    const mark = reread[i];
    if (mark !== "." && mark !== ",") return null;
    if (span.group && span.group === mark) return null; // 1,234,56 is not a decimal reading
    if (!span.group && mark === "," && span.integer.length > 3) return null;
  }
  return reread;
}

// ------------------------------------------------------------------ image
/** 1-D Gaussian kernel (odd length, radius ceil(3 sigma)), normalised. */
function gaussianKernel(sigma: number): Float64Array {
  const radius = Math.max(1, Math.ceil(3 * sigma));
  const kernel = new Float64Array(2 * radius + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) { kernel[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += kernel[i + radius]; }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  return kernel;
}

/** Separable Gaussian blur with replicated borders. */
export function gaussianBlur(image: BgrImage, sigma: number): BgrImage {
  const { width, height, data } = image;
  const kernel = gaussianKernel(sigma);
  const radius = (kernel.length - 1) / 2;
  const tmp = new Float32Array(data.length);
  const out = new Float32Array(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < 3; c += 1) {
        let acc = 0;
        for (let k = -radius; k <= radius; k += 1) acc += data[(y * width + Math.min(width - 1, Math.max(0, x + k))) * 3 + c] * kernel[k + radius];
        tmp[(y * width + x) * 3 + c] = acc;
      }
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < 3; c += 1) {
        let acc = 0;
        for (let k = -radius; k <= radius; k += 1) acc += tmp[(Math.min(height - 1, Math.max(0, y + k)) * width + x) * 3 + c] * kernel[k + radius];
        out[(y * width + x) * 3 + c] = acc;
      }
    }
  }
  return { width, height, data: out };
}

/**
 * Contrast stretch (the darkest 1 % to black, the lightest 1 % to white, on luminance) followed by an
 * unsharp mask: out = in + amount * (in - blur(in, sigma)), clamped to 0..255.
 */
export function sharpenCrop(image: BgrImage, sigma = 1.6, amount = 1.6): BgrImage {
  const count = image.width * image.height;
  const luminance = new Float32Array(count);
  for (let i = 0; i < count; i += 1) luminance[i] = 0.114 * image.data[i * 3] + 0.587 * image.data[i * 3 + 1] + 0.299 * image.data[i * 3 + 2];
  const sorted = Float32Array.from(luminance).sort();
  const low = sorted[Math.floor(0.01 * (count - 1))];
  const high = sorted[Math.ceil(0.99 * (count - 1))];
  const scale = high - low > 8 ? 255 / (high - low) : 1;
  const offset = high - low > 8 ? low : 0;
  const stretched = new Float32Array(image.data.length);
  for (let i = 0; i < image.data.length; i += 1) stretched[i] = Math.min(255, Math.max(0, (image.data[i] - offset) * scale));
  const base: BgrImage = { width: image.width, height: image.height, data: stretched };
  const blurred = gaussianBlur(base, sigma);
  const out = new Float32Array(stretched.length);
  for (let i = 0; i < out.length; i += 1) out[i] = Math.min(255, Math.max(0, stretched[i] + amount * (stretched[i] - blurred.data[i])));
  return { width: image.width, height: image.height, data: out };
}

/** Adds white rows above and below (a fraction of the height each): the text is seen at a smaller scale. */
export function padVertical(image: BgrImage, fraction: number): BgrImage {
  const pad = Math.round(image.height * fraction);
  const height = image.height + 2 * pad;
  const data = new Float32Array(image.width * height * 3).fill(255);
  data.set(image.data, pad * image.width * 3);
  return { width: image.width, height, data };
}

/** Darkens mid-tones (out = 255 * (in / 255) ^ g): faint, spread-out strokes gain weight. */
export function gammaCrop(image: BgrImage, g: number): BgrImage {
  const data = new Float32Array(image.data.length);
  for (let i = 0; i < data.length; i += 1) data[i] = 255 * Math.pow(Math.min(255, Math.max(0, image.data[i])) / 255, g);
  return { width: image.width, height: image.height, data };
}

/**
 * The independent views of a crop that are re-read. Chosen on the blurred synthetic statement
 * (tools/ocr-bench, RESULTS.md section 13): each view alone flips between readings; agreement of at
 * least RECOVERY_MIN_VOTES of them is required.
 */
export const RECOVERY_VIEWS: ReadonlyArray<(crop: BgrImage) => BgrImage> = [
  (crop) => sharpenCrop(crop, 1, 1),
  (crop) => padVertical(sharpenCrop(crop, 1, 1), 0.2),
  (crop) => gammaCrop(crop, 2),
  (crop) => sharpenCrop(crop, 1.6, 1.6),
  (crop) => sharpenCrop(crop, 3, 1.5),
];
/** Views that must agree on the same accepted reading, with no view accepting a different one. */
export const RECOVERY_MIN_VOTES = 2;

export interface Reading { text: string; confidence: number }

/**
 * For each candidate reading, re-reads sharpened views of its crop and returns the recovered reading
 * (confidence capped at RECOVERED_CONFIDENCE, with its trace) or undefined (keep the original).
 * `reread` recognises crops with the page's recogniser, results in input order.
 */
export async function recoverDecimalPoints(readings: readonly Reading[], crops: readonly BgrImage[], reread: (crops: BgrImage[]) => Promise<Reading[]>): Promise<Array<(Reading & { recovery: RecoveryTrace }) | undefined>> {
  const out: Array<(Reading & { recovery: RecoveryTrace }) | undefined> = new Array(readings.length).fill(undefined);
  const candidates = readings.map((reading, index) => (suspiciousDecimalMarks(reading.text).length > 0 ? index : -1)).filter((index) => index >= 0).slice(0, RECOVERY_MAX_LINES);
  if (candidates.length === 0) return out;
  const views = candidates.flatMap((index) => RECOVERY_VIEWS.map((view) => view(crops[index])));
  const reads = await reread(views);
  candidates.forEach((index, k) => {
    const original = readings[index].text;
    const accepted = new Map<string, number>();
    let conflicting = false;
    for (let v = 0; v < RECOVERY_VIEWS.length; v += 1) {
      const reading = reads[k * RECOVERY_VIEWS.length + v];
      if (reading.confidence < RECOVERY_MIN_CONFIDENCE) continue;
      const text = acceptDecimalReread(original, reading.text);
      if (text === null) continue;
      accepted.set(text, (accepted.get(text) ?? 0) + 1);
    }
    if (accepted.size > 1) conflicting = true;
    const [[text, votes] = ["", 0]] = [...accepted];
    if (conflicting || votes < RECOVERY_MIN_VOTES) return;
    out[index] = { text, confidence: Math.min(RECOVERED_CONFIDENCE, readings[index].confidence), recovery: { original, method: "decimal_reread" } };
  });
  return out;
}
