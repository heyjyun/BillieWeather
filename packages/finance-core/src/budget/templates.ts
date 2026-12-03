// Budget Template Library (Budget spec §5). A structured, extensible catalog: the system templates are data
// in packages/finance-core/schema/budget-templates.json (read by Rails too, app/models/finance/budget_template.rb),
// so adding a template is a data entry, never a new UI implementation. Search is deterministic keyword /
// synonym / token matching (System 0): no model call, so it never fabricates a template that doesn't exist.
//
// A template recommends a purpose, a budgeting method, a period, a scope, allocation lines and a view.
// `templateDraft` turns it into a real, method-specific budget draft (allocations for category/envelope/
// zero-based, percentage groups, a goal block, revenue & expense forecast fields, a scope, a period config),
// never just a spending limit. Templates are starting points: every field of the draft stays editable,
// and amounts are left unknown (null) for the person or Billie to fill in, never invented or zeroed.
// Personal templates (user-created, §5.4) share the same draft shape: `personalTemplateFromDraft`.
import library from "../../schema/budget-templates.json";
import schema from "../../schema/financial-schema.json";
import type { BudgetMethod } from "../ledger/domain";
import type { AllocationKind } from "./engine";
import { DEFAULT_AUTOMATION, DEFAULT_NOTIFICATION_PREFERENCES, type AutomationRules, type NotificationPreferences } from "./notifications";
import { addDays, type BudgetPeriodKind, type PeriodConfig } from "./periods";
import { NO_ROLLOVER, type RolloverPolicy } from "./rollover";
import type { BudgetScope } from "./scopes";

/** A template's recommended cadence (§7): every period kind is a valid recommendation. */
export type RecommendedPeriod = BudgetPeriodKind;

export type TemplateCategory =
  | "personal_household"
  | "travel"
  | "shopping"
  | "life_events"
  | "financial_goals"
  | "education"
  | "health_wellness"
  | "transportation"
  | "business_freelance"
  | "projects"
  | "custom";

export const TEMPLATE_CATEGORIES: TemplateCategory[] = [
  "personal_household",
  "travel",
  "shopping",
  "life_events",
  "financial_goals",
  "education",
  "health_wellness",
  "transportation",
  "business_freelance",
  "projects",
  "custom",
];

/** Presentation styles (§15). A view is a preference only; it never changes calculations. */
export type BudgetView = "table" | "card" | "progress" | "pie" | "bar" | "timeline" | "trend" | "variance";
export const BUDGET_VIEWS = schema.budget_views as BudgetView[];

export interface BlueprintLine {
  /** Stable key for localized labels (clients may translate; `label` is the English fallback). */
  key: string;
  label: string;
  kind: AllocationKind;
  /** Built-in category names, only where the mapping is unambiguous; empty = the person chooses. */
  categories: string[];
  /** Percentage groups only. */
  percent?: number;
}

export interface TemplateBlueprint {
  /** Allocation lines (category, envelope, zero-based and hybrid budgets). */
  lines?: BlueprintLine[];
  /** Percentage groups (percentage budgets). */
  groups?: BlueprintLine[];
  /** What the percentages divide (default income). */
  fundingBase?: "income" | "custom";
  /** Simple budgets: the scope's categories. */
  scopeCategories?: string[];
  goal?: { frequency: "weekly" | "monthly" };
  goalKind?: "savings" | "debt";
  /** Revenue & expense budgets: forecast fields to fill. */
  forecast?: boolean;
  /** Personal or business activity for the scope. */
  activity?: "personal" | "business";
  /** Hybrid budgets: the compatible methods combined. */
  hybrid?: BudgetMethod[];
  /** Hybrid travel budgets: a daily spending limit on top of the category plan. */
  dailyLimit?: boolean;
  rollover?: RolloverPolicy;
  /** Plan in home currency and view the destination's: prompts for a local currency. */
  currencyHint?: "destination";
}

export interface BudgetTemplate {
  id: string;
  category: TemplateCategory;
  /** English canonical name; clients may localize by id, falling back to this. */
  name: string;
  description: string;
  /** Search terms: English synonyms plus localized terms (zh, es, ja, ko). */
  keywords: string[];
  recommendedMethod: BudgetMethod;
  recommendedPeriod: RecommendedPeriod;
  recommendedView: BudgetView;
  /** The purpose the budget serves (independent of method and view); system templates use their category. */
  purpose: TemplateCategory;
  icon: string;
  /** Shown before "View all". */
  popular: boolean;
  blueprint: TemplateBlueprint;
  /** Personal templates only. */
  personal?: boolean;
}

export const BUDGET_TEMPLATES: BudgetTemplate[] = library.templates as BudgetTemplate[];

