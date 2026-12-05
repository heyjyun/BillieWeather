// Local OCR statistics (no sensitive fields, bounded, persisted), the capability controls, and
// platform detection. Synthetic data only.
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import { detectOcrPlatform } from "../../src/services/ocr/orchestrator/platform";
import { MAX_STAT_BUCKETS, MAX_STATS_BYTES, OcrStats, type OcrStatsStorage } from "../../src/services/ocr/orchestrator/stats";
import { ocrDocumentTypeEnabled, ocrEngineFamilyEnabled, ocrWorkflowEnabled, resolveOcrCapabilities } from "../../src/services/ocrFeature";
import { crashes, fakeEngine, ManualClock, request, SECRET_TEXT, slow } from "./helpers";

function memory(initial: string | null = null): OcrStatsStorage & { value: string | null; writes: number } {
  const store = { value: initial, writes: 0, read: () => store.value, write: (value: string) => { store.value = value; store.writes += 1; } };
  return store;
}

describe("local statistics", () => {
  it("never contain document text, file names, amounts or engine messages", async () => {
    const clock = new ManualClock();
    const storage = memory();
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock, stats: new OcrStats(storage) });
    orchestrator.register(fakeEngine("aa", clock, { init: "throw" }).engine, { priority: 0 });
    orchestrator.register(fakeEngine("bb", clock, { recognize: crashes }).engine, { priority: 1 });
    orchestrator.register(fakeEngine("cc", clock, { recognize: slow("cc", 1_234) }).engine, { priority: 2 });
    const pending = orchestrator.recognize({ ...request([1, 2]), images: request([1, 2]).images.map((image) => ({ ...image, bytes: new TextEncoder().encode(`Chase-statement-4521.pdf ${SECRET_TEXT}`) })) });
    await clock.advance(1_234);
    const result = await pending;
    expect(result.text).toContain("1,234.56"); // the result carries the text; the statistics must not
    const stored = storage.value ?? "";
    expect(stored).not.toMatch(/ZXQ|MERCHANT|TOTAL|4521|1,234\.56|1234\.56|Chase|statement-|\.pdf|Users|onnx|models/);
    const allowed = new Set(["schema", "buckets", "engine", "documentType", "languages", "count", "successes", "partials", "failures", "timeouts", "cancellations", "pages",
      "latency", "maxMs", "initCount", "initTotalMs", "correctionFields", "correctionChanged", "touched"]);
    const keys = new Set<string>();
    JSON.parse(stored, (key, value) => { if (key && !/^\d+$/.test(key)) keys.add(key); return value; });
    expect([...keys].filter((key) => !allowed.has(key))).toEqual([]);
    const strings: string[] = [];
    JSON.parse(stored, (_key, value) => { if (typeof value === "string") strings.push(value); return value; });
    expect(new Set(strings)).toEqual(new Set(["aa", "bb", "cc", "receipt", "en+zh-Hans+zh-Hant"]));
    const cc = new OcrStats(memory(stored)).summary().find((bucket) => bucket.engine === "cc");
    expect(cc).toMatchObject({ count: 1, successRate: 1, p50Ms: 1_234, p99Ms: 1_234 });
  });

  it("replaces keys it cannot vouch for and clamps values", () => {
    const stats = new OcrStats(null);
    stats.record({ engine: "Chase statement.pdf", documentType: "ZXQ invoice 1,234.56", languages: ["en", "<script>", "1,234.56"] }, "success", { latencyMs: 10, pages: 1 });
    stats.recordCorrection({ engine: "aa", documentType: "receipt", languages: ["en"] }, 4, 9);
    const [odd, corrected] = stats.snapshot();
    expect(odd).toMatchObject({ engine: "other", documentType: "other", languages: "en" });
    expect(corrected).toMatchObject({ correctionFields: 4, correctionChanged: 4 });
    expect(stats.summary()[1].correctionRate).toBe(1);
  });

  it("is bounded in buckets and bytes, evicting the least recently updated", () => {
    const storage = memory();
    const stats = new OcrStats(storage);
    for (let index = 0; index < MAX_STAT_BUCKETS + 20; index += 1) stats.record({ engine: `engine-${index}`, documentType: "receipt", languages: ["en"] }, "success", { latencyMs: index, pages: 1 });
    stats.record({ engine: "engine-25", documentType: "receipt", languages: ["en"] }, "success", { latencyMs: 1 });
    const engines = stats.snapshot().map((bucket) => bucket.engine);
    expect(engines.length).toBe(MAX_STAT_BUCKETS);
    expect(engines).not.toContain("engine-0");
    expect(engines).toContain("engine-67");
    expect((storage.value ?? "").length).toBeLessThanOrEqual(MAX_STATS_BYTES);
  });

  it("survives unreadable or tampered storage", () => {
    expect(new OcrStats(memory("{not json")).snapshot()).toEqual([]);
    const tampered = JSON.stringify({ schema: 1, buckets: [{ engine: "aa", documentType: "receipt", languages: "en", count: "ZXQ 1,234.56", text: SECRET_TEXT, latency: [1] }] });
    const [bucket] = new OcrStats(memory(tampered)).snapshot();
    expect(bucket).toMatchObject({ engine: "aa", count: 0 });
    expect(JSON.stringify(bucket)).not.toContain("ZXQ");
    const broken = { read: () => { throw new Error("blocked"); }, write: () => { throw new Error("full"); } };
    const stats = new OcrStats(broken);
    expect(() => stats.record({ engine: "aa", documentType: "receipt", languages: [] }, "failed", { latencyMs: 1 })).not.toThrow();
  });
});

