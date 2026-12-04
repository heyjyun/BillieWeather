// Shared Office Open XML package pieces for DOCX and PPTX (XLSX keeps its own in workbook.ts).
import type { ReportDocument } from "./document";
import { esc } from "./shared";

export const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const XML_HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;

export function relsXml(items: Array<{ id: string; type: string; target: string }>): string {
  return `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map((r) => `<Relationship Id="${esc(r.id)}" Type="${r.type.startsWith("http") ? r.type : `${REL}/${r.type}`}" Target="${esc(r.target)}"/>`).join("")}</Relationships>`;
}

export function contentTypesXml(overrides: Array<[string, string]>, extraDefaults: Array<[string, string]> = []): string {
  const defaults: Array<[string, string]> = [["rels", "application/vnd.openxmlformats-package.relationships+xml"], ["xml", "application/xml"], ...extraDefaults];
  return `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults.map(([ext, type]) => `<Default Extension="${ext}" ContentType="${type}"/>`).join("")}${overrides.map(([part, type]) => `<Override PartName="${esc(part)}" ContentType="${type}"/>`).join("")}</Types>`;
}

export function corePropsXml(doc: ReportDocument): string {
  const created = doc.generatedAt.replace(/\.\d+Z$/, "Z");
  return `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(doc.title)}</dc:title><dc:creator>${esc(doc.brand ?? "")}</dc:creator><dc:language>${esc(doc.locale)}</dc:language><dcterms:created xsi:type="dcterms:W3CDTF">${esc(created)}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${esc(created)}</dcterms:modified></cp:coreProperties>`;
}

export const CORE_REL = { type: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", target: "docProps/core.xml" };
export const CORE_TYPE: [string, string] = ["/docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"];

/** East Asian font names Office uses for each CJK locale (falls back to the system font when absent). */
export function eastAsiaFont(locale: string): string {
  if (locale === "zh-TW") return "Microsoft JhengHei";
  if (locale.startsWith("zh")) return "Microsoft YaHei";
  if (locale === "ja") return "Yu Gothic";
  if (locale === "ko") return "Malgun Gothic";
  return "Calibri";
}