// --- Search (§5.2) ---------------------------------------------------------------------------------

export interface TemplateSearchResult {
  template: BudgetTemplate;
  /** Higher is more relevant: 3 name, 2.5 exact keyword, 2 keyword substring, 1.5 category, 1 description,
   * then token matches for natural-language queries ("trip to Japan in winter"). */
  score: number;
}

const STOP_WORDS = new Set(["a", "an", "the", "for", "to", "of", "in", "on", "my", "our", "i", "we", "and", "or", "with", "budget", "plan", "planning", "want", "need", "am", "im", "i'm", "going", "new"]);
const CATEGORY_WORDS: Record<TemplateCategory, string[]> = {
  personal_household: ["personal", "household", "home", "living"],
  travel: ["travel", "trip", "vacation", "holiday"],
  shopping: ["shopping", "purchase", "buy"],
  life_events: ["life", "event", "wedding", "baby", "moving"],
  financial_goals: ["goal", "savings", "save", "debt"],
  education: ["education", "school", "study", "course"],
  health_wellness: ["health", "wellness", "medical"],
  transportation: ["transportation", "car", "vehicle", "commute"],
  business_freelance: ["business", "freelance", "work"],
  projects: ["project", "projects"],
  custom: ["custom"],
};

const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim();
const tokens = (text: string) => normalize(text).split(/[\s,.;:!?/()"'“”]+/u).filter((token) => token.length > 1 && !STOP_WORDS.has(token));

function scoreTemplate(template: BudgetTemplate, needle: string): number {
  const name = normalize(template.name);
  const keywords = template.keywords.map(normalize);
  let score = 0;
  if (name.includes(needle)) score = 3;
  else if (keywords.includes(needle)) score = 2.5;
  else if (keywords.some((keyword) => keyword.includes(needle))) score = 2;
  else if (CATEGORY_WORDS[template.category].includes(needle) || normalize(template.category).replace(/_/g, " ") === needle) score = 1.5;
  else if (normalize(template.description).includes(needle)) score = 1;
  if (score > 0) return score;
  // A sentence that contains the template's name or one of its keywords ("I'm planning a road trip").
  if (name.length > 2 && needle.includes(name)) return 1.8;
  if (keywords.some((keyword) => keyword.length > 2 && needle.includes(keyword))) return 1.6;
  // Natural-language fallback: the share of meaningful query tokens that hit a name word or keyword.
  const words = tokens(needle);
  if (words.length < 2) return 0;
  const haystack = [name, ...keywords, normalize(template.description), ...CATEGORY_WORDS[template.category]];
  const hits = words.filter((word) => haystack.some((field) => field.split(/\s+/u).includes(word) || (word.length > 3 && field.includes(word))));
  return hits.length === 0 ? 0 : Math.round((hits.length / words.length) * 90) / 100;
}

/** Deterministic search (§5.2) over names, categories, keywords, synonyms, localized terms, descriptions and
 * natural-language token matches; includes personal templates when passed. Empty query returns every
 * template (score 0) so "browse all" and "search" share one code path. */
export function searchTemplates(query: string, templates: readonly BudgetTemplate[] = BUDGET_TEMPLATES): TemplateSearchResult[] {
  const needle = normalize(query);
  if (!needle) return templates.map((template) => ({ template, score: 0 }));
  const results: TemplateSearchResult[] = [];
  for (const template of templates) {
    const score = scoreTemplate(template, needle);
    if (score > 0) results.push({ template, score });
  }
  return results.sort((a, b) => b.score - a.score || Number(Boolean(b.template.personal)) - Number(Boolean(a.template.personal)) || a.template.name.localeCompare(b.template.name));
}

export function templatesByCategory(category: TemplateCategory, templates: readonly BudgetTemplate[] = BUDGET_TEMPLATES): BudgetTemplate[] {
  return templates.filter((template) => template.category === category);
}

export function findTemplate(id: string, templates: readonly BudgetTemplate[] = BUDGET_TEMPLATES): BudgetTemplate | undefined {
  return templates.find((template) => template.id === id);
}

/** The compact initial grid (§5.3): popular templates first, then the rest, at most `limit`. */
export function featuredTemplates(limit = 8, templates: readonly BudgetTemplate[] = BUDGET_TEMPLATES): BudgetTemplate[] {
  return [...templates.filter((t) => t.popular), ...templates.filter((t) => !t.popular)].slice(0, limit);
}

// --- Template → draft (§5.4, §11 "create from a template") ---------------------------------------------

export interface DraftAllocation {
  key: string;
  label: string;
  kind: AllocationKind;
  categories: string[];
  /** Unknown until the person or Billie fills it in. */
  plannedMinor: number | null;
}

export interface DraftPercentage {
  key: string;
  label: string;
  kind: AllocationKind;
  percent: number;
}

export interface DraftForecast {
  expectedRevenueMinor: number | null;
  costOfGoodsMinor: number | null;
  fixedOperatingExpensesMinor: number | null;
  variableOperatingExpensesMinor: number | null;
  taxReserveMinor: number | null;
  capitalExpendituresMinor: number | null;
  financingObligationsMinor: number | null;
  ownerDistributionsMinor: number | null;
}

export interface BudgetTemplateDraft {
  templateId: string | null;
  name: string;
  purpose: TemplateCategory;
  method: BudgetMethod;
  /** Hybrid budgets: the combined methods (validated by the methods engine). */
  methods: BudgetMethod[];
  period: PeriodConfig;
  scope: BudgetScope;
  view: BudgetView;
  currency: string | null;
  /** Total limit / available funding; null until provided. */
  amountMinor: number | null;
  allocations: DraftAllocation[];
  percentages: DraftPercentage[];
  fundingBase: "income" | "custom" | null;
  goal: { kind: "savings" | "debt"; targetMinor: number | null; targetDate: string | null; frequency: "weekly" | "monthly" } | null;
  forecast: DraftForecast | null;
  dailyLimitMinor: number | null;
  rollover: RolloverPolicy;
  notifications: NotificationPreferences;
  automation: AutomationRules;
  /** Fields the person must still provide before activation (the draft is saved as a draft until then). */
  required: string[];
  /** Hints the UI should prompt for (never applied silently). */
  hints: string[];
}

export interface DraftContext {
  /** The user's local date (periods.localDateIn). */
  today: string;
  currency?: string | null;
  monthStartDay?: number;
  weekStartDay?: number;
  fiscalYearStartMonth?: number;
}

const EMPTY_FORECAST: DraftForecast = {
  expectedRevenueMinor: null, costOfGoodsMinor: null, fixedOperatingExpensesMinor: null, variableOperatingExpensesMinor: null,
  taxReserveMinor: null, capitalExpendituresMinor: null, financingObligationsMinor: null, ownerDistributionsMinor: null,
};

function draftPeriod(kind: BudgetPeriodKind, ctx: DraftContext): PeriodConfig {
  switch (kind) {
    case "month": return { kind, monthStartDay: ctx.monthStartDay ?? 1 };
    case "weekly": return { kind, weekStartDay: ctx.weekStartDay ?? 1 };
    case "biweekly": return { kind, weekStartDay: ctx.weekStartDay ?? 1, anchorDate: ctx.today, startsOn: ctx.today };
    case "quarter":
    case "year": return { kind, fiscalYearStartMonth: ctx.fiscalYearStartMonth ?? 1 };
    case "daily": return { kind };
    // One-off kinds start today by default and keep their end unknown until the person picks it.
    case "custom_range":
    case "one_time":
    case "until_goal_reached": return { kind, startsOn: ctx.today };
  }
}

/** A complete, method-specific budget draft from a template. Pure: same template + context → same draft. */
export function templateDraft(template: BudgetTemplate, ctx: DraftContext): BudgetTemplateDraft {
  const bp = template.blueprint ?? {};
  const method = template.recommendedMethod;
  const methods = method === "hybrid" ? [...(bp.hybrid ?? [])] : [method];
  const required: string[] = [];
  const hints: string[] = [];
  const period = draftPeriod(template.recommendedPeriod, ctx);
  if (period.kind === "custom_range") required.push("period.endsOn");

  const lines = (bp.lines ?? []).map((line) => ({ key: line.key, label: line.label, kind: line.kind, categories: [...line.categories], plannedMinor: null }));
  const percentages = method === "percentage" ? (bp.groups ?? []).map((group) => ({ key: group.key, label: group.label, kind: group.kind, percent: group.percent ?? 0 })) : [];
  const goal = method === "goal" || methods.includes("goal")
    ? { kind: bp.goalKind ?? "savings", targetMinor: null, targetDate: null, frequency: bp.goal?.frequency ?? "monthly" } as const
    : null;
  const forecast = method === "revenue_expense" || methods.includes("revenue_expense") ? { ...EMPTY_FORECAST } : null;

  // Scope: the union of the plan's line categories (a category always includes its descendants), or the
  // simple budget's categories, or all spending. Uncategorized lines stay out until the person maps them.
  const lineCategories = [...new Set([...lines.flatMap((line) => line.kind === "spending" ? line.categories : []), ...(bp.scopeCategories ?? [])])];
  const scope: BudgetScope = { match: "all", include: {} };
  if (lineCategories.length > 0 && !(lines.length > 0 && lines.some((line) => line.kind === "spending" && line.categories.length === 0))) {
    scope.include = { categories: lineCategories, includeDescendants: true };
  } else if (lines.some((line) => line.categories.length === 0)) {
    hints.push("map_line_categories");
  }
  if (bp.activity) scope.include = { ...scope.include, activity: [bp.activity] };

  if (method === "goal") required.push("goal.targetMinor");
  else if (method === "revenue_expense") required.push("forecast.expectedRevenueMinor");
  else if (method === "percentage") required.push("amountMinor");
  else if (lines.length > 0) required.push("allocations.plannedMinor");
  else required.push("amountMinor");
  if (method === "hybrid" && goal) required.push("goal.targetMinor");
  if (bp.dailyLimit) required.push("dailyLimitMinor");
  if (bp.currencyHint === "destination") hints.push("choose_local_currency");
  if (method === "percentage") hints.push("funding_base_income");

  return {
    templateId: template.id,
    name: template.name,
    purpose: template.purpose ?? template.category,
    method,
    methods,
    period,
    scope,
    view: template.recommendedView ?? "progress",
    currency: ctx.currency ?? null,
    amountMinor: null,
    allocations: method === "percentage" ? [] : lines,
    percentages,
    fundingBase: method === "percentage" ? bp.fundingBase ?? "income" : null,
    goal,
    forecast,
    dailyLimitMinor: null,
    rollover: bp.rollover ? { ...bp.rollover } : { ...NO_ROLLOVER },
    notifications: { ...DEFAULT_NOTIFICATION_PREFERENCES, kinds: { ...DEFAULT_NOTIFICATION_PREFERENCES.kinds } },
    automation: { ...DEFAULT_AUTOMATION },
    required: [...new Set(required)],
    hints,
  };
}

/** Move a draft's dated period forward so a saved template can be reused for a future period. */
export function reuseDraftFor(draft: BudgetTemplateDraft, today: string): BudgetTemplateDraft {
  const period = { ...draft.period };
  if (period.startsOn && period.endsOn) {
    const length = Math.round((Date.parse(`${period.endsOn}T00:00:00Z`) - Date.parse(`${period.startsOn}T00:00:00Z`)) / 86_400_000);
    period.startsOn = today;
    period.endsOn = addDays(today, length);
  } else if (period.startsOn) {
    period.startsOn = today;
  }
  if (period.kind === "biweekly") period.anchorDate = period.startsOn ?? today;
  return { ...draft, period };
}

export type PersonalTemplateProblem = "name_required" | "name_too_long" | "description_too_long" | "method_invalid" | "period_invalid" | "category_invalid" | "view_invalid";

/** Personal templates: a saved draft with a name. Validates the same limits Rails enforces. */
export function personalTemplateProblems(input: { name: string; description?: string | null; draft: Pick<BudgetTemplateDraft, "method" | "period" | "view">; category?: string }, methods: readonly string[], periods: readonly string[] = ["daily", "weekly", "biweekly", "month", "quarter", "year", "custom_range", "one_time", "until_goal_reached"]): PersonalTemplateProblem[] {
  const problems: PersonalTemplateProblem[] = [];
  const name = input.name.trim();
  if (!name) problems.push("name_required");
  if (name.length > 100) problems.push("name_too_long");
  if ((input.description ?? "").length > 500) problems.push("description_too_long");
  if (!methods.includes(input.draft.method)) problems.push("method_invalid");
  if (!periods.includes(input.draft.period.kind)) problems.push("period_invalid");
  if (input.category !== undefined && !TEMPLATE_CATEGORIES.includes(input.category as TemplateCategory)) problems.push("category_invalid");
  if (!BUDGET_VIEWS.includes(input.draft.view)) problems.push("view_invalid");
  return problems;
}

/** A personal template as a library entry, so search and the grid treat both kinds alike. */
export function personalTemplateEntry(input: { id: string; name: string; description?: string | null; category?: TemplateCategory; keywords?: string[]; draft: BudgetTemplateDraft }): BudgetTemplate {
  const draft = input.draft;
  return {
    id: input.id,
    category: input.category ?? "custom",
    name: input.name,
    description: input.description ?? "",
    keywords: input.keywords ?? [],
    recommendedMethod: draft.method,
    recommendedPeriod: draft.period.kind,
    recommendedView: draft.view,
    purpose: draft.purpose,
    icon: "settings",
    popular: false,
    personal: true,
    blueprint: {
      lines: draft.allocations.map((line) => ({ key: line.key, label: line.label, kind: line.kind, categories: line.categories })),
      groups: draft.percentages.map((group) => ({ key: group.key, label: group.label, kind: group.kind, categories: [], percent: group.percent })),
      rollover: draft.rollover,
    },
  };
}
