// Reports 2.0 export engine (docs/architecture/reports-2.md §Export).
//
//   exportReport(format, input) → {bytes, mime, filename}
//   exportBlock(format, {...input, blockId, dataset?}) → {bytes, mime, filename}
//
// Every format renders from the one document model (document.ts). Generated client-side on both
// platforms (no network), so offline desktop export works. Charts come from the injected `renderChart`
// (ECharts, workstream C); CJK/other non-Latin PDF text from the injected `loadFont` (bundled Noto Sans
// CJK subset in packages/reporting/assets/fonts). Work is bounded (EXPORT_LIMITS) and typed errors
// (ExportError) explain refusals.
import type { ExportFormatId } from "../studio/definition";
import { exportFormat } from "../studio/registry";
import { renderCharts } from "./charts";
import { tableCsv } from "./csv";
import { buildDocument, documentTables, isSectionResult, type ReportDocument } from "./document";
import { ExportError } from "./errors";
import { reportHtml } from "./html";
import { reportJson, stableJson, withoutContributors } from "./json";
import { reportXlsx } from "./workbook";
import { reportPdf } from "./pdf";
import { reportDocx } from "./docx";
import { reportPptx } from "./pptx";
import { reportPackage } from "./package";
import { exportFilename, renderChartSafely, sanitizeSvg, utf8, type ExportFile, type ExportInput } from "./shared";

export type { ExportFormatId } from "../studio/definition";
export * from "./errors";
export * from "./labels";
export * from "./document";
export * from "./shared";
export { tableCsv, parseCsv } from "./csv";
export { reportJson, stableJson, publicResult, withoutContributors } from "./json";
export { reportHtml, inlineSvg } from "./html";
export { reportXlsx, columnName } from "./workbook";
export { reportPdf, collectText } from "./pdf";
export * from "./fonts";
export { reportDocx } from "./docx";
export { reportPptx } from "./pptx";
export { reportPackage, reportPackageFiles, type PackageEntry } from "./package";
export { renderCharts, chartKey, chartPlaceholders, type ChartImages } from "./charts";

function mimeOf(format: ExportFormatId): string {
  const entry = exportFormat(format);
  if (!entry) throw new ExportError("unsupported_format", { format });
  return entry.mime;
}

function docFor(input: ExportInput): ReportDocument {
  return buildDocument({ definition: input.definition, result: input.result, locale: input.locale, labels: input.labels, options: input.options, brand: input.brand, generatedAt: input.generatedAt });
}

const file = (doc: ReportDocument, format: ExportFormatId, bytes: Uint8Array, blockId?: string): ExportFile => ({
  bytes, mime: mimeOf(format),
  filename: exportFilename({ title: doc.title, period: doc.period, generatedAt: doc.generatedAt, blockId, extension: exportFormat(format)?.extension ?? format }),
});

export async function exportReport(format: ExportFormatId, input: ExportInput): Promise<ExportFile> {
  const entry = exportFormat(format);
  if (!entry) throw new ExportError("unsupported_format", { format });
  if (!entry.scopes.includes("report")) throw new ExportError("unsupported_scope", { format, scope: "report" });
  const doc = docFor(input);
  switch (format) {
    case "json": return file(doc, format, utf8(reportJson(input.definition, input.result, doc.generatedAt)));
    case "html": return file(doc, format, utf8(reportHtml(doc, await renderCharts(doc, input.renderChart))));
    case "xlsx": return file(doc, format, reportXlsx(doc));
    case "pdf": return file(doc, format, await reportPdf(doc, await renderCharts(doc, input.renderChart), input.loadFont));
    case "docx": return file(doc, format, reportDocx(doc, await renderCharts(doc, input.renderChart)));
    case "pptx": return file(doc, format, reportPptx(doc, await renderCharts(doc, input.renderChart)));
    case "zip": {
      // Inner names stay ASCII ("report.pdf", …) so every unzip tool extracts them, whatever the title.
      const bytes = await reportPackage(doc, await renderCharts(doc, input.renderChart), { definition: input.definition, result: input.result, loadFont: input.loadFont, loadFontLicense: input.loadFontLicense, baseName: "report" });
      return file(doc, format, bytes);
    }
    default: throw new ExportError("unsupported_format", { format });
  }
}

export type BlockExportInput = ExportInput & { blockId: string; /** Section dataset key; defaults to the block's first table. */ dataset?: string };

export async function exportBlock(format: ExportFormatId, input: BlockExportInput): Promise<ExportFile> {
  const entry = exportFormat(format);
  if (!entry) throw new ExportError("unsupported_format", { format });
  if (!entry.scopes.includes("block")) throw new ExportError("unsupported_scope", { format, scope: "block" });
  const block = input.definition.blocks.find((b) => b.id === input.blockId);
  if (!block) throw new ExportError("unknown_block", { blockId: input.blockId });
  const single: ExportInput = { ...input, definition: { ...input.definition, blocks: [block] } };
  const doc = docFor(single);
  const name = input.dataset ? `${input.blockId}-${input.dataset}` : input.blockId;
  switch (format) {
    case "csv": {
      const tables = documentTables(doc).filter((t) => t.blockId === input.blockId && (!input.dataset || t.datasetKey === input.dataset));
      if (!tables.length) throw new ExportError("unknown_block", { blockId: input.blockId, dataset: input.dataset ?? "" });
      return file(doc, format, utf8(tableCsv(tables[0], doc.exponent)), name);
    }
    case "json": {
      const data = input.result.blocks[input.blockId];
      if (!data) throw new ExportError("unknown_block", { blockId: input.blockId });
      // Per-row drill-down contributor ids (opaque record ids) are removed here too, matching the report-scope
      // JSON export (reportJson/publicResult): a block export is never the one place they leak out.
      const body = isSectionResult(data)
        ? input.dataset ? data.datasets?.[input.dataset] ? withoutContributors(data.datasets[input.dataset]) : null
          : { ...data, datasets: data.datasets ? Object.fromEntries(Object.entries(data.datasets).map(([k, d]) => [k, withoutContributors(d)])) : null }
        : withoutContributors(data);
      return file(doc, format, utf8(stableJson({ block, calculationVersion: input.result.calculationVersion, data: body, generatedAt: doc.generatedAt })), name);
    }
    case "xlsx": return file(doc, format, reportXlsx(doc), name);
    case "pdf": return file(doc, format, await reportPdf(doc, await renderCharts(doc, input.renderChart), input.loadFont), name);
    case "svg": case "png": {
      if (!input.renderChart) throw new ExportError("chart_renderer_missing", { blockId: input.blockId });
      const chart = await renderChartSafely(input.renderChart, input.blockId, { width: 960, height: 540, dataset: input.dataset ?? null });
      if (!chart) throw new ExportError("chart_renderer_missing", { blockId: input.blockId });
      return file(doc, format, format === "png" ? chart.png : utf8(`<?xml version="1.0" encoding="UTF-8"?>\n${sanitizeSvg(chart.svg).trim()}\n`), name);
    }
    default: throw new ExportError("unsupported_format", { format });
  }
}
