// OCR engine contract v2: the unified result stays a superset of the v1 result, structured errors
// carry no free text, and v1 engines keep working through the adapter. Synthetic data only.
import {
  adaptLegacyEngine, checkOcrImage, garbledNumericTokens, hasGarbledNumericToken, isGarbledNumericToken, checkOcrPageCount, describeLegacyEngine, OCR_DOCUMENT_POLICY, ocrImageDimensions, OCR_CONFIDENCE_NOTE, OCR_ENGINE_ERROR_CODES, OCR_ENGINE_ID, OcrEngineError, ocrFamilyForId, parseOcrResult,
  toOcrEngineError, unifyOcrPage, unifyOcrResults, type OcrEngine, type OcrLine, type OcrPage, type OcrResult,
} from "../src/index";

const line = (text: string, x: number, y: number, extra: Partial<OcrLine> = {}): OcrLine => ({ text, x, y, width: text.length * 10, height: 20, confidence: 0.9, words: [], ...extra });
const page = (number: number, lines: OcrLine[]): OcrPage => ({ page: number, width: 600, height: 800, rotation: 0, lines });
const result = (id: string, pages: OcrPage[], extra: Partial<OcrResult> = {}): OcrResult => ({ engine: { id, version: "1" }, languages: ["en"], pages, errors: [], unsupported: [], ...extra });

describe("parseOcrResult and the optional v2 fields", () => {
  it("keeps well-formed polygons, languages and block indexes and drops malformed ones", () => {
    const parsed = parseOcrResult({
      engine: { id: "x", version: "1" }, languages: ["en"], errors: [], unsupported: [],
      pages: [{
        page: 1, width: 10, height: 10, rotation: 0, language: "zh-Hans",
        lines: [
          { ...line("a", 0, 0), polygon: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], language: "en", block: 2 },
          { ...line("b", 0, 30), polygon: [{ x: 0, y: 0 }, { x: "5", y: 0 }, { x: 5, y: 5 }], language: "not a language!", block: -1 },
        ],
      }],
    });
    expect(parsed.pages[0].language).toBe("zh-Hans");
    expect(parsed.pages[0].lines[0]).toMatchObject({ polygon: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], language: "en", block: 2 });
    expect(Object.keys(parsed.pages[0].lines[1]).sort()).toEqual(["confidence", "height", "text", "width", "words", "x", "y"]);
  });

  it("leaves a v1 result exactly as it was", () => {
    const v1 = result("x", [page(1, [line("TOTAL", 10, 10)])]);
    expect(parseOcrResult(v1)).toEqual(v1);
  });
});

