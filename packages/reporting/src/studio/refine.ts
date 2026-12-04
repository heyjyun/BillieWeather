// Reports 2.0 — deterministic refinement of an EXISTING definition from a typed modification request
// ("make it a pie chart", "only last quarter", "by merchant instead", "add income", "top 5", "compare with
// last year", "改成饼图", "只看上季度", "円グラフにして", "파이 차트로 바꿔줘").
//
//   refine(definition, text, ctx) → ResolveOutcome   (same outcome shape and levels as resolve.ts)
//
// It reuses resolve.ts's multilingual parser (packages/reporting/lexicon/resolve.json) and visualization
// fitting, so a refinement understands exactly the words a new request understands. No model, no network,
// never throws, never mutates its input.
//
// What a refinement changes
// - period / comparison        → the definition's period / comparison (any definition, sections included);
//                                a comparison also turns on query comparison for the target block.
// - visualization              → the target block's chart type, repaired or downgraded by fitVisualization
//                                (explained, never faked); a table/pivot target becomes a chart.
// - metrics                    → replace the target's metrics, or add them when the text says "add/also/plus…".
// - dimensions / granularity   → replace the target's dimensions (a granularity alone re-buckets the date axis,
//                                or puts a date axis first); "add" appends a second dimension.
// - top N                      → the target's top N (+ Other).
// The target block is `ctx.blockId` when given, else the first chart, else the first table/pivot, else (for
// metrics only) the first metric block. A table that mirrored the target's old query follows it.
//
// Levels: 0 = the text names a whole system template / personal template instead (delegated to resolve()),
// 1 = refinement applied and validated, 2 = not understood here (definition null; the caller may send the
// definition + text to the server-side BAIE layer), 3 = an unsupported capability or missing data, explained.
import type { Block, DimensionRef, MetricId, Query, ReportDefinition } from "./definition";
import { dimension, metric } from "./registry";
import { validateDefinition } from "./validate";
import { fitVisualization, normalizeRequest, parseRequest, resolve, type FittedVisualization, type ResolveContext, type ResolveOutcome } from "./resolve";

export interface RefineContext extends ResolveContext {
  /** The block the person is editing (Builder selection); defaults to the definition's main query block. */
  blockId?: string;
}

/**
 * Words that only say "change it" / "add" / "only" in the supported languages (en, es, zh-CN, zh-TW, ja, ko).
 * They are explained by the refinement itself, so they are not unrecognised terms.
 */
export const REFINE_TERMS = {
  add: ["add", "also", "plus", "include", "including", "añade", "añadir", "agrega", "agregar", "incluye", "incluir", "también", "tambien", "además", "加上", "添加", "增加", "加入", "再加", "还有", "還有", "追加", "加えて", "も入れて", "추가", "추가해", "포함"],
  change: ["change", "switch", "turn", "swap", "replace", "use", "instead", "rather", "convert", "make", "conviértelo", "conviertelo", "convierte", "hazlo", "ponlo", "cambia", "cambiar", "cambialo", "cámbialo", "usa", "usar", "en lugar", "en vez", "convierte", "改成", "改为", "改為", "换成", "換成", "变成", "變成", "切换", "切換", "改", "换", "換", "用成", "変えて", "変更", "にして", "바꿔", "바꿔줘", "변경", "대신", "로 바꿔"],
  compare: ["compare", "compare with", "compare to", "comparar", "compara", "comparalo", "compáralo", "对比", "對比", "比较", "比較", "比べて", "비교", "비교해"],
  only: ["only", "just", "solo", "sólo", "solamente", "únicamente", "只", "只看", "仅", "僅", "仅看", "僅看", "だけ", "のみ", "만"],
} as const;

const ALL_REFINE = [...new Set(Object.values(REFINE_TERMS).flat().map(normalizeRequest))].sort((a, b) => b.length - a.length);
const ADD_TERMS = REFINE_TERMS.add.map(normalizeRequest);
const COMPARE_TERMS = REFINE_TERMS.compare.map(normalizeRequest);