describe("capability controls", () => {
  it("are all off unless the overall switch is exactly \"1\", whatever else is set", () => {
    for (const value of [undefined, "", "0", "true", "yes", " 1", "1 "]) {
      const capabilities = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: value, VITE_BILLIE_OCR_WORKFLOWS: "all", VITE_BILLIE_OCR_ENGINES: "all" });
      expect(capabilities.enabled).toBe(false);
      expect(Object.values(capabilities.workflows).some(Boolean)).toBe(false);
      expect(Object.values(capabilities.engines).some(Boolean)).toBe(false);
      expect(ocrEngineFamilyEnabled("custom", capabilities)).toBe(false);
      expect(ocrDocumentTypeEnabled("generic", capabilities)).toBe(false);
    }
  });

  it("default to every workflow and every engine family except ONNX and ML Kit when on", () => {
    const capabilities = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1" });
    expect(capabilities).toEqual({
      enabled: true,
      workflows: { receipt: true, account_screenshot: true, scanned_pdf: true },
      engines: { "apple-vision": true, onnx: false, tesseract: true, browser: true, mobile: true, mlkit: false },
    });
    expect(ocrEngineFamilyEnabled("custom", capabilities)).toBe(true);
    expect(ocrEngineFamilyEnabled("mlkit", capabilities)).toBe(false);
  });

  it("turn ML Kit on only when it is named: never by default or by \"all\" (D-23)", () => {
    const all = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "all" });
    expect(all.engines).toEqual({ "apple-vision": true, onnx: true, tesseract: true, browser: true, mobile: true, mlkit: false });
    expect(resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "all,mlkit" }).engines.mlkit).toBe(true);
    const named = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: " MLKit " });
    expect(named.engines).toEqual({ "apple-vision": false, onnx: false, tesseract: false, browser: false, mobile: false, mlkit: true });
    expect(named.enabled).toBe(true);
    expect(resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "0", VITE_BILLIE_OCR_ENGINES: "mlkit" }).engines.mlkit).toBe(false);
  });

  it("narrow workflows and engines by name, case-insensitively, ignoring unknown names", () => {
    const capabilities = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_WORKFLOWS: " Receipt , scanned_pdf, bogus", VITE_BILLIE_OCR_ENGINES: "onnx,TESSERACT,cloud" });
    expect(capabilities.workflows).toEqual({ receipt: true, account_screenshot: false, scanned_pdf: true });
    expect(capabilities.engines).toEqual({ "apple-vision": false, onnx: true, tesseract: true, browser: false, mobile: false, mlkit: false });
    expect(ocrWorkflowEnabled("account_screenshot", capabilities)).toBe(false);
    expect(ocrDocumentTypeEnabled("statement", capabilities)).toBe(true);
    expect(ocrDocumentTypeEnabled("account_screenshot", capabilities)).toBe(false);
    expect(ocrDocumentTypeEnabled("generic", capabilities)).toBe(true);
  });

  it("turn OCR off as a whole when no workflow or no engine family is left", () => {
    expect(resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_WORKFLOWS: "none" }).enabled).toBe(false);
    expect(resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "none" }).enabled).toBe(false);
    const nothing = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "cloud" });
    expect(nothing.enabled).toBe(false);
    expect(Object.values(nothing.workflows).some(Boolean)).toBe(false);
  });
});

describe("platform detection", () => {
  const ua = {
    mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15",
    windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120",
    linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15",
    iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    android: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
  };
  it("maps the shell and user agent to a platform as ocrEngine.ts always did", () => {
    expect(detectOcrPlatform({ tauri: false, userAgent: ua.mac, maxTouchPoints: 0 })).toBe("web");
    expect(detectOcrPlatform({ tauri: true, userAgent: ua.mac, maxTouchPoints: 0 })).toBe("macos");
    expect(detectOcrPlatform({ tauri: true, userAgent: ua.mac, maxTouchPoints: 5 })).toBe("ios"); // iPadOS
    expect(detectOcrPlatform({ tauri: true, userAgent: ua.iphone, maxTouchPoints: 5 })).toBe("ios");
    expect(detectOcrPlatform({ tauri: true, userAgent: ua.android, maxTouchPoints: 5 })).toBe("android");
    expect(detectOcrPlatform({ tauri: true, userAgent: ua.windows, maxTouchPoints: 0 })).toBe("windows");
    expect(detectOcrPlatform({ tauri: true, userAgent: ua.linux, maxTouchPoints: 0 })).toBe("linux");
  });
});
