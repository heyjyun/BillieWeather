// The desktop Vision adapter's reaction to every native error code (src-tauri/src/ocr/vision_process.rs),
// with the Tauri command stubbed and a counting fallback engine: "Vision is not answering" codes must
// send the WHOLE document to the fallback and stop calling Vision; page-level codes must re-read only
// the failed pages; cancellation must be acknowledged within 1 s and reach the native side.
// Matrix rows R-1, R-6, R-7. Independent of Agent 1's tests (written from the Rust error list).
import type { OcrEngine, OcrImage, OcrResult } from "@billie/finance-core";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const { appleVisionDesktopEngine } = await import("../../src/services/ocr/nativeEngines");

const images: OcrImage[] = [1, 2, 3].map((page) => ({ page, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, page]), kind: "png" }));
const pageResult = (page: number, id: string): OcrResult => ({
  engine: { id, version: "qa" }, languages: ["en"], errors: [], unsupported: [],
  pages: [{ page, width: 10, height: 10, rotation: 0, lines: [{ text: `${id} p${page}`, confidence: 0.9, x: 0, y: 0, width: 5, height: 5, words: [] }] }],
});

function fallback() {
  const pages: number[][] = [];
  const engine: OcrEngine = {
    info: { id: "qa-fallback", location: "device", languages: ["en"] },
    recognize: async ({ images: asked }) => {
      pages.push(asked.map((image) => image.page));
      return { engine: { id: "qa-fallback", version: "qa" }, languages: ["en"], errors: [], unsupported: [], pages: asked.map((image) => pageResult(image.page, "qa-fallback").pages[0]) };
    },
  };
  return { engine, pages };
}

/** Native side: page 2 rejects with `code`, other pages succeed. */
function visionRejectingPage2(code: string) {
  const calls: number[] = [];
  invoke.mockReset().mockImplementation(async (command: string, _bytes: unknown, options?: { headers: Record<string, string> }) => {
    if (command !== "ocr_recognize_image") return undefined;
    const page = Number(options!.headers["x-ocr-page"]);
    calls.push(page);
    if (page === 2) throw code;
    return pageResult(page, "apple-vision");
  });
  return calls;
}

describe("desktop Vision adapter: native error codes", () => {
  it.each(["ocr_timeout", "ocr_preparing", "ocr_busy", "engine_unavailable"])("%s: Vision is not called again and the fallback reads the whole document", async (code) => {
    const calls = visionRejectingPage2(code);
    const { engine, pages } = fallback();
    const result = await appleVisionDesktopEngine(async () => engine).recognize({ images, languages: ["en"] });
    expect(calls).toEqual([1, 2]);
    expect(pages).toEqual([[1, 2, 3]]);
    expect(result.errors).toEqual([]);
    expect(result.pages.map((page) => page.page)).toEqual([1, 2, 3]);
  });

  it.each(["ocr_crashed", "recognition_failed", "too_large"])("%s: only the failed page is re-read; Vision's pages are kept", async (code) => {
    const calls = visionRejectingPage2(code);
    const { engine, pages } = fallback();
    const result = await appleVisionDesktopEngine(async () => engine).recognize({ images, languages: ["en"] });
    expect(calls).toEqual([1, 2, 3]);
    expect(pages).toEqual([[2]]);
    expect(result.errors).toEqual([]);
    expect(result.pages.map((page) => page.lines[0].text)).toEqual(["apple-vision p1", "qa-fallback p2", "apple-vision p3"]);
  });

  it("a page Vision refuses as too large (> 60 MP, reported in the result) is NOT handed to the fallback", async () => {
    invoke.mockReset().mockImplementation(async (command: string, _bytes: unknown, options?: { headers: Record<string, string> }) => {
      if (command !== "ocr_recognize_image") return undefined;
      const page = Number(options!.headers["x-ocr-page"]);
      if (page === 2) return { engine: { id: "apple-vision", version: "qa" }, languages: ["en"], pages: [], unsupported: [], errors: [{ page: 2, code: "too_large", message: "The image has too many pixels." }] };
      return pageResult(page, "apple-vision");
    });
    const { engine, pages } = fallback();
    const result = await appleVisionDesktopEngine(async () => engine).recognize({ images, languages: ["en"] });
    // Re-reading it with Tesseract, which has no pixel limit (D-01), would undo Vision's refusal.
    expect(pages).toEqual([]);
    expect(result.errors.map((error) => error.code)).toEqual(["too_large"]);
  });

  it("cancellation is acknowledged within 1 s, reaches the native side, and does not start the fallback", async () => {
    invoke.mockReset().mockImplementation(async (command: string) => (command === "ocr_recognize_image" ? new Promise(() => {}) : undefined));
    const { engine, pages } = fallback();
    const controller = new AbortController();
    const running = appleVisionDesktopEngine(async () => engine).recognize({ images, languages: ["en"], signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const aborted = Date.now();
    controller.abort();
    const result = await running;
    expect(Date.now() - aborted).toBeLessThanOrEqual(1_000);
    expect(invoke.mock.calls.some(([command]) => command === "ocr_cancel_image")).toBe(true);
    expect(result.errors.every((error) => error.code === "cancelled")).toBe(true);
    expect(pages).toEqual([]);
  });
});
