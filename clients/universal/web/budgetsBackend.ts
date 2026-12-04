// The website's BudgetsBackend: CSRF-protected fetch calls to the JSON responses of
// Finance::BudgetsController (index/create/update/destroy on the existing `resources :budgets` route, no
// new routes) and Finance::BudgetTemplatesController (personal templates). Amounts cross the wire as
// decimal strings in Finance::BudgetActions' own format; the server validates every write.
import { centsToDecimalString } from "@billie/finance-core";
import {
  BudgetsBackendError, type BudgetFormDraft, type BudgetsBackend, type BudgetsSnapshot, type BudgetSummary,
  type HistoryItem, type NotificationItem, type PersonalTemplateItem, type ScopeOption,
} from "../src/pages/BudgetsHome";
import { PLANNING_METHODS, type PlanningMethod } from "../src/services/budgetPlanning";
import { BUDGET_VIEWS, type BudgetView } from "../../../packages/finance-core/src/budget/templates";

export interface BudgetsEndpoints {
  list: string; // GET (snapshot) / POST (create)
  create: string;
  update: string; // "__ID__" placeholder, PATCH
  destroy: string; // "__ID__" placeholder, DELETE
  templates: string; // GET personal templates
  template: string; // "__ID__" placeholder, PATCH / DELETE
  plan: string; // "__ID__" placeholder: the server-rendered plan panel page (?plan=<id>#budget-plan)
  dismiss_notification: string; // "__ID__" placeholder, PATCH
}

const csrf = () => document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "";
export const withId = (template: string, id: string) => template.replace("__ID__", encodeURIComponent(id));

async function jsonCall<T>(url: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "same-origin",
      ...init,
      headers: { Accept: "application/json", ...(init.method && init.method !== "GET" ? { "Content-Type": "application/json", "X-CSRF-Token": csrf() } : {}), ...init.headers },
    });
  } catch {
    throw new BudgetsBackendError("network");
  }
  if (response.status === 404) throw new BudgetsBackendError("not_found");
  if (response.status === 422) {
    let detail: string | undefined;
    try {
      const body = (await response.json()) as { errors?: unknown };
      if (Array.isArray(body.errors)) detail = body.errors.filter((item): item is string => typeof item === "string").join(" ") || undefined;
    } catch { /* no detail */ }
    throw new BudgetsBackendError("invalid", detail);
  }
  if (!response.ok) throw new BudgetsBackendError("failed");
  if (response.status === 204) return undefined as T;
  try { return (await response.json()) as T; } catch { throw new BudgetsBackendError("invalid"); }
}

const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
const LEVELS = new Set(["ok", "warning", "over"]);
const STATES = new Set(["draft", "scheduled", "active", "paused", "completed", "archived"]);
const isMethod = (value: unknown): value is PlanningMethod => typeof value === "string" && (PLANNING_METHODS as string[]).includes(value);
const isView = (value: unknown): value is BudgetView => typeof value === "string" && (BUDGET_VIEWS as string[]).includes(value);

export function budgetFromJson(j: any): BudgetSummary {
  if (!j || j.id == null || typeof j.label !== "string" || typeof j.period !== "string" || !Number.isInteger(j.amount_cents) ||
      !Number.isInteger(j.spent_cents) || !Number.isInteger(j.remaining_cents) || !LEVELS.has(j.level)) throw new BudgetsBackendError("invalid");
  return {
    id: String(j.id), label: j.label, period: j.period, category: text(j.category), projectId: text(j.project_id), projectName: text(j.project_name),
    amountCents: j.amount_cents, alertPercent: Number(j.alert_percent ?? 90), method: isMethod(j.method) ? j.method : null,
    status: STATES.has(j.status) ? j.status : null, from: String(j.from), to: String(j.to), spentCents: j.spent_cents,
    remainingCents: j.remaining_cents, ratio: typeof j.ratio === "number" ? j.ratio : null, level: j.level, missing: Number(j.missing ?? 0),
    updatedAt: text(j.updated_at), view: isView(j.view) ? j.view : null,
  };
}