function hasTerm(normalized: string, term: string): boolean {
  if (/^[\p{Script=Latin}\s'-]+$/u.test(term)) return new RegExp(`(?:^|[^\\p{Script=Latin}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{Script=Latin}\\p{N}])`, "u").test(normalized);
  return normalized.includes(term);
}

/** Residue words that are not refinement words. */
function unexplained(residue: string[]): string[] {
  return residue.filter((word) => {
    let rest = normalizeRequest(word);
    for (const term of ALL_REFINE) rest = rest.split(term).join(" ");
    return rest.trim().length > 0;
  });
}

type QueryBlock = Extract<Block, { type: "chart" | "table" | "pivot" }>;
const isQueryBlock = (block: Block): block is QueryBlock => block.type === "chart" || block.type === "table" || block.type === "pivot";

function targetBlock(def: ReportDefinition, blockId: string | undefined): Block | null {
  if (blockId) return def.blocks.find((b) => b.id === blockId) ?? null;
  return def.blocks.find((b) => b.type === "chart") ?? def.blocks.find(isQueryBlock) ?? null;
}

function needsOf(def: ReportDefinition): string[] {
  const needs = new Set<string>();
  for (const block of def.blocks) {
    const metrics = isQueryBlock(block) ? block.query.metrics : block.type === "metric" ? block.metrics : [];
    for (const id of metrics) for (const need of metric(id)?.requires ?? []) needs.add(need);
    if (isQueryBlock(block)) for (const ref of block.query.dimensions) for (const need of dimension(ref.id)?.requires ?? []) needs.add(need);
  }
  return [...needs];
}

const sameQuery = (a: Query, b: Query) => JSON.stringify(a) === JSON.stringify(b);
const notUnderstood = (key = "reports.refine.not_understood", params?: Record<string, string | number>): ResolveOutcome =>
  ({ level: 2, definition: null, explanation: params ? { key, params } : { key } });

/** Deterministic refinement of `definition` by `text` (Level 0–3). Never throws, never calls a model. */
export function refine(definition: ReportDefinition, text: string, ctx: RefineContext): ResolveOutcome {
  try {
    return refineUnsafe(definition, text, ctx);
  } catch {
    return notUnderstood();
  }
}

function refineUnsafe(original: ReportDefinition, text: string, ctx: RefineContext): ResolveOutcome {
  const normalized = normalizeRequest(text);
  if (!normalized) return { level: 3, definition: null, explanation: { key: "reports.resolve.empty" } };
  if (!validateDefinition(original).ok) return notUnderstood("reports.refine.invalid_definition");
  const parsed = parseRequest(text, ctx.today);
  if (parsed.unsupported.length) {
    const first = parsed.unsupported[0];
    return { level: 3, definition: null, explanation: { key: `reports.resolve.unsupported.${first.kind}`, params: { capability: first.id } } };
  }
  const residue = unexplained(parsed.residue);
  if (residue.length) return notUnderstood("reports.refine.unrecognized_terms", { terms: residue.slice(0, 5).join(" ") });

  // "compare with last year" / "对比去年": a comparison, not a new period. A compare word with last year →
  // previous_year; with last month (or alone) → previous_period.
  if (!parsed.comparison && COMPARE_TERMS.some((term) => hasTerm(normalized, term))) {
    if (parsed.period && "preset" in parsed.period && parsed.period.preset === "last_year") { parsed.comparison = "previous_year"; parsed.period = null; }
    else if (!parsed.period || ("preset" in parsed.period && parsed.period.preset === "last_month")) { parsed.comparison = "previous_period"; parsed.period = null; }
  }
  const shape = parsed.metrics.length > 0 || parsed.dimensions.length > 0 || parsed.granularity !== null || parsed.visualization !== null || parsed.top !== null;
  // A whole template named on its own ("switch to the cash flow report") replaces the report: that is a
  // resolution, not a refinement.
  if (parsed.template && !parsed.shapeOutsideTemplate) {
    const outcome = resolve(text, ctx);
    if (outcome.definition && outcome.level === 0) return outcome;
  }
  if (!shape && !parsed.period && !parsed.comparison) return notUnderstood("reports.refine.no_change");

  const def: ReportDefinition = structuredClone(original);
  const changes: string[] = [];
  let downgraded: FittedVisualization["downgraded"] = null;

  if (parsed.period) { def.period = parsed.period; changes.push("period"); }
  if (parsed.comparison) { def.comparison = parsed.comparison; changes.push("comparison"); }

  if (shape || parsed.comparison) {
    const target = targetBlock(def, ctx.blockId);
    const adding = ADD_TERMS.some((term) => hasTerm(normalized, term));
    if (target && target.type === "metric") {
      if (parsed.dimensions.length || parsed.granularity || (parsed.visualization && parsed.visualization !== "kpi") || parsed.top) return notUnderstood("reports.refine.no_target");
      if (parsed.metrics.length) {
        target.metrics = (adding ? [...new Set([...target.metrics, ...parsed.metrics])] : parsed.metrics).slice(0, 6) as MetricId[];
        changes.push("metrics");
      }
      if (parsed.comparison) target.comparison = parsed.comparison !== "none";
    } else if (target && isQueryBlock(target)) {
      const before = structuredClone(target.query);
      const query: Query = structuredClone(target.query);
      if (parsed.metrics.length) {
        query.metrics = (adding ? [...new Set([...query.metrics, ...parsed.metrics])] : parsed.metrics).slice(0, 8) as MetricId[];
        if (query.sort?.metric && !query.metrics.includes(query.sort.metric)) query.sort = { ...query.sort, metric: query.metrics[0] };
        changes.push("metrics");
      }
      if (parsed.dimensions.length || parsed.granularity) {
        const asked: DimensionRef[] = parsed.dimensions.map((id) => (id === "category" ? { id, level: 1 } : { id }));
        const date = query.dimensions.find((d) => d.id === "date");
        let dims: DimensionRef[];
        if (adding) dims = [...query.dimensions, ...asked.filter((d) => !query.dimensions.some((q) => q.id === d.id))];
        else if (asked.length) dims = asked;
        else dims = [...query.dimensions];
        if (parsed.granularity) {
          const others = dims.filter((d) => d.id !== "date");
          dims = [{ id: "date", granularity: parsed.granularity }, ...others];
        } else if (!adding && date && asked.length && parsed.trend) {
          dims = [date, ...dims.filter((d) => d.id !== "date")];
        }
        query.dimensions = dims.slice(0, 2);
        if (query.dimensions[0] && query.dimensions[0].id !== "date") query.sort = { by: "value", metric: query.metrics[0], direction: "desc" };
        else delete query.sort;
        changes.push("dimensions");
      }
      if (parsed.top) { query.top = { n: parsed.top, other: true }; changes.push("top"); }
      if (parsed.comparison) query.comparison = parsed.comparison !== "none";

      const index = def.blocks.indexOf(target);
      const requested = parsed.visualization ?? (target.type === "chart" ? target.visualization.type : null);
      if (requested && requested !== "table" && requested !== "pivot") {
        const fitted = fitVisualization(query, requested);
        if (["pie", "donut"].includes(fitted.visualization.type) && !fitted.query.top) fitted.query.top = { n: 10, other: true };
        downgraded = fitted.downgraded;
        def.blocks[index] = { id: target.id, ...(target.title ? { title: target.title } : {}), ...(target.description ? { description: target.description } : {}), type: "chart", query: fitted.query, visualization: target.type === "chart" && fitted.visualization.type === target.visualization.type ? { ...target.visualization, ...fitted.visualization } : fitted.visualization, width: target.width ?? "full" };
        if (parsed.visualization) changes.push("visualization");
      } else if (requested === "table" || requested === "pivot") {
        def.blocks[index] = { id: target.id, ...(target.title ? { title: target.title } : {}), type: requested, query, width: target.width ?? "full" };
        changes.push("visualization");
      } else {
        target.query = query;
      }
      // A table that showed the same data as the target keeps showing it.
      const after = (def.blocks[index] as QueryBlock).query;
      for (const block of def.blocks) if (block !== def.blocks[index] && block.type === "table" && sameQuery(block.query, before)) block.query = structuredClone(after);
    } else if (shape) {
      return notUnderstood("reports.refine.no_target");
    }
  }

  const missing = ctx.features === undefined ? [] : needsOf(def).filter((need) => !ctx.features!.includes(need));
  if (missing.length) return { level: 3, definition: null, explanation: { key: "reports.resolve.unavailable_data", params: { missing: missing.join(",") } } };
  if (!validateDefinition(def).ok) return notUnderstood("reports.refine.invalid_result");
  if (downgraded) {
    return { level: 1, definition: def, explanation: { key: "reports.resolve.visualization_downgraded", params: { requested: downgraded.requested, used: downgraded.used, reason: downgraded.reason } } };
  }
  if (JSON.stringify(def) === JSON.stringify(original)) return { level: 1, definition: def, explanation: { key: "reports.refine.already", params: { changes: [...new Set(changes)].join(",") } } };
  return { level: 1, definition: def, explanation: { key: "reports.refine.applied", params: { changes: [...new Set(changes)].join(",") } } };
}
