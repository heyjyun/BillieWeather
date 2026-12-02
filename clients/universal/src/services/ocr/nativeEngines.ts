// Native on-device OCR engines reached through Tauri:
// - macOS: Apple Vision, command `ocr_recognize_image` (src-tauri/src/ocr.rs), raw image bytes.
// - iOS (Apple Vision) / Android (ML Kit, bundled models): plugin `billie-ocr`
//   (src-tauri/plugins/billie-ocr), base64 image because mobile plugin arguments are JSON.
// Both return the shared OcrResult contract; nothing is sent over the network.
import { mergeOcrResults, OCR_LANGUAGES, parseOcrResult, type OcrEngine, type OcrImage, type OcrResult } from "@billie/finance-core";

import { randomId } from "../ids";

const VISION_LANGUAGES: Record<string, string> = { en: "en-US", "zh-Hans": "zh-Hans", "zh-Hant": "zh-Hant" };

async function each(images: OcrImage[], signal: AbortSignal | undefined, read: (image: OcrImage) => Promise<OcrResult>, engine: OcrResult["engine"]): Promise<OcrResult> {
  const results: OcrResult[] = [];
  for (const image of images) {
    if (signal?.aborted) {
      results.push({ engine, languages: [], pages: [], errors: [{ page: image.page, code: "cancelled", message: "Cancelled." }], unsupported: [] });
      continue;
    }
    try {
      results.push(await read(image));
    } catch (error) {
      // The native code (a short fixed string, never document content) is kept in the message for diagnostics.
      const reason = typeof error === "string" && /^[a-z_]{1,40}$/.test(error) ? ` (${error})` : "";
      results.push({ engine, languages: [], pages: [], errors: [{ page: image.page, code: signal?.aborted ? "cancelled" : "recognition_failed", message: signal?.aborted ? "Cancelled." : `Text recognition failed${reason}.` }], unsupported: [] });
    }
  }
  const merged = mergeOcrResults(results);
  // Per-page results report the engine they ran; keep it if any page succeeded.
  return { ...merged, engine: results.find((result) => result.engine.id !== "unknown")?.engine ?? engine };
}

// Some native requests can take longer than a user can reasonably wait. Release the
// review UI on cancellation/deadline and ignore an IPC response that arrives afterward.
class DesktopOcrTimeout extends Error {}

/**
 * Errors of `ocr_recognize_image` (src-tauri/src/ocr/vision_process.rs) that mean Apple Vision is not
 * answering right now, rather than that one page is unreadable: the deadline passed (`ocr_timeout`),
 * the one-time model preparation is still running (`ocr_preparing`), too many requests are queued
 * (`ocr_busy`), or Vision could not be prepared in this run (`engine_unavailable`). The remaining
 * pages are not sent to Vision and the whole document is read by the fallback engine. Page-level
 * codes are `ocr_crashed`, `recognition_failed`, `too_large` and `cancelled`.
 */
export const VISION_NOT_ANSWERING = ["ocr_timeout", "ocr_preparing", "ocr_busy", "engine_unavailable"] as const;

const notAnswering = (error: unknown) => error instanceof DesktopOcrTimeout || (VISION_NOT_ANSWERING as readonly unknown[]).includes(error);

function waitForDesktopOcr<T>(response: Promise<T>, cancel: () => void, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => { finish(); cancel(); reject(new Error("OCR cancelled")); };
    const timer = setTimeout(() => { finish(); cancel(); reject(new DesktopOcrTimeout("OCR timed out")); }, 20_000);
    signal?.addEventListener("abort", abort, { once: true });
    response.then((result) => { finish(); resolve(result); }, (error: unknown) => { finish(); reject(error); });
    if (signal?.aborted) abort();
  });
}

export function appleVisionDesktopEngine(fallback?: () => Promise<OcrEngine>): OcrEngine {
  return {
    info: { id: "apple-vision", location: "device", languages: [...OCR_LANGUAGES] },
    async recognize(input) {
      const { images, languages, signal } = input;
      const { invoke } = await import("@tauri-apps/api/core");
      const codes = languages.map((language) => VISION_LANGUAGES[language] ?? language).join(",");
      let timedOut = false;
      const result = await each(images, signal, async (image) => {
        if (timedOut) throw new DesktopOcrTimeout("OCR timed out");
        const job = randomId();
        const cancel = () => { void invoke("ocr_cancel_image", { job }).catch(() => {}); };
        try {
          const response = invoke("ocr_recognize_image", image.bytes, {
            headers: { "x-ocr-languages": codes, "x-ocr-page": String(image.page), "x-ocr-job-id": job },
          });
          return parseOcrResult(await waitForDesktopOcr(response, cancel, signal));
        } catch (error) {
          // e.g. "ocr_preparing": the models are still being prepared on this Mac (first use). That
          // goes on in the background; this batch is read by the fallback engine instead.
          timedOut = notAnswering(error);
          throw error;
        }
      }, { id: "apple-vision", version: "unknown" });
      const failed = new Set(result.errors.filter((error) => error.code === "recognition_failed").map((error) => error.page));
      if (!fallback || signal?.aborted || (!timedOut && failed.size === 0)) return result;
      try {
        const engine = await fallback();
        if (engine.info.location !== "device") return result;
        // Vision is not answering: the whole document is read again, by one engine. Otherwise only the pages
        // it could not read are, and the pages it did read are kept.
        if (timedOut || result.pages.length === 0) return await engine.recognize(input);
        const rest = await engine.recognize({ ...input, images: images.filter((image) => failed.has(image.page)) });
        const merged = mergeOcrResults([{ ...result, errors: result.errors.filter((error) => !failed.has(error.page)) }, rest]);
        return { ...merged, engine: result.engine };
      } catch {
        return result; // the fallback failed too: the pages Vision read stay, the others are reported
      }
    },
  };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

export function mobilePluginEngine(id: "apple-vision" | "mlkit-text-v2"): OcrEngine {
  return {
    info: { id, location: "device", languages: [...OCR_LANGUAGES] },
    async recognize({ images, languages, signal }) {
      const { invoke } = await import("@tauri-apps/api/core");
      const codes = id === "apple-vision" ? languages.map((language) => VISION_LANGUAGES[language] ?? language) : languages;
      return each(images, signal, async (image) => parseOcrResult(await invoke("plugin:billie-ocr|recognize", { image: base64(image.bytes), page: image.page, languages: codes })),
        { id, version: "unknown" });
    },
  };
}
