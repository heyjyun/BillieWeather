// Library-first natural-language resolution of a report request (docs/architecture/reports-2.md,
// "Natural-language resolution"). Deterministic and shared by Web and desktop; no model, no network.
//
//   Level 0  exact/deterministic match: report commands, validated learned configurations, personal
//            templates, system templates (registry keywords + the multilingual lexicon).
//   Level 1  composition from registered metrics, dimensions, periods and visualizations; the result is
//            validated, and an incompatible visualization is repaired or downgraded with an explanation.
//   Level 2  the text asks for a report but cannot be composed here: definition null, the caller may ask
//            the server-side BAIE layer (ReportsBackend.generateDefinition).
//   Level 3  clearly unsupported (unknown metric, unavailable data, a new renderer, code), explained.
//
// The lexicon (packages/reporting/lexicon/resolve.json) is language data only; Ruby
// Finance::Reports::Resolver reads the same file for its server-side Level 0.
import lexiconJson from "../../lexicon/resolve.json";
import { REPORT_SCHEMA, type ComparisonKind, type DimensionId, type DimensionRef, type Granularity, type MetricId, type Query, type ReportDefinition, type ReportPeriod, type VisualizationId, type VisualizationSpec } from "./definition";
import { TEMPLATES, definitionFromTemplate, dimension, metric, template as templateEntry, type TemplateEntry } from "./registry";
import { compatibilityIssues, validateDefinition } from "./validate";

/** Same shape as ResolveOutcome in clients/universal/src/reports/backend.ts. */
export interface ResolveOutcome {
  level: 0 | 1 | 2 | 3;
  definition: ReportDefinition | null;
  explanation: { key: string; params?: Record<string, string | number> };
  matched?: { kind: "command" | "system_template" | "personal_template" | "learned"; id: string };
}

export interface PersonalTemplateInput { uuid: string; title: string; definition: ReportDefinition }
/** A validated learned configuration: the request phrasings it answers and the definition it produced. */
export interface LearnedInput { id: string; phrases: string[]; definition: ReportDefinition }

export interface ResolveContext {
  locale: string;
  /** Today in the workspace's time zone (YYYY-MM-DD); quarter/year phrases resolve against it. */
  today: string;
  personalTemplates?: readonly PersonalTemplateInput[];
  learned?: readonly LearnedInput[];
  /** Data/features present in the workspace (budgets, balances, projects…). Undefined = do not check. */
  features?: readonly string[];
}

type Lexicon = {
  intent: string[]; open: string[]; trend: string[];
  templates: Record<string, string[]>; metrics: Record<string, string[]>; dimensions: Record<string, string[]>;
  granularities: Record<string, string[]>; visualizations: Record<string, string[]>; periods: Record<string, string[]>;
  quarters: Record<"last" | "this", string[]>; comparisons: Record<string, string[]>;
  unsupported: Record<string, { kind: string; terms: string[] }>;
  stopwords: { latin: string[]; cjk: string[] };
};
export const LEXICON = lexiconJson as unknown as Lexicon;

