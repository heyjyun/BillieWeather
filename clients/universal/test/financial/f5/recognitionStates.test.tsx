// @vitest-environment jsdom
// Stage F (F5): the recognition states every OCR entry point shares. readLocalDocument reports the OCR
// layer's automatic fallback and unverified readings (as events and on the result); the statement
// import's engine wrapper does the same without touching the request or result; the progress reducer
// keeps them; the notice shows them after the read; the correction signal records counts only, never
// values, and nothing for text-layer or typed documents. Fake on-device engines, synthetic data.
import { cleanup, render, screen } from "@testing-library/react";
import type { OcrEngine, OcrResult } from "@billie/finance-core";
import { observedEngine, readLocalDocument, recognitionWarnings, type RecognitionEvent } from "../../../src/services/ocr/readLocalDocument";
import { advance, START } from "../../../src/components/ocr/progress";
import { RecognitionNotices } from "../../../src/components/ocr/Recognition";
import { accountScreenshotOcr, progressOf } from "../../../src/accounts/screenshotOcr";
import { screenshotCorrections } from "../../../src/accounts/AccountAssistant";
import { I18nProvider } from "../../../src/i18n";
import { recognitionCopy } from "../../../src/i18n/recognition";
import { pageMessages } from "../../../src/accounts/pageMessages";

const stats = vi.hoisted(() => ({ recordCorrection: vi.fn() }));
vi.mock("../../../src/services/ocrEngine", async (original) => ({ ...(await original<object>()), ocrStatistics: () => stats }));
const { countCorrections, recordOcrCorrections } = await import("../../../src/components/ocr/corrections");

afterEach(() => { cleanup(); stats.recordCorrection.mockReset(); });

const PNG = (() => { const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]); new DataView(b.buffer).setUint32(16, 800); new DataView(b.buffer).setUint32(20, 600); return b; })();
const result = (warnings: string[] = [], id = "ppocr-v6"): OcrResult & { warnings: string[] } => ({
  engine: { id, version: "1.0" }, languages: ["en"], unsupported: [], errors: [], warnings,
  pages: [{ page: 1, width: 800, height: 600, rotation: 0, lines: [{ text: "TOTAL 12.50", x: 0, y: 0, width: 200, height: 20, confidence: 0.9, words: [] }] }],
});
function engine(answer: (request: { onEvent?: (event: unknown) => void }) => Promise<unknown>): OcrEngine {
  return { info: { id: "apple-vision", location: "device", languages: ["en"] }, recognize: vi.fn(answer) } as unknown as OcrEngine;
}

describe("readLocalDocument reports how a document was read", () => {
  it("a reading finished by the on-device backup method and partly unverified: events and result warnings", async () => {
    const events: RecognitionEvent[] = [];
    const read = await readLocalDocument(PNG, "r.png", async () => engine(async ({ onEvent }) => {
      onEvent?.({ type: "fallback" });
      onEvent?.({ type: "engine", id: "ppocr-v6", version: "1.0" });
      onEvent?.({ type: "engine", id: "<script>" }); // malformed: dropped
      return result(["fallback_used", "unverified_reading", "language_unsupported:ko"]);
    }), 5, undefined, undefined, (event) => events.push(event), "receipt");
    expect(read.warnings).toEqual(["fallback_used", "unverified_reading"]);
    expect(read.engine).toBe("ppocr-v6");
    expect(events).toContainEqual({ type: "fallback" });
    expect(events).toContainEqual({ type: "warning", code: "unverified_reading" });
    expect(events).toContainEqual({ type: "page", page: 1, total: 1 });
    expect(events.some((event) => event.type === "engine" && event.id === "<script>")).toBe(false);
    const progress = events.reduce(advance, START);
    expect(progress).toMatchObject({ fallback: true, unverified: true, page: 1, total: 1, engine: "ppocr-v6 1.0" });
  });

  it("an ordinary reading carries no warnings and no notice", async () => {
    const events: RecognitionEvent[] = [];
    const read = await readLocalDocument(PNG, "r.png", async () => engine(async () => result([], "apple-vision")), 5, undefined, undefined, (event) => events.push(event));
    expect(read.warnings).toBeUndefined();
    const progress = events.reduce(advance, START);
    expect(progress).toMatchObject({ fallback: false, unverified: false });
    render(<I18nProvider><RecognitionNotices progress={progress} /></I18nProvider>);
    expect(document.querySelector("[data-recognition-notice]")).toBeNull();
  });

  it("recognitionWarnings keeps only the known warnings", () => {
    expect(recognitionWarnings({ warnings: ["unverified_reading", "x", 3] })).toEqual(["unverified_reading"]);
    expect(recognitionWarnings(null)).toEqual([]);
    expect(recognitionWarnings({ warnings: "fallback_used" })).toEqual([]);
  });
});

