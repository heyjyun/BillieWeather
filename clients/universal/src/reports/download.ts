// Download wiring: format menu → export engine (workstream E: exportReport / exportBlock) with the chart
// renderer (workstream C: renderChartSvg + svgToPng) and the platform's font loader → backend.saveFile →
// backend.recordExport (metadata only: format, size, sha256; never the file) → learning signal.
// Exports are generated client-side from the finished Result, so they never recompute a figure.
import { studio } from "@billie/reporting";
import type { ReportsBackend } from "./backend";
import { loadChartRenderer, loadExportEngine, type ChartLabels, type LoadFont, type RenderChart } from "./deps";
import { chartDataset } from "./view/format";
import { sectionChart } from "./view/sectionSpecs";

type ReportDefinition = studio.ReportDefinition;
type ReportResult = studio.ReportResult;
type ExportFormatId = studio.ExportFormatId;

export interface DownloadRequest {
  definition: ReportDefinition;
  result: ReportResult;
  format: ExportFormatId;
  locale: string;
  title: string;
  blockId?: string;
  dataset?: string;
  reportUuid?: string | null;
  snapshotUuid?: string | null;
  labels?: Partial<ChartLabels>;
}

export type DownloadOutcome = { status: "saved"; filename: string } | { status: "cancelled" } | { status: "failed"; code: string };

/** Formats offered for a whole report (registry: scope "report", limited to the template's formats when it has some). */
export function reportFormats(definition: ReportDefinition): ExportFormatId[] {
  const allowed = definition.template ? studio.template(definition.template.id)?.formats : undefined;
  return studio.EXPORT_FORMATS.filter((entry) => entry.scopes.includes("report") && (!allowed || allowed.includes(entry.id))).map((entry) => entry.id);
}

/** Chart images for the export engine, drawn from the same datasets as the screen. */
export function chartRenderer(definition: ReportDefinition, result: ReportResult, locale: string, labels?: Partial<ChartLabels>): RenderChart {
  return async (blockId, size) => {
    const block = definition.blocks.find((candidate) => candidate.id === blockId);
    const data = result.blocks[blockId];
    if (!block || !data) throw new Error(`No data for ${blockId}`);
    let spec: studio.VisualizationSpec;
    let query: studio.Query;
    let dataset: studio.Dataset;
    if (block.type === "chart" && !("section" in data)) {
      spec = block.visualization; query = block.query; dataset = data;
    } else if (block.type === "section" && "section" in data && data.datasets && size.dataset) {
      const chart = sectionChart(block.section, size.dataset);
      const set = data.datasets[size.dataset];
      if (!chart || !set) throw new Error(`No chart for ${blockId}/${size.dataset}`);
      spec = { type: chart.visualization }; query = chart.query; dataset = set;
    } else {
      throw new Error(`No chart for ${blockId}`);
    }
    const { renderChartSvg, svgToPng } = await loadChartRenderer();
    const svg = renderChartSvg({ spec, query, dataset: chartDataset(dataset), currency: result.currency, exponent: result.exponent, locale, theme: "light", labels, animation: false, width: size.width, height: size.height });
    let png: Uint8Array;
    try { png = await svgToPng(svg, size.width, size.height); } catch { png = new Uint8Array(); }
    return { svg, png };
  };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/** Builds the file (no saving): used by the Builder/My Reports integration too. */
export async function buildExport(request: DownloadRequest, loadFont?: LoadFont): Promise<{ bytes: Uint8Array; filename: string; mime: string }> {
  const input = {
    definition: request.definition, result: request.result, locale: request.locale,
    options: request.definition.export ?? {}, renderChart: chartRenderer(request.definition, request.result, request.locale, request.labels),
    loadFont, loadFontLicense: loadFont?.license, brand: { name: "BillieWeather" },
  };
  const { exportBlock, exportReport } = await loadExportEngine();
  return request.blockId
    ? exportBlock(request.format, { ...input, blockId: request.blockId, dataset: request.dataset })
    : exportReport(request.format, input);
}

export async function downloadReport(backend: ReportsBackend, request: DownloadRequest, loadFont?: LoadFont): Promise<DownloadOutcome> {
  const scope = request.blockId ? "block" : "report";
  const record = (status: "completed" | "failed", filename: string, byteSize: number | null, sha256: string | null) =>
    backend.recordExport({
      title: (request.title || "Report").slice(0, 160), format: request.format, scope, filename: filename.slice(0, 200), byteSize, status,
      reportUuid: request.reportUuid ?? null, snapshotUuid: request.snapshotUuid ?? null, sha256, blockKey: request.blockId ?? null,
    }).catch(() => undefined);
  let file: { bytes: Uint8Array; filename: string; mime: string };
  try {
    file = await buildExport(request, loadFont);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code ?? "failed";
    await record("failed", `${(request.title || "report").replace(/[\\/:*?"<>|]+/g, "-")}.${request.format}`, null, null);
    return { status: "failed", code };
  }
  const saved = await backend.saveFile(file.filename, file.bytes, file.mime);
  if (!saved) return { status: "cancelled" };
  await record("completed", file.filename, file.bytes.byteLength, await sha256Hex(file.bytes));
  backend.signal("report_exported", { templateId: request.definition.template?.id, reportUuid: request.reportUuid ?? undefined, format: request.format });
  return { status: "saved", filename: file.filename };
}