/** NFKC, lower case, punctuation to spaces, collapsed whitespace. Ruby mirrors this (Resolver.normalize). */
export function normalizeRequest(text: string): string {
  return String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[　\s]+/g, " ")
    .replace(/[,.;:!?¿¡"“”'‘’()[\]{}<>，。；：！？、（）【】「」『』《》…]+/g, " ")
    .replace(/ +/g, " ")
    .trim();
}

const LATIN = /[a-z0-9]/;
const isLatinTerm = (term: string) => LATIN.test(term) && !/[぀-ヿ㐀-鿿가-힯]/.test(term);
const WORD_CHAR = /[\p{Script=Latin}\p{N}]/u;

type Tag = { kind: "intent" | "open" | "trend" | "metric" | "dimension" | "granularity" | "visualization" | "period" | "quarter" | "comparison" | "unsupported"; value: string };
interface Span { start: number; end: number }

class Matcher {
  readonly used: boolean[];
  constructor(readonly text: string) { this.used = Array.from({ length: text.length }, () => false); }
  free(start: number, end: number) { for (let i = start; i < end; i++) if (this.used[i]) return false; return true; }
  take(start: number, end: number) { for (let i = start; i < end; i++) this.used[i] = true; }
  /** All free, boundary-respecting occurrences of term; consumes them. */
  find(term: string, consume = true): Span[] {
    const spans: Span[] = [];
    const latin = isLatinTerm(term);
    let from = 0;
    for (;;) {
      const at = this.text.indexOf(term, from);
      if (at < 0) break;
      const end = at + term.length;
      from = at + 1;
      if (latin) {
        const before = at > 0 ? this.text[at - 1] : " ";
        const after = end < this.text.length ? this.text[end] : " ";
        if (WORD_CHAR.test(before) || WORD_CHAR.test(after)) continue;
      }
      if (!this.free(at, end)) continue;
      if (consume) this.take(at, end);
      spans.push({ start: at, end });
    }
    return spans;
  }
  regex(pattern: RegExp, onMatch: (m: RegExpExecArray) => boolean) {
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.text))) {
      const start = m.index, end = m.index + m[0].length;
      if (m[0].length === 0) { re.lastIndex++; continue; }
      if (this.free(start, end) && onMatch(m)) this.take(start, end);
    }
  }
  residue(): string {
    let out = "";
    for (let i = 0; i < this.text.length; i++) out += this.used[i] ? " " : this.text[i];
    return out;
  }
}

/** Every lexicon term with the tags it carries (one term may carry several, e.g. "推移" = intent + trend). */
const TERMS: Array<{ term: string; tags: Tag[] }> = (() => {
  const map = new Map<string, Tag[]>();
  const add = (term: string, tag: Tag) => { const key = normalizeRequest(term); if (!key) return; const list = map.get(key) ?? []; if (!list.some((t) => t.kind === tag.kind && t.value === tag.value)) list.push(tag); map.set(key, list); };
  for (const [id, spec] of Object.entries(LEXICON.unsupported)) for (const term of spec.terms) add(term, { kind: "unsupported", value: id });
  for (const [preset, terms] of Object.entries(LEXICON.comparisons)) for (const term of terms) add(term, { kind: "comparison", value: preset });
  for (const [which, terms] of Object.entries(LEXICON.quarters)) for (const term of terms) add(term, { kind: "quarter", value: which });
  for (const [preset, terms] of Object.entries(LEXICON.periods)) for (const term of terms) add(term, { kind: "period", value: preset });
  for (const [id, terms] of Object.entries(LEXICON.visualizations)) for (const term of terms) add(term, { kind: "visualization", value: id });
  for (const [id, terms] of Object.entries(LEXICON.metrics)) for (const term of terms) add(term, { kind: "metric", value: id });
  for (const [id, terms] of Object.entries(LEXICON.granularities)) for (const term of terms) add(term, { kind: "granularity", value: id });
  for (const [id, terms] of Object.entries(LEXICON.dimensions)) for (const term of terms) add(term, { kind: "dimension", value: id });
  for (const term of LEXICON.trend) add(term, { kind: "trend", value: "trend" });
  for (const term of LEXICON.open) add(term, { kind: "open", value: "open" });
  for (const term of LEXICON.intent) add(term, { kind: "intent", value: "intent" });
  return [...map.entries()].map(([term, tags]) => ({ term, tags })).sort((a, b) => b.term.length - a.term.length);
})();

