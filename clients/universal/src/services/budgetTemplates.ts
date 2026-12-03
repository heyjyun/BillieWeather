import { randomId } from "./ids";
import type { FinanceStore } from "./store";
import { PLANNING_METHODS, type PlanningMethod } from "./budgetPlanning";

export type BudgetDraft = { method: PlanningMethod; period: "month" | "year"; scope: string; amount: string; alert: string };
export type PersonalTemplate = { id: string; name: string; draft: BudgetDraft; document: string };
const prefix = "budget_template:";

export async function personalTemplates(store: FinanceStore): Promise<PersonalTemplate[]> {
  const rows = await store.sql.select<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key GLOB 'budget_template:*'");
  return rows.map(({ key, value }) => ({ ...JSON.parse(value), id: key.slice(prefix.length), document: value }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function savePersonalTemplate(store: FinanceStore, name: string, draft: BudgetDraft, previous?: PersonalTemplate) {
  name = name.trim();
  if (!name || name.length > 100 || !PLANNING_METHODS.includes(draft.method) || !["month", "year"].includes(draft.period) ||
      !/^\d+(\.\d{1,2})?$/.test(draft.amount) || Number(draft.amount) <= 0 || Number(draft.amount) >= 10 ** 13 ||
      !/^\d+$/.test(draft.alert) || Number(draft.alert) < 1 || Number(draft.alert) > 100) throw new Error("invalid");
  const document = JSON.stringify({ name, draft });
  const key = prefix + (previous?.id ?? randomId());
  if (previous && previous.document === document) return;
  const result = await store.record("budget", ({ sql }) => previous
    ? sql.execute("UPDATE settings SET value = ? WHERE key = ? AND value = ?", [document, key, previous.document])
    : sql.execute("INSERT INTO settings (key, value) VALUES (?, ?)", [key, document]));
  if (result.rowsAffected !== 1) throw new Error("conflict");
}

export async function deletePersonalTemplate(store: FinanceStore, template: PersonalTemplate) {
  const result = await store.record("budget", ({ sql }) =>
    sql.execute("DELETE FROM settings WHERE key = ? AND value = ?", [prefix + template.id, template.document]));
  if (result.rowsAffected !== 1) throw new Error("conflict");
}
