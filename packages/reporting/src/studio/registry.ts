// Typed access to the language-neutral registries in packages/reporting/registry/*.json. These JSON
// files are the single source of truth for every interface (General Report, Library, Builder, AI,
// commands, exports) and for Ruby (Finance::Reports::Registry reads the same files).
import metricsJson from "../../registry/metrics.json";
import dimensionsJson from "../../registry/dimensions.json";
import visualizationsJson from "../../registry/visualizations.json";
import templatesJson from "../../registry/templates.json";
import exportsJson from "../../registry/exports.json";
import type { DimensionId, ExportFormatId, MetricId, ReportDefinition, VisualizationId } from "./definition";

export interface MetricEntry {
  id: MetricId; version: number; kind: "flow" | "balance" | "ratio"; unit: "money" | "percent" | "count";
  source: "transactions" | "balances" | "budgets"; nonnegative: boolean; additive: boolean; requires: string[];
}
export interface DimensionEntry {
  id: DimensionId; version: number; type: "time" | "hierarchy" | "categorical"; ordered: boolean; multiValued: boolean;
  granularities?: string[]; levels?: Array<number | string>; sources: string[]; requires?: string[];
}
export interface VisualizationEntry {
  id: VisualizationId; version: number; family: string; dims: [number, number]; metrics: [number, number];
  sameUnit?: boolean; orderedPrimary?: boolean; composition?: boolean; additive?: boolean; maxSlices?: number;
  reconciles?: boolean; granularity?: string; flow?: boolean; numericAxes?: boolean; normalizable?: boolean; unit?: string;
  exports: ExportFormatId[];
}
export interface TemplateEntry {
  id: string; version: number; scope: "system"; audience: "personal" | "business"; group: string; keywords: string[];
  requires: string[]; basis?: string; formats: ExportFormatId[]; definition: ReportDefinition;
}
export interface ExportFormatEntry {
  id: ExportFormatId; version: number; mime: string; extension: string; scopes: Array<"report" | "block" | "data" | "transactions">; printable: boolean;
}

export const METRICS = metricsJson.metrics as MetricEntry[];
export const DIMENSIONS = dimensionsJson.dimensions as DimensionEntry[];
export const VISUALIZATIONS = visualizationsJson.visualizations as VisualizationEntry[];
export const TEMPLATES = templatesJson.templates as unknown as TemplateEntry[];
export const EXPORT_FORMATS = exportsJson.formats as ExportFormatEntry[];

const index = <T extends { id: string }>(list: T[]) => new Map(list.map((entry) => [entry.id, entry]));
const metricIndex = index(METRICS);
const dimensionIndex = index(DIMENSIONS);
const vizIndex = index(VISUALIZATIONS);
const templateIndex = index(TEMPLATES);
const exportIndex = index(EXPORT_FORMATS);

export const metric = (id: string) => metricIndex.get(id);
export const dimension = (id: string) => dimensionIndex.get(id);
export const visualization = (id: string) => vizIndex.get(id);
export const template = (id: string) => templateIndex.get(id);
export const exportFormat = (id: string) => exportIndex.get(id);

/** A fresh, deep copy of a template's definition, stamped with its template reference. */
export function definitionFromTemplate(id: string): ReportDefinition {
  const entry = template(id);
  if (!entry) throw new Error(`Unknown template ${id}`);
  const copy = structuredClone(entry.definition);
  copy.template = { id: entry.id, version: entry.version };
  copy.origin = { kind: "system", level: 0 };
  return copy;
}

/** Templates the workspace can actually use, given the features/data it has. */
export function availableTemplates(features: readonly string[]): TemplateEntry[] {
  const have = new Set(features);
  return TEMPLATES.filter((entry) => entry.requires.every((need) => have.has(need)));
}
