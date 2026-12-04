// Pure, deterministic editing operations on a Report Definition for the Report Builder. Every operation
// returns a new definition (never mutates), so the Builder can keep an undo-free, predictable state and the
// result cache key only changes when the data a block needs changes.
import { studio } from "@billie/reporting";

type ReportDefinition = studio.ReportDefinition;
type Block = studio.Block;
type Query = studio.Query;
type VisualizationId = studio.VisualizationId;
type BlockWidth = studio.BlockWidth;

/** Block types a person can add in the Builder ("section" blocks come from templates and can be kept, moved or removed). */
export const ADDABLE_BLOCKS = ["heading", "text", "metric", "chart", "table", "pivot", "transactions", "divider", "ai_commentary", "section"] as const;
export type AddableBlock = (typeof ADDABLE_BLOCKS)[number];

export const WIDTHS: readonly BlockWidth[] = ["full", "half", "third"];
export const resizable = (block: Block): block is Extract<Block, { width?: BlockWidth }> =>
  block.type === "chart" || block.type === "table" || block.type === "pivot" || block.type === "metric";

export function blankDefinition(title: string): ReportDefinition {
  return {
    schema: studio.REPORT_SCHEMA, title, period: { preset: "last_12_months" }, comparison: "none", currency: "base", filters: [],
    blocks: [], origin: { kind: "manual" },
  };
}

/** A block id unique within the definition: `<type>-<n>`. */
export function nextBlockId(definition: ReportDefinition, type: string): string {
  const ids = new Set(definition.blocks.map((block) => block.id));
  let n = definition.blocks.length + 1;
  while (ids.has(`${type}-${n}`)) n += 1;
  return `${type}-${n}`;
}

export const DEFAULT_QUERY: Query = { metrics: ["total_spending"], dimensions: [{ id: "category", level: 1 }], sort: { by: "value", direction: "desc" }, top: { n: 10, other: true } };

export function newBlock(definition: ReportDefinition, type: AddableBlock, defaults: { heading: string; text: string }): Block {
  const id = nextBlockId(definition, type.replace("_", "-"));
  switch (type) {
    case "heading": return { id, type, text: defaults.heading, level: 2 };
    case "text": return { id, type, text: defaults.text };
    case "divider": return { id, type };
    case "metric": return { id, type, metrics: ["total_income", "total_spending", "surplus"], width: "full" };
    case "chart": return { id, type, query: structuredClone(DEFAULT_QUERY), visualization: { type: "bar_horizontal" }, width: "full" };
    case "table": return { id, type, query: structuredClone(DEFAULT_QUERY), width: "full" };
    case "pivot": return { id, type, query: { metrics: ["total_spending"], dimensions: [{ id: "category", level: 1 }, { id: "date", granularity: "month" }] }, width: "full" };
    case "transactions": return { id, type, limit: 100 };
    case "ai_commentary": return { id, type, content: null };
    case "section": return { id, type, section: "executive_summary" };
  }
}

export function addBlock(definition: ReportDefinition, block: Block, afterId?: string | null): ReportDefinition {
  const blocks = [...definition.blocks];
  const at = afterId ? blocks.findIndex((b) => b.id === afterId) + 1 : blocks.length;
  blocks.splice(at <= 0 ? blocks.length : at, 0, block);
  return { ...definition, blocks };
}

export function updateBlock(definition: ReportDefinition, id: string, change: (block: Block) => Block): ReportDefinition {
  return { ...definition, blocks: definition.blocks.map((block) => (block.id === id ? change(block) : block)) };
}

export function removeBlock(definition: ReportDefinition, id: string): ReportDefinition {
  return { ...definition, blocks: definition.blocks.filter((block) => block.id !== id) };
}

export function duplicateBlock(definition: ReportDefinition, id: string): { definition: ReportDefinition; id: string | null } {
  const index = definition.blocks.findIndex((block) => block.id === id);
  if (index < 0) return { definition, id: null };
  const copy = { ...structuredClone(definition.blocks[index]), id: nextBlockId(definition, definition.blocks[index].type.replace("_", "-")) } as Block;
  const blocks = [...definition.blocks];
  blocks.splice(index + 1, 0, copy);
  return { definition: { ...definition, blocks }, id: copy.id };
}

/** Moves the block to `to` (clamped). Returns the same definition when nothing moves. */
export function moveBlock(definition: ReportDefinition, id: string, to: number): ReportDefinition {
  const from = definition.blocks.findIndex((block) => block.id === id);
  const target = Math.max(0, Math.min(definition.blocks.length - 1, to));
  if (from < 0 || from === target) return definition;
  const blocks = [...definition.blocks];
  const [block] = blocks.splice(from, 1);
  blocks.splice(target, 0, block);
  return { ...definition, blocks };
}

export function resizeBlock(definition: ReportDefinition, id: string, width: BlockWidth): ReportDefinition {
  return updateBlock(definition, id, (block) => (resizable(block) ? ({ ...block, width } as Block) : block));
}

export interface VisualizationOption { id: VisualizationId; ok: boolean; reasons: string[] }

/** Every registered visualization with whether it is compatible with the query (and why not). */
export function visualizationOptions(query: Query): VisualizationOption[] {
  return studio.VISUALIZATIONS.map((entry) => {
    const reasons = studio.compatibilityIssues(query, { type: entry.id });
    return { id: entry.id, ok: reasons.length === 0, reasons };
  });
}

/** Only the parts of a definition that change the computed result (visualization types and texts excluded). */
export function dataKey(definition: ReportDefinition): string {
  const blocks = definition.blocks.map((block) => {
    if (block.type === "chart") return { id: block.id, type: block.type, query: block.query };
    if (block.type === "table" || block.type === "pivot") return { id: block.id, type: block.type, query: block.query };
    if (block.type === "metric") return { id: block.id, type: block.type, metrics: block.metrics, comparison: block.comparison };
    if (block.type === "transactions") return { id: block.id, type: block.type, filters: block.filters, limit: block.limit };
    if (block.type === "section") return { id: block.id, type: block.type, section: block.section };
    return null;
  }).filter(Boolean);
  return JSON.stringify({ period: definition.period, comparison: definition.comparison, currency: definition.currency, filters: definition.filters, blocks });
}

/** Block ids an issue path points to ("$.blocks[3].query" → blocks[3].id). */
export function issuesByBlock(definition: ReportDefinition, issues: studio.Issue[]): Map<string, studio.Issue[]> {
  const out = new Map<string, studio.Issue[]>();
  for (const issue of issues) {
    const match = /^\$\.blocks\[(\d+)\]/.exec(issue.path);
    const key = match ? definition.blocks[Number(match[1])]?.id ?? "$" : "$";
    out.set(key, [...(out.get(key) ?? []), issue]);
  }
  return out;
}