describe("observedEngine (statement import) passes recognition through untouched", () => {
  it("forwards page, fallback and unverified events; the request and the result are the same objects", async () => {
    const raw = result(["unverified_reading"]);
    const inner = engine(async ({ onEvent }) => { onEvent?.({ type: "page", page: 2, total: 3 }); onEvent?.({ type: "page", page: 9, total: 3 }); onEvent?.({ type: "fallback" }); return raw; });
    const events: RecognitionEvent[] = [];
    const wrapped = observedEngine(inner, (event) => events.push(event));
    expect(wrapped.info.id).toBe("apple-vision");
    const images = [{ page: 2, bytes: PNG, kind: "png" as const }];
    expect(await wrapped.recognize({ images, languages: ["en"] })).toBe(raw);
    expect((inner.recognize as ReturnType<typeof vi.fn>).mock.calls[0][0].images).toBe(images);
    expect(events).toEqual([{ type: "page", page: 2, total: 3 }, { type: "fallback" }, { type: "warning", code: "unverified_reading" }]);
    expect(observedEngine(inner)).toBe(inner); // no listener: the engine itself
  });
});

describe("the notice after a read", () => {
  it.each(["en", "es", "ja", "ko", "zh-CN", "zh-TW"] as const)("is translated in %s", (locale) => {
    const copy = recognitionCopy[locale];
    expect(copy.stage.fallbackUsed).toBeTruthy();
    expect(copy.stage.unverified).toBeTruthy();
    expect(copy.reasons.unverified_reading).toBeTruthy();
    const page = pageMessages[locale].assistant;
    expect(page.ocrFallback && page.ocrUnverified && page.ocrPage.includes("{page}") && page.ocrPage.includes("{total}")).toBeTruthy();
  });

  it("names the backup method and the unverified reading", () => {
    localStorage.setItem("billie.locale", "en");
    render(<I18nProvider><RecognitionNotices progress={{ fallback: true, unverified: true }} /></I18nProvider>);
    expect(screen.getByRole("status").getAttribute("data-recognition-notice")).toBe("fallback unverified");
    expect(screen.getByText(/on-device backup method/)).toBeTruthy();
    expect(screen.getByText(/couldn't be double-checked/)).toBeTruthy();
  });
});

describe("correction signal (local OCR statistics, counts only)", () => {
  it("counts the values recognition filled in and how many the person changed", () => {
    const first = { merchant: "BLUE BOTTLE", total: "12.50", tax: "", tip: "1.00" };
    expect(countCorrections(first, { merchant: "Blue Bottle Coffee", total: "12.50 ", tax: "0.90", tip: "1.00" }, ["merchant", "total", "tax", "tip"])).toEqual({ fields: 3, changed: 1 });
  });

  it("records for an OCR engine, never for a PDF text layer, typed values or a malformed id", () => {
    expect(recordOcrCorrections("apple-vision", "receipt", { fields: 5, changed: 2 })).toBe(true);
    expect(stats.recordCorrection).toHaveBeenCalledWith({ engine: "apple-vision", documentType: "receipt", languages: ["en", "zh-Hans", "zh-Hant"] }, 5, 2);
    expect(recordOcrCorrections("ppocr-v6 1.0", "statement", { fields: 3, changed: 9 })).toBe(true);
    expect(stats.recordCorrection).toHaveBeenLastCalledWith(expect.objectContaining({ engine: "ppocr-v6", documentType: "statement" }), 3, 3);
    for (const id of ["pdf-text", "manual", "", null, "Bad Engine!"]) expect(recordOcrCorrections(id, "receipt", { fields: 4, changed: 1 })).toBe(false);
    expect(recordOcrCorrections("apple-vision", "receipt", { fields: 0, changed: 0 })).toBe(false);
    expect(stats.recordCorrection).toHaveBeenCalledTimes(2);
    // Nothing but counts reaches the statistics.
    expect(JSON.stringify(stats.recordCorrection.mock.calls)).not.toMatch(/BLUE|12\.50/);
  });

  it("account screenshots: progress mapping, the engine that read it, and corrections of the saved proposals", async () => {
    expect(progressOf({ type: "page", page: 1, total: 2 })).toEqual({ type: "page", page: 1, total: 2 });
    expect(progressOf({ type: "warning", code: "unverified_reading" })).toEqual({ type: "unverified" });
    expect(progressOf({ type: "stage", stage: "reading" })).toBeNull();
    const ocr = accountScreenshotOcr({ enabled: true, getEngine: async () => engine(async ({ onEvent }) => { onEvent?.({ type: "fallback" }); return result(["fallback_used"], "ppocr-v6"); }) });
    const seen: unknown[] = [];
    const file = new File([PNG as BlobPart], "card.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => PNG.buffer.slice(0) });
    expect(await ocr.recognize!(file, undefined, (event) => seen.push(event))).toContain("TOTAL 12.50");
    expect(seen).toContainEqual({ type: "fallback" });
    ocr.recordCorrection!(6, 1);
    expect(stats.recordCorrection).toHaveBeenCalledWith(expect.objectContaining({ engine: "ppocr-v6", documentType: "account_screenshot" }), 6, 1);
    expect(accountScreenshotOcr({ enabled: false })).toEqual({});

    const proposal = { key: "a", name: "Chase card", institution: "Chase", type: "credit_card", currency: "USD", amount: "800.00", last4: "4821", date: "", duplicateOf: null, include: true };
    expect(screenshotCorrections([proposal], [{ ...proposal, amount: "880.00", name: "Chase Sapphire" }])).toEqual({ fields: 6, changed: 2 });
    expect(screenshotCorrections([proposal], [{ ...proposal, include: false }])).toEqual({ fields: 0, changed: 0 });
  });
});