describe("unified result", () => {
  it("derives reading order, blocks and text without reordering or changing the v1 fields", () => {
    // Engine order is bottom-up and right-to-left; one printed row is two observations.
    const source = page(1, [line("7.00", 300, 151), line("Croissant", 10, 150), line("SHOP", 10, 10), line("TOTAL", 10, 300), line("7.00", 300, 300)]);
    const unified = unifyOcrPage(source, "fake");
    expect(unified.lines.map((item) => item.text)).toEqual(source.lines.map((item) => item.text));
    expect(unified.lines.map((item) => item.order)).toEqual([2, 1, 0, 3, 4]);
    expect(unified.blocks.map((block) => block.text)).toEqual(["SHOP", "Croissant\n7.00", "TOTAL\n7.00"]);
    expect(unified.text).toBe("SHOP\n\nCroissant\n7.00\n\nTOTAL\n7.00");
    expect(unified.blocks[1]).toMatchObject({ x: 10, y: 150, width: 330, height: 21 });
    expect(parseOcrResult(result("fake", [unified])).pages[0].lines.map(({ text, x, y }) => ({ text, x, y }))).toEqual(source.lines.map(({ text, x, y }) => ({ text, x, y })));
  });

  it("uses the engine's own order and blocks when the engine supplies them", () => {
    const unified = unifyOcrPage(page(1, [line("second", 10, 40, { block: 0 }), line("first", 10, 10, { block: 0 }), line("other", 10, 44, { block: 1 })]), "fake", "engine");
    expect(unified.lines.map((item) => item.order)).toEqual([0, 1, 2]);
    expect(unified.blocks.map((block) => block.text)).toEqual(["second\nfirst", "other"]);
  });

  it("merges engines page by page: the first reader keeps a page, missing pages make the result partial", () => {
    const vision = result("apple-vision", [page(1, [line("one", 0, 0, { language: "en" })])]);
    const tesseract = result("tesseract-js", [page(1, [line("dup", 0, 0)]), page(3, [line("three", 0, 0)])], { unsupported: ["word_confidence"], scriptVariants: { "zh-Hans": [], "zh-Hant": [] } });
    const unified = unifyOcrResults([{ result: vision }, { result: tesseract }], {
      requestedPages: [1, 2, 3], attempts: [], durationMs: 12, errors: [{ page: 2, code: "recognition_failed", message: "Text recognition failed." }],
    });
    expect(unified.contract).toBe(2);
    expect(unified.engine.id).toBe("apple-vision");
    expect(unified.pages.map((item) => [item.page, item.engine])).toEqual([[1, "apple-vision"], [3, "tesseract-js"]]);
    expect(unified.text).toBe("one\fthree");
    expect(unified.partial).toBe(true);
    expect(unified.missingPages).toEqual([2]);
    expect(unified.detectedLanguages).toEqual(["en"]);
    expect(unified.unsupported).toEqual(["word_confidence"]);
    expect(unified.scriptVariants).toBeUndefined();
    expect(unified.warnings).toContain("script_variants_dropped");
    expect(unified.confidence).toEqual({ calibrated: false, note: OCR_CONFIDENCE_NOTE });
    // Still a v1 result for everything downstream.
    expect(parseOcrResult(unified).pages.map((item) => item.page)).toEqual([1, 3]);
  });

  it("keeps both Chinese readings when one engine read the whole document", () => {
    const variants = { "zh-Hans": [page(1, [line("简", 0, 0)])], "zh-Hant": [page(1, [line("繁", 0, 0)])] };
    const unified = unifyOcrResults([{ result: result("tesseract-js", [page(1, [line("简", 0, 0)])], { scriptVariants: variants }) }], { requestedPages: [1], attempts: [], durationMs: 1 });
    expect(unified.scriptVariants).toEqual(variants);
    expect(unified.partial).toBe(false);
  });
});

describe("structured errors", () => {
  it("has a code, a phase, a retry hint and the engine, and no free text", () => {
    for (const code of OCR_ENGINE_ERROR_CODES) {
      const error = new OcrEngineError(code, { engine: "fake" });
      expect(error.message).toBe(`ocr_${code}`);
      expect(["init", "recognize", "cancel"]).toContain(error.phase);
      expect(typeof error.retryable).toBe("boolean");
    }
    expect(new OcrEngineError("recognize_timeout").retryable).toBe(true);
    expect(new OcrEngineError("disabled").retryable).toBe(false);
    expect(new OcrEngineError("circuit_open", { retryAfterMs: 500 }).retryAfterMs).toBe(500);
    expect(new OcrEngineError("cancelled").name).toBe("AbortError");
    expect(new OcrEngineError("crashed").name).toBe("OcrEngineError");
  });

  it("wraps whatever an engine throws without copying its message", () => {
    const wrapped = toOcrEngineError(new Error("/Users/someone/Statements/chase-4521.pdf: 1,234.56"), "fake", "recognize");
    expect(wrapped).toMatchObject({ code: "recognize_failed", engine: "fake", phase: "recognize", message: "ocr_recognize_failed" });
    expect(JSON.stringify({ ...wrapped, message: wrapped.message })).not.toMatch(/Statements|1,234/);
    expect(toOcrEngineError("ocr_timeout", "fake", "init").code).toBe("init_failed");
    expect(toOcrEngineError(Object.assign(new Error("x"), { name: "AbortError" }), "fake", "recognize").code).toBe("cancelled");
    expect(toOcrEngineError(new OcrEngineError("crashed"), "fake", "recognize")).toMatchObject({ code: "crashed", engine: "fake" });
  });
});