const TEMPLATE_TERMS: Array<{ term: string; id: string; rank: number }> = (() => {
  const out: Array<{ term: string; id: string; rank: number }> = [];
  for (const entry of TEMPLATES) entry.keywords.forEach((keyword, rank) => out.push({ term: normalizeRequest(keyword), id: entry.id, rank }));
  // A template's own name names it (parity with Finance::Reports::Resolver, which matches definition.title):
  // "monthly financial report" must not fall through to the shorter "financial report" lexicon term.
  for (const entry of TEMPLATES) if (entry.definition.title) out.push({ term: normalizeRequest(entry.definition.title), id: entry.id, rank: 0 });
  for (const [id, terms] of Object.entries(LEXICON.templates)) for (const term of terms) out.push({ term: normalizeRequest(term), id, rank: 0 });
  return out.filter((t) => t.term).sort((a, b) => b.term.length - a.term.length || a.rank - b.rank);
})();

const PERIOD_TERMS = new Set([...Object.values(LEXICON.periods).flat(), ...Object.values(LEXICON.quarters).flat(), ...Object.values(LEXICON.comparisons).flat(), "year", "month", "monthly", "yearly", "annual"].map(normalizeRequest));
const LATIN_STOP = new Set(LEXICON.stopwords.latin.map(normalizeRequest));
const CJK_STOP = [...new Set(LEXICON.stopwords.cjk.map(normalizeRequest))].sort((a, b) => b.length - a.length);
const CN_DIGITS: Record<string, number> = { 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function cnNumber(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  if (text === "十") return 10;
  if (text.length === 1) return CN_DIGITS[text] ?? null;
  if (text.length === 2 && text[0] === "十") return 10 + (CN_DIGITS[text[1]] ?? NaN);
  if (text.length === 2 && text[1] === "十") return (CN_DIGITS[text[0]] ?? NaN) * 10;
  if (text.length === 3 && text[1] === "十") return (CN_DIGITS[text[0]] ?? NaN) * 10 + (CN_DIGITS[text[2]] ?? NaN);
  return null;
}
const EN_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, eighteen: 18, twenty: 20, "twenty-four": 24, thirty: 30 };
const numberWord = (text: string) => (/^\d+$/.test(text) ? Number(text) : EN_NUMBERS[text] ?? cnNumber(text));

/** What the deterministic parser recognised in a request. */
export interface ParsedRequest {
  normalized: string;
  metrics: MetricId[];
  dimensions: DimensionId[];
  granularity: Granularity | null;
  trend: boolean;
  visualization: VisualizationId | null;
  period: ReportPeriod | null;
  comparison: ComparisonKind | null;
  top: number | null;
  open: boolean;
  intent: boolean;
  unsupported: Array<{ id: string; kind: string }>;
  template: { id: string; term: string } | null;
  /** A dimension/visualization (or a granularity with a metric) outside the matched template keyword. */
  shapeOutsideTemplate: boolean;
  /** Content words nothing above explained (a merchant name, a category, an unknown measure…). */
  residue: string[];
}

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
function parseToday(today: string) { const [y, m, d] = today.split("-").map(Number); return { y, m, d }; }
function minusDays(today: string, days: number) { const { y, m, d } = parseToday(today); return iso(y, m, d - days); }
function monthsBack(today: string, months: number) { const { y, m, d } = parseToday(today); return iso(y, m - months, d + 1); }
function quarterRange(today: string, which: "last" | "this"): ReportPeriod {
  const { y, m } = parseToday(today);
  const q = Math.floor((m - 1) / 3);
  if (which === "this") return { preset: "custom", start: iso(y, q * 3 + 1, 1), end: today };
  const pq = q === 0 ? 3 : q - 1, py = q === 0 ? y - 1 : y;
  return { preset: "custom", start: iso(py, pq * 3 + 1, 1), end: iso(py, pq * 3 + 4, 0) };
}
function lastMonths(today: string, n: number): ReportPeriod {
  if (n === 3) return { preset: "last_3_months" };
  if (n === 6) return { preset: "last_6_months" };
  if (n === 12) return { preset: "last_12_months" };
  if (n === 1) return { preset: "last_month" };
  return { preset: "custom", start: monthsBack(today, n), end: today };
}

