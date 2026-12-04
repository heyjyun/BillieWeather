// On-device recognition for account screenshots in the Accounts & Assets assistant (desktop and
// mobile apps). It implements `AccountBackend.recognize`: the picked or dropped screenshot is read by
// this device's OCR (`ocrEngine("account_screenshot")`, the orchestrator facade; never a server), and
// the recognised lines are returned as text. The assistant then turns that text into proposals with
// `screenshotProposals` (services/accountScreenshot.ts: the balance comes from finance-core's
// readAccountScreenshot and is never a credit limit or available credit) and shows its review step;
// nothing is written before the person confirms (`createAccounts`). This module never touches the
// ledger.
//
// Availability: `accountScreenshotRecognizer()` is undefined when OCR or the account_screenshot
// workflow is off in this build (Production default), so the backend has no `recognize` and the
// assistant shows no screenshot affordance; behaviour is then exactly as before.
import type { OcrEngine } from "@billie/finance-core";
import { BackendError, type RecognizeProgress } from "./backend";
import { recordOcrCorrections } from "../components/ocr/corrections";
import { initOcrEngine, ocrEngine } from "../services/ocrEngine";
import { ocrWorkflowEnabled } from "../services/ocrFeature";
import { readLocalDocument, ReceiptError, type RecognitionEvent, type RecognitionListener } from "../services/ocr/readLocalDocument";

/** Same limit as the shared policy for account screenshots (finance-core ocr/policy.ts). */
export const ACCOUNT_SCREENSHOT_PAGE_LIMIT = 5;

export type AccountScreenshotRecognizer = (file: File, signal?: AbortSignal, onProgress?: (event: RecognizeProgress) => void) => Promise<string>;

export interface AccountScreenshotOcrOptions {
  /** Test seam; defaults to this platform's on-device OCR for the account_screenshot workflow. */
  getEngine?: () => Promise<OcrEngine | null>;
  /** Overrides the build flag (tests). */
  enabled?: boolean;
  onPage?: (page: number, total: number) => void;
  onEvent?: RecognitionListener;
}

const deviceEngine = async () => ocrEngine("account_screenshot") ?? await initOcrEngine("account_screenshot");

function backendError(error: unknown, signal?: AbortSignal): BackendError {
  if (signal?.aborted) return new BackendError("aborted");
  if (error instanceof ReceiptError) {
    switch (error.code) {
      case "cancelled": return new BackendError("aborted");
      case "ocr_unavailable": return new BackendError("unavailable");
      case "too_large": case "unsupported": case "pdf_unreadable": return new BackendError("invalid");
      default: return new BackendError("failed");
    }
  }
  return new BackendError("failed");
}

/**
 * Reads one account screenshot on this device and returns its lines as text (one printed row per
 * line). A screen without any text gives "" (the assistant then proposes nothing). A cancelled read
 * rejects with BackendError "aborted", no engine with "unavailable", a refused file with "invalid",
 * any other failure with "failed"; in every case nothing is proposed and nothing is written.
 */
export async function recognizeAccountScreenshot(file: File, signal?: AbortSignal, options: AccountScreenshotOcrOptions = {}): Promise<string> {
  if (!(options.enabled ?? ocrWorkflowEnabled("account_screenshot"))) throw new BackendError("unavailable");
  if (signal?.aborted) throw new BackendError("aborted");
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    throw backendError(error, signal);
  }
  try {
    const read = await readLocalDocument(bytes, file.name, options.getEngine ?? deviceEngine, ACCOUNT_SCREENSHOT_PAGE_LIMIT, signal,
      options.onPage, options.onEvent, "account_screenshot");
    if (signal?.aborted) throw new BackendError("aborted");
    // Every recognised row is kept, whatever the engine's confidence: the financial reader decides
    // which figure is which, and the person reviews it.
    return read.lines.map((line) => line.text).join("\n");
  } catch (error) {
    if (error instanceof BackendError) throw error;
    if (error instanceof ReceiptError && error.code === "no_text" && !signal?.aborted) return "";
    throw backendError(error, signal);
  }
}

/** The assistant's view of a recognition event: pages, the backup method, an unverified reading. */
export function progressOf(event: RecognitionEvent): RecognizeProgress | null {
  switch (event.type) {
    case "page": return { type: "page", page: event.page, total: event.total };
    case "fallback": return { type: "fallback" };
    case "warning": return event.code === "unverified_reading" ? { type: "unverified" } : null;
    default: return null;
  }
}

/**
 * The values for `AccountBackend.recognize` and `AccountBackend.recordCorrection`: both undefined when
 * OCR or the account_screenshot workflow is off in this build, so no screenshot button is shown and
 * nothing changes. The engine that read the last screenshot is remembered (its id only) so that the
 * confirmed review's correction counts go to that engine's statistics.
 */
export function accountScreenshotOcr(options: AccountScreenshotOcrOptions = {}): { recognize?: AccountScreenshotRecognizer; recordCorrection?: (fields: number, changed: number) => void } {
  if (!(options.enabled ?? ocrWorkflowEnabled("account_screenshot"))) return {};
  let engine: string | null = null;
  return {
    recognize: (file, signal, onProgress) => {
      engine = null;
      return recognizeAccountScreenshot(file, signal, {
        ...options,
        onEvent: (event) => {
          options.onEvent?.(event);
          if (event.type === "engine") engine = event.id;
          const progress = progressOf(event);
          if (progress) onProgress?.(progress);
        },
      });
    },
    recordCorrection: (fields, changed) => { recordOcrCorrections(engine, "account_screenshot", { fields, changed }); },
  };
}

/** `AccountBackend.recognize` alone (see accountScreenshotOcr); undefined when OCR is off in this build. */
export function accountScreenshotRecognizer(options: AccountScreenshotOcrOptions = {}): AccountScreenshotRecognizer | undefined {
  return accountScreenshotOcr(options).recognize;
}