describe("v1 engines through the adapter", () => {
  it("describes a v1 engine and guesses its family", () => {
    expect(ocrFamilyForId("apple-vision")).toBe("apple-vision");
    expect(ocrFamilyForId("apple-vision", "ios")).toBe("mobile");
    expect(ocrFamilyForId("mlkit-text-v2", "android")).toBe("mlkit"); // own family: never on by default (D-23)
    expect(ocrFamilyForId("mlkit-text-v2")).toBe("mlkit");
    expect(ocrFamilyForId("tesseract-js", "android")).toBe("custom");
    expect(ocrFamilyForId("tesseract-js")).toBe("tesseract");
    expect(ocrFamilyForId("tesseract-js", "web")).toBe("browser");
    expect(ocrFamilyForId("onnx-ppocr-v5")).toBe("onnx");
    expect(ocrFamilyForId("fake-device-ocr")).toBe("custom");
    expect(describeLegacyEngine({ id: "tesseract-js", location: "device", languages: ["en"] }, { version: "7" })).toMatchObject({ id: "tesseract-js", family: "tesseract", version: "7", languages: ["en"] });
    for (const id of ["apple-vision", "tesseract-js", "mlkit-text-v2", "fake-device-ocr", "test"]) expect(id).toMatch(OCR_ENGINE_ID);
    expect("Chase statement.pdf").not.toMatch(OCR_ENGINE_ID);
  });

  it("loads lazily, passes the request through and aborts the engine's signal on cancel", async () => {
    let loads = 0;
    let seen: AbortSignal | undefined;
    const v1: OcrEngine = {
      info: { id: "fake", location: "device", languages: ["en"] },
      recognize: ({ signal }) => new Promise((_, reject) => { seen = signal; signal?.addEventListener("abort", () => reject(Object.assign(new Error("stop"), { name: "AbortError" }))); }),
    };
    const engine = adaptLegacyEngine(async () => { loads += 1; return v1; }, describeLegacyEngine(v1.info));
    expect(await engine.available()).toBe(true);
    expect((await engine.health()).status).toBe("uninitialized");
    await Promise.all([engine.initialize(), engine.initialize()]);
    expect(loads).toBe(1);
    expect((await engine.health()).status).toBe("ready");
    const pending = engine.recognize({ images: [{ page: 1, bytes: new Uint8Array([1]), kind: "png" }], languages: ["en"], documentType: "receipt" });
    await Promise.resolve();
    await Promise.resolve();
    await engine.cancel?.();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(seen?.aborted).toBe(true);
    await engine.shutdown();
    expect((await engine.health()).status).toBe("uninitialized");
  });

  it("refuses a loader that returns a cloud engine", async () => {
    const engine = adaptLegacyEngine(async () => ({ info: { id: "cloud", location: "cloud", languages: [] }, recognize: async () => result("cloud", []) }), describeLegacyEngine({ id: "cloud", location: "device", languages: [] }));
    await expect(engine.initialize()).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("document-size policy", () => {
  const png = (width: number, height: number) => {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, width);
    new DataView(bytes.buffer).setUint32(20, height);
    return bytes;
  };
  const jpeg = (width: number, height: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0]);
  const webpX = (width: number, height: number) => {
    const bytes = new Uint8Array(30);
    bytes.set([..."RIFF"].map((c) => c.charCodeAt(0)), 0);
    bytes.set([..."WEBPVP8X"].map((c) => c.charCodeAt(0)), 8);
    bytes.set([(width - 1) & 255, ((width - 1) >> 8) & 255, (width - 1) >> 16, (height - 1) & 255, ((height - 1) >> 8) & 255, (height - 1) >> 16], 24);
    return bytes;
  };
  const gif = new Uint8Array([..."GIF89a"].map((c) => c.charCodeAt(0)).concat([0x20, 0x03, 0x58, 0x02]));

  it("reads dimensions from headers without decoding", () => {
    expect(ocrImageDimensions(png(1200, 1600))).toEqual({ width: 1200, height: 1600 });
    expect(ocrImageDimensions(jpeg(4032, 3024))).toEqual({ width: 4032, height: 3024 });
    expect(ocrImageDimensions(webpX(8064, 6048))).toEqual({ width: 8064, height: 6048 });
    expect(ocrImageDimensions(gif)).toEqual({ width: 800, height: 600 });
    expect(ocrImageDimensions(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("refuses a decompression bomb from its header, admits a 48 MP photo, and limits bytes and pages", () => {
    expect(checkOcrImage(png(10_000, 10_000))).toBe("too_many_pixels"); // ~100 KB file, 100 MP decoded
    expect(checkOcrImage(png(1, 40_000))).toBe("too_many_pixels"); // passes the area check, not the side check
    expect(checkOcrImage(webpX(8064, 6048))).toBeNull();
    expect(checkOcrImage(jpeg(4032, 3024))).toBeNull();
    expect(checkOcrImage(new Uint8Array(OCR_DOCUMENT_POLICY.maxBytes + 1))).toBe("too_large_bytes");
    expect(checkOcrImage(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]))).toBeNull(); // HEIC: engines must check
    // E-1: junk bytes before the frame marker (decoders skip them) must not hide a huge frame.
    const padded = (width: number, height: number) => { const b = jpeg(width, height); return new Uint8Array([...b.slice(0, 8), 0x00, 0x00, ...b.slice(8)]); };
    expect(ocrImageDimensions(padded(60_000, 60_000))).toEqual({ width: 60_000, height: 60_000 });
    expect(checkOcrImage(padded(60_000, 60_000))).toBe("too_many_pixels");
    expect(checkOcrImage(padded(4032, 3024))).toBeNull();
    // A JPEG with no readable frame size is refused, not decoded blind.
    expect(checkOcrImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66]))).toBe("too_many_pixels");
    expect(checkOcrPageCount(5, "receipt")).toBeNull();
    expect(checkOcrPageCount(6, "receipt")).toBe("too_many_pages");
    expect(checkOcrPageCount(50, "statement")).toBeNull();
    expect(new OcrEngineError("too_large")).toMatchObject({ retryable: false, phase: "recognize" });
  });
});

describe("native error codes", () => {
  it("are kept on page errors when well formed and dropped otherwise", () => {
    const parsed = parseOcrResult({ pages: [], errors: [
      { page: 1, code: "recognition_failed", message: "x", native: "ocr_crashed" },
      { page: 2, code: "recognition_failed", message: "x", native: "ZXQ MERCHANT 1,234.56" },
      { page: 3, code: "recognition_failed", message: "x" },
    ] });
    expect(parsed.errors).toEqual([{ page: 1, code: "recognition_failed", message: "x", native: "ocr_crashed" }, { page: 2, code: "recognition_failed", message: "x" }, { page: 3, code: "recognition_failed", message: "x" }]);
  });
});

describe("garbled numeric tokens", () => {
  it("recognises amounts whose digits were replaced by letters (benchmark examples)", () => {
    for (const token of ["36,237.9łł", "52.175,3ą", "$36,237.9łł", "(52.175,3ą)", "-12,204.5ó", "1,2O4.50", "12,3l5.00", "14.521,O0", "1'234.5é"]) expect(isGarbledNumericToken(token), token).toBe(true);
    expect(garbledNumericTokens("Closing balance 36,237.9łł USD on 2026-11-30")).toEqual(["36,237.9łł"]);
    expect(hasGarbledNumericToken("TOTAL 52.175,3ą")).toBe(true);
  });

  it("leaves identifiers, units, dates, clean amounts and CJK counters alone", () => {
    for (const token of ["ABC123", "INV-2026-01", "12kg", "12.5kg", "1.5kg", "36,237.90", "52.175,30", "$1,204.50", "(12.00)", "12.Mar.2026", "02.Jan.24", "10.30am",
      "1,234.56円", "12.5元", "3.5万", "US$36,237.90", "Q4.2026", "café", "Zażółć", "4521", "2026-11-30", "v1.2", "A4", "3x", "", "łł"]) expect(isGarbledNumericToken(token), token).toBe(false);
    expect(hasGarbledNumericToken("ZXQ MERCHANT 4521 TOTAL 1,234.56")).toBe(false);
  });
});
