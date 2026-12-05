// OCR capability controls (docs/architecture/ocr/OCR_ARCHITECTURE.md §4), resolved once from
// build-time env:
//   VITE_BILLIE_OCR_ENABLED    "1" turns OCR on. Anything else (or unset) turns EVERYTHING off.
//   VITE_BILLIE_OCR_WORKFLOWS  receipt,account_screenshot,scanned_pdf | all | none   (default all)
//   VITE_BILLIE_OCR_ENGINES    apple-vision,onnx,tesseract,browser,mobile,mlkit | all | none
//                              (default every family except onnx and mlkit; "all" never includes
//                              mlkit, which must be named: ML Kit sends usage metrics to Google)
// Production builds leave VITE_BILLIE_OCR_ENABLED unset, so OCR stays off there.
import type { OcrDocumentType, OcrEngineFamily } from "@billie/finance-core";

export const OCR_WORKFLOWS = ["receipt", "account_screenshot", "scanned_pdf"] as const;
export type OcrWorkflow = (typeof OCR_WORKFLOWS)[number];

/** Engine families that have their own switch; "custom" (tests, experiments) follows the overall switch. */
export const OCR_ENGINE_SWITCHES = ["apple-vision", "onnx", "tesseract", "browser", "mobile", "mlkit"] as const;
export type OcrEngineSwitch = (typeof OCR_ENGINE_SWITCHES)[number];
export const DEFAULT_OCR_ENGINES: readonly OcrEngineSwitch[] = ["apple-vision", "tesseract", "browser", "mobile"];
/**
 * Families that are on only when named in the list, never through the default or "all": ML Kit (Android)
 * uploads usage metrics to Google with no documented opt-out, so it needs an explicit decision and a
 * disclosure (docs/progress/OCR_PROGRAM.md 2026-12-02; DECISIONS.md D-23).
 */
export const EXPLICIT_ONLY_OCR_ENGINES: readonly OcrEngineSwitch[] = ["mlkit"];

/** `scanned_pdf` covers scanned statement PDFs and statement photos in Import. */
export const WORKFLOW_DOCUMENT_TYPE: Record<OcrWorkflow, OcrDocumentType> = { receipt: "receipt", account_screenshot: "account_screenshot", scanned_pdf: "statement" };

export const OCR_ENV = { enabled: "VITE_BILLIE_OCR_ENABLED", workflows: "VITE_BILLIE_OCR_WORKFLOWS", engines: "VITE_BILLIE_OCR_ENGINES" } as const;

export interface OcrCapabilities {
  /** Overall switch, and at least one workflow and one engine family on. */
  enabled: boolean;
  workflows: Readonly<Record<OcrWorkflow, boolean>>;
  engines: Readonly<Record<OcrEngineSwitch, boolean>>;
}

function list<T extends string>(raw: unknown, known: readonly T[], fallback: readonly T[], explicitOnly: readonly T[] = []): Set<T> {
  if (typeof raw !== "string" || raw.trim() === "") return new Set(fallback);
  const names = raw.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (names.includes("none")) return new Set();
  if (names.includes("all")) return new Set(known.filter((name) => names.includes(name) || !(explicitOnly as readonly string[]).includes(name)));
  return new Set(known.filter((name) => names.includes(name)));
}

export function resolveOcrCapabilities(env: Record<string, unknown>): OcrCapabilities {
  const overall = env[OCR_ENV.enabled] === "1";
  const workflows = list(env[OCR_ENV.workflows], OCR_WORKFLOWS, OCR_WORKFLOWS);
  const engines = list(env[OCR_ENV.engines], OCR_ENGINE_SWITCHES, DEFAULT_OCR_ENGINES, EXPLICIT_ONLY_OCR_ENGINES);
  const workflowFlags = Object.fromEntries(OCR_WORKFLOWS.map((name) => [name, overall && workflows.has(name)])) as Record<OcrWorkflow, boolean>;
  const engineFlags = Object.fromEntries(OCR_ENGINE_SWITCHES.map((name) => [name, overall && engines.has(name)])) as Record<OcrEngineSwitch, boolean>;
  const enabled = overall && Object.values(workflowFlags).some(Boolean) && Object.values(engineFlags).some(Boolean);
  return Object.freeze({
    enabled,
    workflows: Object.freeze(enabled ? workflowFlags : (Object.fromEntries(OCR_WORKFLOWS.map((name) => [name, false])) as Record<OcrWorkflow, boolean>)),
    engines: Object.freeze(enabled ? engineFlags : (Object.fromEntries(OCR_ENGINE_SWITCHES.map((name) => [name, false])) as Record<OcrEngineSwitch, boolean>)),
  });
}

export const OCR_CAPABILITIES: OcrCapabilities = resolveOcrCapabilities(import.meta.env as Record<string, unknown>);

/** Kept for existing consumers: true when any OCR is on in this build. */
export const OCR_ENABLED = OCR_CAPABILITIES.enabled;

export function ocrWorkflowEnabled(workflow: OcrWorkflow, capabilities: OcrCapabilities = OCR_CAPABILITIES): boolean {
  return capabilities.workflows[workflow];
}

export function ocrEngineFamilyEnabled(family: OcrEngineFamily, capabilities: OcrCapabilities = OCR_CAPABILITIES): boolean {
  return family === "custom" ? capabilities.enabled : capabilities.engines[family];
}

/** A "generic" request is allowed when any workflow is on. */
export function ocrDocumentTypeEnabled(documentType: OcrDocumentType, capabilities: OcrCapabilities = OCR_CAPABILITIES): boolean {
  if (documentType === "generic") return capabilities.enabled;
  return OCR_WORKFLOWS.some((workflow) => WORKFLOW_DOCUMENT_TYPE[workflow] === documentType && capabilities.workflows[workflow]);
}
