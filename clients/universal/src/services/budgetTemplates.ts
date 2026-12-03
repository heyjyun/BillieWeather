// Personal budget templates on the device (Budget spec §5.4), kept in `settings` under budget_template:<id> so
// Undo/Redo covers them (migration 0025). A template stores the legacy budget-form draft and, from version 2,
// the full method/period/scope plan built by finance-core (templates.ts BudgetTemplateDraft), plus optional
// description, category and search keywords, so personal templates search and reuse like system ones.
import { randomId } from "./ids";
import type { FinanceStore } from "./store";
import { PLANNING_METHODS, type PlanningMethod } from "./budgetPlanning";
import { periodProblems } from "../../../../packages/finance-core/src/budget/periods";
import { scopeProblems } from "../../../../packages/finance-core/src/budget/scopes";
import { rolloverProblems } from "../../../../packages/finance-core/src/budget/rollover";
import { DEFAULT_AUTOMATION, DEFAULT_NOTIFICATION_PREFERENCES } from "../../../../packages/finance-core/src/budget/notifications";
import {
  personalTemplateEntry, personalTemplateProblems, reuseDraftFor, type BudgetTemplate, type BudgetTemplateDraft, type TemplateCategory,
} from "../../../../packages/finance-core/src/budget/templates";

export type BudgetDraft = { method: PlanningMethod; period: "month" | "year"; scope: string; amount: string; alert: string };
export type PersonalTemplateDetails = { plan?: BudgetTemplateDraft; description?: string; category?: TemplateCategory; keywords?: string[] };
export type PersonalTemplate = { id: string; name: string; draft: BudgetDraft; document: string } & PersonalTemplateDetails;
const prefix = "budget_template:";

export async function personalTemplates(store: FinanceStore): Promise<PersonalTemplate[]> {
  const rows = await store.sql.select<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key GLOB 'budget_template:*'");
  return rows.map(({ key, value }) => ({ ...JSON.parse(value), id: key.slice(prefix.length), document: value }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function validDraft(draft: BudgetDraft): boolean {
  return PLANNING_METHODS.includes(draft.method) && ["month", "year"].includes(draft.period) &&
    /^\d+(\.\d{1,2})?$/.test(draft.amount) && Number(draft.amount) > 0 && Number(draft.amount) < 10 ** 13 &&
    /^\d+$/.test(draft.alert) && Number(draft.alert) >= 1 && Number(draft.alert) <= 100;
}

function validDetails(name: string, details: PersonalTemplateDetails): boolean {
  if (details.keywords && !(details.keywords.length <= 30 && details.keywords.every((k) => typeof k === "string" && k.trim() && k.length <= 60))) return false;
  if (!details.plan) return details.description === undefined || details.description.length <= 500;
  const plan = details.plan;
  return personalTemplateProblems({ name, description: details.description, draft: plan, category: details.category }, PLANNING_METHODS).length === 0 &&
    periodProblems(plan.period).every((problem) => problem === "ends_on_required") &&
    scopeProblems(plan.scope).length === 0 && rolloverProblems(plan.rollover).length === 0;
}

export async function savePersonalTemplate(store: FinanceStore, name: string, draft: BudgetDraft, previous?: PersonalTemplate, details: PersonalTemplateDetails = {}) {
  name = name.trim();
  if (!name || name.length > 100 || !validDraft(draft) || !validDetails(name, details)) throw new Error("invalid");
  const extra = Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined));
  const document = JSON.stringify({ name, draft, ...extra });
  const key = prefix + (previous?.id ?? randomId());
  if (previous && previous.document === document) return;
  const result = await store.record("budget", ({ sql }) => previous
    ? sql.execute("UPDATE settings SET value = ? WHERE key = ? AND value = ?", [document, key, previous.document])
    : sql.execute("INSERT INTO settings (key, value) VALUES (?, ?)", [key, document]));
  if (result.rowsAffected !== 1) throw new Error("conflict");
}

/** A copy under a new id (§11 "duplicate"), named "<name> (copy)" unless a name is given. */
export async function duplicatePersonalTemplate(store: FinanceStore, template: PersonalTemplate, name?: string) {
  const { plan, description, category, keywords } = template;
  await savePersonalTemplate(store, (name?.trim() || `${template.name} (copy)`).slice(0, 100), template.draft, undefined, { plan, description, category, keywords });
}

export async function deletePersonalTemplate(store: FinanceStore, template: PersonalTemplate) {
  const result = await store.record("budget", ({ sql }) =>
    sql.execute("DELETE FROM settings WHERE key = ? AND value = ?", [prefix + template.id, template.document]));
  if (result.rowsAffected !== 1) throw new Error("conflict");
}

/** The template's plan moved to `today` for reuse in a future period; null for version-1 templates. */
export function reusablePlan(template: PersonalTemplate, today: string): BudgetTemplateDraft | null {
  return template.plan ? reuseDraftFor({ ...template.plan, templateId: `personal:${template.id}` }, today) : null;
}

/** Library entries for search and the template grid (version-1 templates appear with their legacy settings). */
export function personalLibraryEntries(templates: readonly PersonalTemplate[]): BudgetTemplate[] {
  return templates.map((template) => {
    const plan: BudgetTemplateDraft = template.plan ?? {
      templateId: `personal:${template.id}`, name: template.name, purpose: template.category ?? "custom", method: template.draft.method, methods: [template.draft.method],
      period: { kind: template.draft.period }, scope: { match: "all", include: {} }, view: "progress", currency: null,
      amountMinor: Math.round(Number(template.draft.amount) * 100), allocations: [], percentages: [], fundingBase: null, goal: null, forecast: null,
      dailyLimitMinor: null, rollover: { mode: "none" }, notifications: DEFAULT_NOTIFICATION_PREFERENCES, automation: DEFAULT_AUTOMATION, required: [], hints: [],
    };
    return personalTemplateEntry({ id: `personal:${template.id}`, name: template.name, description: template.description, category: template.category, keywords: template.keywords, draft: plan });
  });
}
