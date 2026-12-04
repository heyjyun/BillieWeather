// The Builder's and My Reports' integration points with the other Reports 2.0 workstreams, in one place:
//   A  useReport (facts fetch + engine run, cached) and ReportView (definition + result, screen/print)
//   C  compatibleVisualizations (chart compatibility for a query)
//   E  exportReport / exportBlock (bytes for a format)
//   F  resolve (Level 0/1 deterministic natural-language resolution)
// The Reports Studio passes the real implementations through <ReportsIntegrationsProvider> (or the
// `integrations` prop). Anything not provided falls back to an honest default: the shared validate.ts
// compatibility rules for visualizations, an outline preview without figures, and "unavailable" for
// resolution and export. Nothing is ever faked.
import { createContext, useContext, useMemo, type ComponentType, type ReactNode } from "react";
import type { studio } from "@billie/reporting";
import type { ReportsBackend, ResolveOutcome, SavedReport } from "../backend";
import { visualizationOptions, type VisualizationOption } from "./model";

type ReportDefinition = studio.ReportDefinition;
type ReportResult = studio.ReportResult;

export interface ReportViewProps {
  definition: ReportDefinition;
  result: ReportResult | null;
  mode: "screen" | "print";
  locale: string;
  loading?: boolean;
}

export interface ReportState { result: ReportResult | null; loading: boolean; error: unknown }

export interface ResolveContext { locale: string; today: string; personalTemplates: SavedReport[]; features: string[] }

export interface ExportRequest { definition: ReportDefinition; result: ReportResult; format: studio.ExportFormatId; locale: string; blockId?: string }
export interface ExportOutput { bytes: Uint8Array; filename: string; mime: string }

export interface ReportsIntegrations {
  /** F: Level 0/1 deterministic resolution; null/undefined result = nothing matched. */
  resolve?: (text: string, context: ResolveContext) => ResolveOutcome | null | Promise<ResolveOutcome | null>;
  /** C: every visualization with whether it fits the query and why not. */
  compatibleVisualizations: (query: studio.Query) => VisualizationOption[];
  /**
   * A: the result for a definition. The Builder passes a definition whose identity only changes when the
   * data it needs changes (model.ts dataKey), so switching a visualization never refetches or recomputes.
   */
  useReport: (backend: ReportsBackend, definition: ReportDefinition | null) => ReportState;
  /** A: the shared report renderer. */
  ReportView?: ComponentType<ReportViewProps>;
  /** E: whole-report and single-block export. */
  exportReport?: (request: ExportRequest) => Promise<ExportOutput>;
  exportBlock?: (request: ExportRequest & { blockId: string }) => Promise<ExportOutput>;
}

const noReport = (): ReportState => ({ result: null, loading: false, error: null });

export const DEFAULT_INTEGRATIONS: ReportsIntegrations = {
  compatibleVisualizations: visualizationOptions,
  useReport: noReport,
};

const Context = createContext<Partial<ReportsIntegrations>>({});

export function ReportsIntegrationsProvider({ value, children }: { value: Partial<ReportsIntegrations>; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Context integrations, overridden by an explicit prop, over the defaults. */
export function useIntegrations(override?: Partial<ReportsIntegrations>): ReportsIntegrations {
  const context = useContext(Context);
  return useMemo(() => ({ ...DEFAULT_INTEGRATIONS, ...context, ...override }), [context, override]);
}

async function sha256(bytes: Uint8Array): Promise<string | null> {
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

export type ExportOutcome = "saved" | "cancelled" | "unavailable" | "failed";

/**
 * Exports a report (or one block) from a FINISHED result — a snapshot's stored result is passed as is and
 * never recomputed — saves it, records it in export history (metadata only) and emits report_exported.
 */
export async function exportAndRecord(
  backend: ReportsBackend, integrations: ReportsIntegrations,
  input: { definition: ReportDefinition; result: ReportResult; format: studio.ExportFormatId; title: string; blockId?: string; reportUuid: string | null; snapshotUuid: string | null },
): Promise<ExportOutcome> {
  const exporter = input.blockId ? integrations.exportBlock : integrations.exportReport;
  if (!exporter) return "unavailable";
  const record = (status: "completed" | "failed", filename: string, byteSize: number | null, hash: string | null) =>
    backend.recordExport({
      title: input.title.slice(0, 160) || "Report", format: input.format, scope: input.blockId ? "block" : "report", filename: filename.slice(0, 200),
      byteSize, status, reportUuid: input.reportUuid, snapshotUuid: input.snapshotUuid, sha256: hash, blockKey: input.blockId ?? null,
    }).catch(() => undefined);
  let output: ExportOutput;
  try {
    output = await exporter({ definition: input.definition, result: input.result, format: input.format, locale: backend.locale(), blockId: input.blockId } as ExportRequest & { blockId: string });
  } catch {
    await record("failed", `${input.title || "report"}.${input.format}`.replace(/[\\/]/g, "-"), null, null);
    return "failed";
  }
  const saved = await backend.saveFile(output.filename, output.bytes, output.mime);
  if (!saved) return "cancelled";
  await record("completed", output.filename, output.bytes.byteLength, await sha256(output.bytes));
  backend.signal("report_exported", { reportUuid: input.reportUuid ?? undefined, format: input.format });
  return "saved";
}