/** Rails template drafts use the create params' names; the form uses the shared draft shape. */
export function draftFromJson(j: any): Partial<BudgetFormDraft> {
  if (!j || typeof j !== "object") return {};
  const draft: Partial<BudgetFormDraft> = {};
  if (typeof j.scope === "string") draft.scope = j.scope;
  if (typeof j.period === "string") draft.period = j.period;
  if (isMethod(j.planning_method)) draft.method = j.planning_method;
  if (j.amount != null && j.amount !== "") draft.amount = String(j.amount);
  if (j.alert_percent != null && j.alert_percent !== "") draft.alert = String(j.alert_percent);
  return draft;
}

function templateFromJson(j: any): PersonalTemplateItem {
  if (!j || j.id == null || typeof j.name !== "string") throw new BudgetsBackendError("invalid");
  return { id: String(j.id), name: j.name, description: text(j.description), draft: draftFromJson(j.draft) };
}

function historyFromJson(j: any): HistoryItem {
  return { id: String(j.id), at: String(j.at), budgetLabel: String(j.budget_label ?? ""), label: String(j.label ?? j.operation ?? ""), reason: text(j.reason) };
}

function notificationFromJson(j: any): NotificationItem {
  const payload = j.payload && typeof j.payload === "object" ? j.payload : {};
  return {
    id: String(j.id), at: String(j.at), budgetLabel: String(j.budget_label ?? ""), kind: String(j.kind ?? ""),
    payload: { amount: text(payload.amount) ?? undefined, threshold: typeof payload.threshold === "number" ? payload.threshold : undefined, date: text(payload.date) ?? undefined },
  };
}

export function snapshotFromJson(j: any): BudgetsSnapshot {
  if (!j || !Array.isArray(j.budgets) || !Array.isArray(j.scopes) || !Array.isArray(j.periods)) throw new BudgetsBackendError("invalid");
  return {
    budgets: j.budgets.map(budgetFromJson),
    scopes: j.scopes.map((s: any): ScopeOption => {
      const groups = ["category", "project", "tag", "account"] as const;
      const group = (groups as readonly string[]).includes(s.group) ? (s.group as ScopeOption["group"]) : "total";
      return { value: String(s.value ?? ""), label: String(s.label ?? ""), group };
    }),
    periods: j.periods.map((p: any) => ({ value: String(p.value), label: String(p.label ?? p.value) })),
    currency: typeof j.currency === "string" ? j.currency : "USD",
    history: Array.isArray(j.history) ? j.history.map(historyFromJson) : [],
    notifications: Array.isArray(j.notifications) ? j.notifications.map(notificationFromJson) : [],
    templates: Array.isArray(j.templates) ? j.templates.map(templateFromJson) : [],
  };
}

const amount = (cents: number) => centsToDecimalString(cents);

export function webBudgetsBackend(endpoints: BudgetsEndpoints): BudgetsBackend {
  return {
    async load() {
      return snapshotFromJson(await jsonCall(endpoints.list));
    },
    async create(input) {
      await jsonCall(endpoints.create, { method: "POST", body: JSON.stringify({ budget: {
        scope: input.scope, period: input.period, planning_method: input.method, amount: amount(input.amountCents), alert_percent: String(input.alertPercent),
      } }) });
    },
    async update(id, input) {
      await jsonCall(withId(endpoints.update, id), { method: "PATCH", body: JSON.stringify({ budget: {
        period: input.period, amount: amount(input.amountCents), alert_percent: String(input.alertPercent),
      } }) });
    },
    async remove(id) {
      await jsonCall<void>(withId(endpoints.destroy, id), { method: "DELETE" });
    },
    async setView(id, view) {
      await jsonCall(withId(endpoints.update, id), { method: "PATCH", body: JSON.stringify({ budget: { operation: "view", view } }) });
    },
    async dismissNotification(id) {
      await jsonCall<void>(withId(endpoints.dismiss_notification, id), { method: "PATCH" });
    },
    templates: {
      async rename(id, name) {
        await jsonCall(withId(endpoints.template, id), { method: "PATCH", body: JSON.stringify({ template: { name } }) });
      },
      async remove(id) {
        await jsonCall<void>(withId(endpoints.template, id), { method: "DELETE" });
      },
    },
  };
}
