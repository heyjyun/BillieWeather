// Shared export types and small helpers (escaping, decimals, PNG inspection, filenames).
import type { ExportFormatId, ExportPreferences, ReportDefinition } from "../studio/definition";
import type { ReportResult } from "../studio/facts";
import { ExportError, EXPORT_LIMITS, withTimeout } from "./errors";
import type { ExportLabelOverrides } from "./labels";

export interface RenderedChart { svg: string; png: Uint8Array }
/**
 * Injected chart renderer (workstream C: renderChartSvg + svgToPng). `blockId` is the definition block;
 * `dataset` names the section dataset for section blocks (null for chart/table blocks).
 */
export type RenderChart = (blockId: string, size: { width: number; height: number; dataset?: string | null }) => Promise<RenderedChart>;
/**
 * Injected font loader for PDF text outside WinAnsi (CJK and other scripts). Returns TrueType/OpenType
 * bytes. Web serves packages/reporting/assets/fonts from a same-origin public path; desktop imports the
 * asset through Vite. Never fetch from a CDN.
 */
export type LoadFont = (locale: string) => Promise<Uint8Array>;

export interface ExportInput {
  definition: ReportDefinition;
  result: ReportResult;
  locale: string;
  labels?: ExportLabelOverrides & { datasets?: Record<string, string> };
  options: ExportPreferences;
  renderChart?: RenderChart;
  loadFont?: LoadFont;
  /**
   * The bundled font's licence text (OFL.txt next to it). Optional: when given, a ZIP package whose PDF
   * embeds the Unicode font also carries the licence as fonts/OFL.txt (the OFL asks for it to travel with
   * redistributed copies).
   */
  loadFontLicense?: () => Promise<string>;
  brand?: { name: string };
  /** Fixed generation time for reproducible output; defaults to now. */
  generatedAt?: string;
}

export interface ExportFile { bytes: Uint8Array; mime: string; filename: string }

const encoder = new TextEncoder();
export const utf8 = (text: string) => encoder.encode(text);

/** XML/HTML text and attribute escaping; drops characters XML 1.0 forbids. */
export function esc(text: string | number | null | undefined): string {
  return String(text ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Minor units → exact decimal string ("-1234.50"), no floating point. */
export function minorToDecimal(minor: number, exponent: number): string {
  const negative = minor < 0;
  const digits = String(Math.abs(Math.round(minor))).padStart(exponent + 1, "0");
  const whole = exponent ? digits.slice(0, -exponent) : digits;
  const fraction = exponent ? `.${digits.slice(-exponent)}` : "";
  return `${negative ? "-" : ""}${whole}${fraction}`;
}

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Width/height from a PNG's IHDR; throws ExportError for anything that is not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 24 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b) || String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") {
    throw new ExportError("invalid_image");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Bounded call to the injected chart renderer. Returns null when no renderer is injected. */
export async function renderChartSafely(render: RenderChart | undefined, blockId: string, size: { width: number; height: number; dataset?: string | null }): Promise<RenderedChart | null> {
  if (!render) return null;
  const bounded = {
    width: Math.max(16, Math.min(EXPORT_LIMITS.chartPixels, Math.round(size.width))),
    height: Math.max(16, Math.min(EXPORT_LIMITS.chartPixels, Math.round(size.height))),
    dataset: size.dataset ?? null,
  };
  try {
    const chart = await withTimeout(render(blockId, bounded), EXPORT_LIMITS.callbackMs, `chart:${blockId}`);
    pngSize(chart.png);
    return chart;
  } catch (error) {
    if (error instanceof ExportError) throw error;
    throw new ExportError("chart_render_failed", { blockId });
  }
}

/**
 * Removes anything active from an SVG before it is embedded in HTML or packaged: scripts, foreignObject,
 * event-handler attributes, and external references (only same-document "#id" references survive).
 */
export function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<\?xml[^>]*\?>/gi, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script[^>]*\/>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(?:xlink:)?href\s*=\s*("(?!#)[^"]*"|'(?!#)[^']*')/gi, "")
    .replace(/url\(\s*['"]?(?!#)[^)]*\)/gi, "none")
    .replace(/@import[^;]*;?/gi, "");
}

export function slug(text: string, max = 60): string {
  const value = text.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").toLowerCase();
  return value.slice(0, max).replace(/-+$/, "") || "report";
}

/** billieweather-<title>-<period>-<generated date>[-<block>].<ext>; safe on every filesystem. */
export function exportFilename(input: { title: string; period: { start: string | null; end: string }; generatedAt: string; blockId?: string; extension: ExportFormatId | string }): string {
  const range = input.period.start ? `${input.period.start}-to-${input.period.end}` : `to-${input.period.end}`;
  const block = input.blockId ? `-${slug(input.blockId, 40)}` : "";
  return `billieweather-${slug(input.title)}-${range}${block}-${input.generatedAt.slice(0, 10)}.${input.extension}`;
}
