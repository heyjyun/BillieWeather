// JSON export: {definition, result, generatedAt, calculationVersion}. Stable: keys are written in sorted
// order with a fixed indent, so the same report exports byte-identically. Nothing beyond the report
// itself: per-row drill-down contributor ids (opaque record ids) are removed from the result.
import type { ReportDefinition } from "../studio/definition";
import type { Dataset, ReportResult, SectionResult } from "../studio/facts";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) out[key] = canonical(item);
    }
    return out;
  }
  return value;
}

export function withoutContributors(dataset: Dataset): Dataset {
  const { contributors: _drop, ...rest } = dataset;
  void _drop;
  return rest;
}

export function publicResult(result: ReportResult): ReportResult {
  const blocks: ReportResult["blocks"] = {};
  for (const [id, block] of Object.entries(result.blocks)) {
    if ("datasets" in block) {
      const section = block as SectionResult;
      blocks[id] = { ...section, datasets: section.datasets ? Object.fromEntries(Object.entries(section.datasets).map(([k, d]) => [k, withoutContributors(d)])) : null };
    } else {
      blocks[id] = withoutContributors(block as Dataset);
    }
  }
  return { ...result, blocks };
}

export function stableJson(value: unknown): string {
  return JSON.stringify(canonical(value), null, 2) + "\n";
}

export function reportJson(definition: ReportDefinition, result: ReportResult, generatedAt: string): string {
  return stableJson({ calculationVersion: result.calculationVersion, definition, generatedAt, result: publicResult(result) });
}
