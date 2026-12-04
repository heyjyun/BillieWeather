// The one place Reports 2.0 registers Apache ECharts modules (docs/architecture/reports-2.md
// §Visualization). Modular `echarts/core` imports only, so the committed web bundles carry just the
// chart types and components the visualization registry needs. SVG renderer only: it is crisp at any
// zoom, prints well, and the same renderer produces the SVG/PNG exports (render.ts).
import * as echarts from "echarts/core";
import { BarChart, HeatmapChart, LineChart, PieChart, RadarChart, SankeyChart, ScatterChart, TreemapChart } from "echarts/charts";
import {
  AriaComponent, CalendarComponent, GraphicComponent, GridComponent, LegendScrollComponent, RadarComponent,
  TitleComponent, TooltipComponent, VisualMapContinuousComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";

let registered = false;

/** Registers the modules once; idempotent. */
export function ensureEcharts(): typeof echarts {
  if (!registered) {
    echarts.use([
      BarChart, LineChart, PieChart, TreemapChart, HeatmapChart, SankeyChart, ScatterChart, RadarChart,
      TitleComponent, TooltipComponent, LegendScrollComponent, GridComponent, CalendarComponent,
      VisualMapContinuousComponent, GraphicComponent, RadarComponent, AriaComponent,
      SVGRenderer,
    ]);
    registered = true;
  }
  return echarts;
}

export type EChartsInstance = ReturnType<typeof echarts.init>;
