// Server-side (DOM-free) rendering of a report chart to an SVG string, and SVG → PNG in the browser.
// Consumed by the export engine (packages/reporting/src/export, workstream E) and by ReportChart's
// "copy as image". Uses ECharts SSR: no DOM, no network, no fonts or images fetched; text uses the
// app's system font stack, so nothing remote is ever referenced (privacy.test.ts).
import { ensureEcharts } from "./echarts";
import { buildChart, FONT_FAMILY, type ChartInput, type ChartRefusal, type TableModel } from "./options";
import { tokens } from "./palette";

export interface RenderInput extends ChartInput { width: number; height: number }

/** The chart cannot be drawn (incompatible input, no data, or a table/pivot type). `refusal.codes` says why. */
export class ChartRefusedError extends Error {
  constructor(readonly refusal: ChartRefusal | (TableModel & { codes: string[] })) {
    super(`Chart refused: ${refusal.codes.join(", ")}`);
    this.name = "ChartRefusedError";
  }
}

/** No DOM canvas here (Node, a worker without OffscreenCanvas): rasterize elsewhere or export SVG. */
export class RasterUnavailableError extends Error {
  constructor(message = "PNG rendering needs a browser canvas") {
    super(message);
    this.name = "RasterUnavailableError";
  }
}

/** Renders the chart as a standalone SVG document string with the given pixel size. Throws ChartRefusedError. */
export function renderChartSvg(input: RenderInput): string {
  const width = Math.max(1, Math.round(input.width));
  const height = Math.max(1, Math.round(input.height));
  const result = buildChart({ ...input, animation: false, background: input.background === undefined ? tokens(input.theme).surface : input.background, size: { width, height } });
  if (result.kind === "refusal") throw new ChartRefusedError(result);
  if (result.kind === "table") throw new ChartRefusedError({ ...result, codes: ["rendered_as_table"] });
  const echarts = ensureEcharts();
  const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width, height });
  try {
    chart.setOption(result.option);
    let svg = chart.renderToSVGString();
    // A self-contained document: XML declaration-free, explicit namespace, size and the app font stack.
    if (!/xmlns=/.test(svg.slice(0, 200))) svg = svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
    const fontFamily = FONT_FAMILY;
    svg = svg.replace(/<svg([^>]*)>/, (_, attrs: string) => `<svg${attrs.replace(/\sstyle="[^"]*"/, "")} style="font-family:${fontFamily}" role="img" aria-label="${escapeAttr(result.summary)}"><title>${escapeText(input.title ?? result.summary)}</title>`);
    return svg;
  } finally {
    chart.dispose();
  }
}

const escapeText = (text: string) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] as string);
const escapeAttr = (text: string) => escapeText(text).replace(/"/g, "&quot;");

/** SVG string → PNG bytes at `scale`× (browser only; Image + canvas). Throws RasterUnavailableError without a DOM canvas. */
export async function svgToPng(svg: string, width: number, height: number, scale = 2): Promise<Uint8Array> {
  if (typeof document === "undefined" || typeof Image === "undefined") throw new RasterUnavailableError();
  const canvas = document.createElement("canvas");
  const context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
  if (!context) throw new RasterUnavailableError("This environment has no 2D canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  // A data: URL (not a blob: or network URL) keeps the image same-origin and the canvas untainted.
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const image = new Image(width, height);
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new RasterUnavailableError("The SVG could not be decoded as an image"));
    image.src = url;
  });
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.drawImage(image, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new RasterUnavailableError("The canvas could not encode a PNG");
  return new Uint8Array(await blob.arrayBuffer());
}
