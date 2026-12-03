// Paste (Financial Data Hub, spec §7): pasted rows go through the exact same universal import
// pipeline as an uploaded file (packages/finance-core/src/universal/pipeline.ts createDraft) — the
// same header/column detection, the same mapping proposal, the same per-row status, and the same
// ImportPreview/commitDraft used by Import.tsx. Nothing here parses or guesses a value on its own;
// pasted text that is not recognized as delimited rows throws the same ImportPipelineError Import.tsx
// already shows (unsupported_format, not_text, …), never a fabricated row.
import { createDraft, type ImportContext, type ImportDraft } from "@billie/finance-core";
import type { Currency } from "@billie/shared-types";

export async function createPastedDraft(text: string, context: ImportContext, chosenCurrency: Currency): Promise<ImportDraft> {
  const ctx = { ...context, deviceCurrency: context.deviceCurrency ?? chosenCurrency };
  return createDraft(new TextEncoder().encode(text), "pasted-rows.csv", ctx);
}
