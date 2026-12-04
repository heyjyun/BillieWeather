// ZIP report package: the report as PDF and XLSX, every table as CSV, every rendered chart as a sanitized
// SVG, the definition and the (public) result as JSON, and a README listing every file in the package
// with a translated description. All parts come from the same document model and chart renders, so
// they agree with each other. Stored (uncompressed) entries via the shared zip writer.
import type { ReportDefinition } from "../studio/definition";
import type { ReportResult } from "../studio/facts";
import { zipStored } from "../zip";
import { chartKey, chartPlaceholders, type ChartImages } from "./charts";
import { tableCsv } from "./csv";
import { documentTables, subtitleLine, type ReportDocument } from "./document";
import { publicResult, stableJson } from "./json";
import { collectText, reportPdf } from "./pdf";
import { needsUnicodeFont, REPORT_FONT_LICENSE_FILE } from "./fonts";
import { sanitizeSvg, slug, utf8, type LoadFont } from "./shared";
import { reportXlsx } from "./workbook";

export interface PackageEntry { name: string; description: string }
export interface PackageInput { definition: ReportDefinition; result: ReportResult; loadFont?: LoadFont; loadFontLicense?: () => Promise<string>; baseName: string }

const pad = (n: number) => String(n).padStart(2, "0");
/** ASCII-only part names (block ids are usually ASCII already; anything else becomes "-"). */
const part = (text: string) => slug(text.replace(/[^A-Za-z0-9]+/g, "-"), 50);

/** The files the package holds, in order (README.txt first). */
export async function reportPackageFiles(doc: ReportDocument, charts: ChartImages, input: PackageInput): Promise<Array<{ name: string; data: Uint8Array; description: string }>> {
  const R = doc.labels.readme.files;
  const files: Array<{ name: string; data: Uint8Array; description: string }> = [];
  files.push({ name: `${input.baseName}.pdf`, data: await reportPdf(doc, charts, input.loadFont), description: R.pdf });
  // The PDF embedded the bundled OFL font: its licence travels with it (when the platform supplies it).
  if (input.loadFontLicense && needsUnicodeFont(collectText(doc))) {
    const license = await input.loadFontLicense().catch(() => "");
    if (license.trim()) files.push({ name: `fonts/${REPORT_FONT_LICENSE_FILE}`, data: utf8(license), description: R.license });
  }
  files.push({ name: `${input.baseName}.xlsx`, data: reportXlsx(doc), description: R.xlsx });
  documentTables(doc).forEach((table, i) => {
    files.push({ name: `tables/${pad(i + 1)}-${part(table.datasetKey ? `${table.blockId}-${table.datasetKey}` : table.blockId)}.csv`, data: utf8(tableCsv(table, doc.exponent)), description: `${R.csv} (${table.title})` });
  });
  const seen = new Set<string>();
  for (const chart of chartPlaceholders(doc)) {
    const key = chartKey(chart);
    const image = charts.get(key);
    if (!image || seen.has(key)) continue;
    seen.add(key);
    files.push({ name: `charts/${pad(seen.size)}-${part(chart.datasetKey ? `${chart.blockId}-${chart.datasetKey}` : chart.blockId)}.svg`, data: utf8(`<?xml version="1.0" encoding="UTF-8"?>\n${sanitizeSvg(image.svg).trim()}\n`), description: `${R.svg} (${chart.title})` });
  }
  files.push({ name: "definition.json", data: utf8(stableJson(input.definition)), description: R.definition });
  files.push({ name: "result.json", data: utf8(stableJson({ calculationVersion: input.result.calculationVersion, generatedAt: doc.generatedAt, result: publicResult(input.result) })), description: R.result });
  const L = doc.labels;
  const readme = [
    `${L.readme.title}: ${doc.title}`,
    "",
    L.readme.intro,
    subtitleLine(doc),
    doc.generatedOnText,
    "",
    `${L.readme.contents}:`,
    ...["README.txt", ...files.map((f) => f.name)].map((name) => {
      const entry = files.find((f) => f.name === name);
      return `- ${name}${entry ? ` — ${entry.description}` : ""}`;
    }),
    "",
    L.disclaimer,
    "",
  ].join("\r\n");
  return [{ name: "README.txt", data: utf8(readme), description: L.readme.title }, ...files];
}

/** The ZIP package bytes for a report document. */
export async function reportPackage(doc: ReportDocument, charts: ChartImages, input: PackageInput): Promise<Uint8Array> {
  const files = await reportPackageFiles(doc, charts, input);
  return zipStored(files.map(({ name, data }) => ({ name, data })));
}
