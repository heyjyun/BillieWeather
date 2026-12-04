// Chart images for exports come from the injected renderer (workstream C's ECharts renderChartSvg +
// svgToPng), rendered once per chart placeholder and shared by every format in one export.
import type { DocBlock, ReportDocument } from "./document";
import { renderChartSafely, type RenderChart, type RenderedChart } from "./shared";

export type ChartPlaceholder = Extract<DocBlock, { kind: "chart" }>;
export type ChartImages = Map<string, RenderedChart>;

export const chartKey = (chart: { blockId: string; datasetKey: string | null }) => `${chart.blockId}|${chart.datasetKey ?? ""}`;

export function chartPlaceholders(doc: ReportDocument): ChartPlaceholder[] {
  return doc.sections.flatMap((section) => section.blocks.filter((block): block is ChartPlaceholder => block.kind === "chart"));
}

/** Renders every chart once (sequentially: bounded memory, and each call is time-limited). */
export async function renderCharts(doc: ReportDocument, render: RenderChart | undefined): Promise<ChartImages> {
  const images: ChartImages = new Map();
  if (!render || !doc.include.charts) return images;
  for (const chart of chartPlaceholders(doc)) {
    const key = chartKey(chart);
    if (images.has(key)) continue;
    // Logical CSS size; the renderer chooses the PNG pixel density, exporters scale the image to fit.
    const image = await renderChartSafely(render, chart.blockId, { width: chart.width, height: chart.height, dataset: chart.datasetKey });
    if (image) images.set(key, image);
  }
  return images;
}