export function parseRequest(text: string, today: string): ParsedRequest {
  const normalized = normalizeRequest(text);
  const m = new Matcher(normalized);
  const out: ParsedRequest = {
    normalized, metrics: [], dimensions: [], granularity: null, trend: false, visualization: null, period: null,
    comparison: null, top: null, open: false, intent: false, unsupported: [], template: null, shapeOutsideTemplate: false, residue: [],
  };
  const { y: thisYear } = parseToday(today);
  const num = "(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|eighteen|twenty-four|twenty|thirty|[一二两兩三四五六七八九十]{1,3})";

  // Numeric phrases first (they carry values the term lexicon cannot).
  const setPeriod = (period: ReportPeriod) => { if (!out.period) out.period = period; return true; };
  m.regex(new RegExp(`(?:last|past|previous|trailing|últimos|ultimos|los últimos)\\s+${num}\\s+(months?|meses|weeks?|semanas|days?|días|dias|years?|años)`), (x) => {
    const n = numberWord(x[1]); if (!n) return false;
    const unit = x[2];
    if (/^(month|mes)/.test(unit)) return setPeriod(lastMonths(today, n));
    if (/^(week|semana)/.test(unit)) return setPeriod({ preset: "custom", start: minusDays(today, n * 7 - 1), end: today });
    if (/^(day|día|dia)/.test(unit)) return setPeriod({ preset: "custom", start: minusDays(today, n - 1), end: today });
    return setPeriod(n === 1 ? { preset: "last_12_months" } : lastMonths(today, n * 12));
  });
  m.regex(new RegExp(`(?:最近|近|过去|過去|直近|최근|지난)\\s*${num}\\s*(?:个|個|か|ヶ|カ|개)?\\s*(月|개월|天|日|일|周|週|주|年|년)(?:間|간)?`), (x) => {
    const n = numberWord(x[1]); if (!n) return false;
    const unit = x[2];
    if (["月", "개월"].includes(unit)) return setPeriod(lastMonths(today, n));
    if (["天", "日", "일"].includes(unit)) return setPeriod({ preset: "custom", start: minusDays(today, n - 1), end: today });
    if (["周", "週", "주"].includes(unit)) return setPeriod({ preset: "custom", start: minusDays(today, n * 7 - 1), end: today });
    return setPeriod(n === 1 ? { preset: "last_12_months" } : lastMonths(today, n * 12));
  });
  const years: number[] = [];
  m.regex(/(?:^|[^\d])((?:19|20)\d{2})\s*(?:年|년|año)?(?!\d)/, (x) => { years.push(Number(x[1])); return true; });
  if (years.length) {
    const year = years.length === 2 && Math.abs(years[0] - years[1]) === 1 ? Math.max(...years) : years[0];
    if (years.length === 2 && Math.abs(years[0] - years[1]) === 1) out.comparison = "previous_year";
    if (year > thisYear) out.unsupported.push({ id: "forecast", kind: "out_of_scope_forecast" });
    else setPeriod(year === thisYear ? { preset: "year_to_date" } : { preset: "custom", start: iso(year, 1, 1), end: iso(year, 12, 31) });
  }
  const setTop = (n: number | null) => { if (n && n >= 1 && n <= 100) { out.top = n; return true; } return false; };
  m.regex(new RegExp(`\\b(?:top|largest|biggest|highest)\\s+${num}\\b`), (x) => setTop(numberWord(x[1])));
  m.regex(new RegExp(`\\b${num}\\s+(?:principales|mayores|más grandes)\\b`), (x) => setTop(numberWord(x[1])));
  // (?!半期): "前四半期" is the quarter lexicon term ("last quarter"), not "top 4" — 前 + a kanji digit must not
  // swallow it before the TERMS loop below gets a chance to tag the quarter phrase.
  m.regex(new RegExp(`(?:前|上位|トップ|상위)\\s*${num}(?!半期)\\s*(?:名|个|個|大|位|개|件)?`), (x) => setTop(numberWord(x[1])));
  m.regex(/\btop\b/, () => setTop(10));

  const metricAt = new Map<MetricId, number>(), dimensionAt = new Map<DimensionId, number>();
  for (const { term, tags } of TERMS) {
    const spans = m.find(term);
    if (spans.length === 0) continue;
    const at = spans[0].start;
    for (const tag of tags) {
      switch (tag.kind) {
        case "unsupported": out.unsupported.push({ id: tag.value, kind: LEXICON.unsupported[tag.value].kind }); break;
        case "comparison": out.comparison ??= tag.value as ComparisonKind; break;
        case "quarter": out.period ??= quarterRange(today, tag.value as "last" | "this"); break;
        case "period": out.period ??= { preset: tag.value } as ReportPeriod; break;
        case "visualization": out.visualization ??= tag.value as VisualizationId; break;
        case "metric": if (!metricAt.has(tag.value as MetricId)) metricAt.set(tag.value as MetricId, at); break;
        case "granularity": out.granularity ??= tag.value as Granularity; break;
        case "dimension": if (!dimensionAt.has(tag.value as DimensionId)) dimensionAt.set(tag.value as DimensionId, at); break;
        case "trend": out.trend = true; break;
        case "open": out.open = true; break;
        case "intent": out.intent = true; break;
      }
    }
  }

  const byPosition = <T,>(map: Map<T, number>) => [...map.entries()].sort((a, b) => a[1] - b[1]).map(([value]) => value);
  out.metrics = byPosition(metricAt);
  out.dimensions = byPosition(dimensionAt);

  // Template keywords are matched on their own (they overlap metric words on purpose). A keyword that is
  // only a period phrase ("last month") names a period, not a template. The matched keyword's words are
  // explained, so they do not count as unrecognised.
  const t = new Matcher(normalized);
  for (const candidate of TEMPLATE_TERMS) {
    if (PERIOD_TERMS.has(candidate.term)) continue;
    const spans = t.find(candidate.term, false);
    if (!spans.length) continue;
    out.template = { id: candidate.id, term: candidate.term };
    for (const span of spans) for (let i = span.start; i < span.end; i++) m.used[i] = true;
    // Does the request shape the report beyond what the template keyword itself says ("merchant analysis"
    // names a template; "merchant analysis as a pie chart" asks for a composition)?
    const outside = new Matcher(normalized);
    for (const span of spans) outside.take(span.start, span.end);
    const shaped = new Set<string>();
    for (const { term, tags } of TERMS) if (outside.find(term).length) for (const tag of tags) shaped.add(tag.kind);
    const inside = new Set<string>();
    const own = new Matcher(candidate.term);
    for (const { term, tags } of TERMS) if (own.find(term).length) for (const tag of tags) inside.add(tag.kind);
    // "average transaction by merchant": the keyword ("merchant") only names a dimension of a composition.
    const keywordIsDimension = inside.has("dimension") && shaped.has("metric");
    out.shapeOutsideTemplate = keywordIsDimension || out.top !== null || shaped.has("dimension") || shaped.has("visualization") || (shaped.has("granularity") && out.metrics.length > 0);
    break;
  }

  out.residue = residueWords(m.residue());
  return out;
}

