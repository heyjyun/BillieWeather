// Which visualizations a query (and, when known, its Dataset) can honestly be shown as. The Builder's
// visualization switcher offers exactly these. Registry rules come from validate.ts
// (compatibilityIssues); with a Dataset, the data-level checks of the option builder apply too
// (no positive parts for a pie, a waterfall that would not reconcile, a Sankey without flow columns…).
// Deep import: the @billie/reporting root also re-exports the export engine (pdf-lib), which charts must not bundle.
import * as studio from "../../../../../packages/reporting/src/studio";
import { buildChart } from "./options";

type Query = studio.Query;
type Dataset = studio.Dataset;
type VisualizationId = studio.VisualizationId;
type VisualizationSpec = studio.VisualizationSpec;

export function compatibleVisualizations(query: Query, dataset?: Dataset, options?: VisualizationSpec["options"]): VisualizationId[] {
  return studio.VISUALIZATIONS.map((entry) => entry.id).filter((type) => {
    const spec: VisualizationSpec = { type, ...(options ? { options } : {}) };
    if (studio.compatibilityIssues(query, spec).length) return false;
    if (!dataset) return true;
    const result = buildChart({ spec, query, dataset, currency: "USD", exponent: 2, locale: "en", theme: "light", animation: false });
    return result.kind !== "refusal";
  });
}

/** Why a type is not offered (registry and data-level codes); empty when it is compatible. */
export function incompatibilityReasons(type: VisualizationId, query: Query, dataset?: Dataset, options?: VisualizationSpec["options"]): string[] {
  const spec: VisualizationSpec = { type, ...(options ? { options } : {}) };
  const issues = studio.compatibilityIssues(query, spec);
  if (issues.length || !dataset) return issues;
  const result = buildChart({ spec, query, dataset, currency: "USD", exponent: 2, locale: "en", theme: "light", animation: false });
  return result.kind === "refusal" ? result.codes : [];
}