function residueWords(rest: string): string[] {
  const words: string[] = [];
  for (const chunk of rest.split(" ")) {
    if (!chunk) continue;
    if (/^[\p{Script=Latin}\d'&-]+$/u.test(chunk)) {
      if (!LATIN_STOP.has(chunk) && !/^\d+$/.test(chunk) && chunk.length > 1) words.push(chunk);
      continue;
    }
    let cjk = chunk;
    for (const stop of CJK_STOP) cjk = cjk.split(stop).join(" ");
    for (const piece of cjk.split(" ")) {
      const clean = piece.replace(/[\d%％\-_/+*=#~`|\\^$@]+/g, "");
      if (!clean) continue;
      if (/^[\p{Script=Latin}]+$/u.test(clean)) { if (!LATIN_STOP.has(clean) && clean.length > 1) words.push(clean); continue; }
      words.push(clean);
    }
  }
  return words;
}

// ---------- Visualization fitting (repair or downgrade, never fake) ----------

export interface FittedVisualization {
  query: Query;
  visualization: VisualizationSpec;
  downgraded: null | { requested: VisualizationId; used: VisualizationId; reason: string };
}

/** Repairs the request deterministically, or downgrades to the nearest compatible chart (table last). */
export function fitVisualization(input: Query, requested: VisualizationId): FittedVisualization {
  const query: Query = structuredClone(input);
  const attempt = (type: VisualizationId): VisualizationSpec | null => {
    const spec: VisualizationSpec = { type };
    const q = query;
    if (type === "calendar_heatmap" && q.dimensions[0]?.id === "date") q.dimensions[0] = { id: "date", granularity: "day" };
    if (type === "radar") spec.options = { normalize: "index_to_max" };
    return compatibilityIssues(q, spec).length === 0 ? spec : null;
  };
  let type = requested;
  if ((type === "bar" || type === "bar_horizontal") && query.metrics.length > 1) type = "bar_grouped";
  const direct = attempt(type);
  if (direct) return { query, visualization: direct, downgraded: null };
  const reason = compatibilityIssues(query, { type })[0] ?? "incompatible";
  const timePrimary = query.dimensions[0]?.id === "date";
  const chain: VisualizationId[] = query.dimensions.length === 0 ? ["kpi", "table"]
    : timePrimary ? ["line", "bar", "bar_grouped", "table"]
    : query.dimensions.length === 2 ? ["bar_stacked", "bar_grouped", "pivot", "table"]
    : ["bar", "bar_grouped", "table"];
  for (const candidate of chain) {
    if (candidate === requested) continue;
    const spec = attempt(candidate);
    if (spec) return { query, visualization: spec, downgraded: { requested, used: candidate, reason } };
  }
  return { query, visualization: { type: "table" }, downgraded: { requested, used: "table", reason } };
}

function defaultVisualization(query: Query, trend: boolean): VisualizationId {
  const [first, second] = query.dimensions;
  if (!first) return "kpi";
  const additive = query.metrics.every((id) => metric(id)?.additive);
  if (first.id === "date") {
    if (second) return additive && !dimension(second.id)?.multiValued ? "bar_stacked" : "line";
    if (trend) return "line";
    return query.metrics.length > 1 ? "bar_grouped" : "bar";
  }
  if (second) return additive ? "bar_stacked" : "table";
  if (query.metrics.length > 1) return "bar_grouped";
  return first.id === "merchant" ? "bar_horizontal" : "bar";
}

// ---------- Resolution ----------

const missingFeatures = (requires: readonly string[], features: readonly string[] | undefined) =>
  features === undefined ? [] : requires.filter((need) => !features.includes(need));

function definitionNeeds(def: ReportDefinition): string[] {
  const needs = new Set<string>();
  for (const block of def.blocks) {
    const metrics = block.type === "chart" || block.type === "table" || block.type === "pivot" ? block.query.metrics : block.type === "metric" ? block.metrics : [];
    for (const id of metrics) for (const need of metric(id)?.requires ?? []) needs.add(need);
    if (block.type === "chart" || block.type === "table" || block.type === "pivot") for (const ref of block.query.dimensions) for (const need of dimension(ref.id)?.requires ?? []) needs.add(need);
  }
  return [...needs];
}

const unavailable = (missing: string[]): ResolveOutcome => ({ level: 3, definition: null, explanation: { key: "reports.resolve.unavailable_data", params: { missing: missing.join(",") } } });

function applyOverrides(def: ReportDefinition, parsed: ParsedRequest): ReportDefinition {
  if (parsed.period) def.period = parsed.period;
  if (parsed.comparison) def.comparison = parsed.comparison;
  return def;
}

function titleFrom(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ").slice(0, 160);
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function compose(parsed: ParsedRequest, text: string): { definition: ReportDefinition; fitted: FittedVisualization | null; defaultedMetric: boolean } {
  let metrics = [...parsed.metrics];
  let defaultedMetric = false;
  if (metrics.length === 0) { metrics = ["total_spending"]; defaultedMetric = true; }
  metrics = metrics.slice(0, 8);
  const dims: DimensionRef[] = [];
  const timeWanted = parsed.granularity !== null || parsed.trend || (parsed.visualization !== null && ["line", "area", "area_stacked", "calendar_heatmap"].includes(parsed.visualization));
  const date: DimensionRef = { id: "date", granularity: parsed.granularity ?? (parsed.visualization === "calendar_heatmap" ? "day" : "month") };
  if (timeWanted) dims.push(date);
  for (const id of parsed.dimensions) if (dims.length < 2) dims.push(id === "category" ? { id, level: 1 } : { id });
  const query: Query = { metrics, dimensions: dims };
  if (dims.length && dims[0].id !== "date") query.sort = { by: "value", metric: metrics[0], direction: "desc" };
  if (parsed.top) query.top = { n: parsed.top, other: true };
  if (parsed.comparison && parsed.comparison !== "none") query.comparison = true;
  const blocks: ReportDefinition["blocks"] = [];
  let fitted: FittedVisualization | null = null;
  if (dims.length === 0 && (!parsed.visualization || parsed.visualization === "kpi")) {
    blocks.push(query.comparison ? { id: "kpi_1", type: "metric", metrics: metrics.slice(0, 6), comparison: true } : { id: "kpi_1", type: "metric", metrics: metrics.slice(0, 6) });
  } else {
    fitted = fitVisualization(query, parsed.visualization ?? defaultVisualization(query, parsed.trend));
    if (["pie", "donut"].includes(fitted.visualization.type) && !fitted.query.top) fitted.query.top = { n: 10, other: true };
    blocks.push({ id: "chart_1", type: "chart", query: fitted.query, visualization: fitted.visualization, width: "full" });
    if (fitted.visualization.type !== "table" && fitted.visualization.type !== "pivot" && fitted.query.dimensions.length > 0) {
      blocks.push({ id: "table_1", type: "table", query: structuredClone(fitted.query), width: "full" });
    }
  }
  const definition: ReportDefinition = {
    schema: REPORT_SCHEMA,
    title: titleFrom(text),
    period: parsed.period ?? { preset: "last_12_months" },
    comparison: parsed.comparison ?? "none",
    currency: "base",
    filters: [],
    blocks,
    origin: { kind: "system", level: 1 },
  };
  return { definition, fitted, defaultedMetric };
}

const needsAi = (key = "reports.resolve.needs_ai", params?: Record<string, string | number>): ResolveOutcome => ({ level: 2, definition: null, explanation: params ? { key, params } : { key } });

/** Library-first resolution (Level 0–3). Never throws, never calls a model. */
export function resolve(text: string, context: ResolveContext): ResolveOutcome {
  const normalized = normalizeRequest(text);
  if (!normalized) return { level: 3, definition: null, explanation: { key: "reports.resolve.empty" } };

  // Level 0: validated learned configurations, then personal templates (exact phrasing / title).
  for (const learned of context.learned ?? []) {
    if (!learned.phrases.some((phrase) => normalizeRequest(phrase) === normalized)) continue;
    if (!validateDefinition(learned.definition).ok) continue;
    const def = structuredClone(learned.definition);
    def.origin = { kind: "learned", level: 0 };
    return { level: 0, definition: def, explanation: { key: "reports.resolve.matched_learned" }, matched: { kind: "learned", id: learned.id } };
  }
  const parsed = parseRequest(text, context.today);
  for (const personal of context.personalTemplates ?? []) {
    const title = normalizeRequest(personal.title);
    if (!title || title.length < 3) continue;
    const exact = normalized === title;
    const named = !exact && normalized.includes(title) && (parsed.open || parsed.intent) && parsed.residue.every((word) => title.includes(word));
    if (!exact && !named) continue;
    if (!validateDefinition(personal.definition).ok) continue;
    const def = applyOverrides(structuredClone(personal.definition), parsed);
    return { level: 0, definition: def, explanation: { key: "reports.resolve.matched_personal", params: { title: personal.title } }, matched: { kind: "personal_template", id: personal.uuid } };
  }

  // Level 3: explicitly unsupported capabilities are explained, never approximated.
  if (parsed.unsupported.length) {
    const first = parsed.unsupported[0];
    return { level: 3, definition: null, explanation: { key: `reports.resolve.unsupported.${first.kind}`, params: { capability: first.id } } };
  }

  const composing = (parsed.dimensions.length > 0 || parsed.visualization !== null || parsed.granularity !== null || (parsed.trend && parsed.metrics.length > 0))
    && (parsed.metrics.length > 0 || parsed.dimensions.length > 0);
  const anything = parsed.metrics.length > 0 || parsed.dimensions.length > 0 || parsed.visualization !== null || parsed.template !== null;
  const reportIntent = parsed.intent || parsed.open || anything || parsed.period !== null;
  if (parsed.residue.length > 0 && reportIntent) return needsAi("reports.resolve.unrecognized_terms", { terms: parsed.residue.slice(0, 5).join(" ") });

  // Level 0: system templates (and the report.open command when the person asked to open one).
  if (parsed.template && !parsed.shapeOutsideTemplate) {
    const entry = templateEntry(parsed.template.id) as TemplateEntry;
    const missing = missingFeatures(entry.requires, context.features);
    if (missing.length) return unavailable(missing);
    const def = applyOverrides(definitionFromTemplate(entry.id), parsed);
    if (parsed.open) {
      def.origin = { kind: "system", level: 0, command: "report.open" };
      return { level: 0, definition: def, explanation: { key: "reports.resolve.command_open", params: { template: entry.id } }, matched: { kind: "command", id: "report.open" } };
    }
    return { level: 0, definition: def, explanation: { key: "reports.resolve.matched_template", params: { template: entry.id } }, matched: { kind: "system_template", id: entry.id } };
  }
  if (parsed.open && !anything) {
    const def = applyOverrides(definitionFromTemplate("general_financial_report"), parsed);
    def.origin = { kind: "system", level: 0, command: "report.open" };
    return { level: 0, definition: def, explanation: { key: "reports.resolve.command_open", params: { template: "general_financial_report" } }, matched: { kind: "command", id: "report.open" } };
  }

  // Level 1: composition from registered parts.
  if (composing || parsed.metrics.length > 0) {
    const { definition, fitted, defaultedMetric } = compose(parsed, text);
    const missing = missingFeatures(definitionNeeds(definition), context.features);
    if (missing.length) return unavailable(missing);
    if (!validateDefinition(definition).ok) return needsAi();
    const vizUsed = fitted?.visualization.type ?? "kpi";
    if (fitted?.downgraded) {
      return { level: 1, definition, explanation: { key: "reports.resolve.visualization_downgraded", params: { requested: fitted.downgraded.requested, used: fitted.downgraded.used, reason: fitted.downgraded.reason } } };
    }
    const params: Record<string, string | number> = { metrics: definition.blocks[0].type === "metric" ? definition.blocks[0].metrics.join(",") : fitted!.query.metrics.join(","), dimensions: fitted ? fitted.query.dimensions.map((d) => d.id).join(",") : "", visualization: vizUsed };
    return { level: 1, definition, explanation: { key: defaultedMetric ? "reports.resolve.composed_default_metric" : "reports.resolve.composed", params } };
  }

  if (reportIntent) return needsAi();
  return { level: 3, definition: null, explanation: { key: "reports.resolve.not_a_report_request" } };
}
