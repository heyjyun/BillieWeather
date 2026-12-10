// The apps' (Mac/Windows) Budgets page: the shared homepage (BudgetsHome.tsx) over the local SQLite
// book. The website mounts the same component with the Rails backend (clients/universal/web/budgets.tsx).
import { WebsiteBookEditor } from "../components/WebsiteBookEditor";
import { PersonalBudgetTemplates } from "./PersonalBudgetTemplates";
import { BudgetPlanPanel } from "./BudgetPlanPanel";
import type { BudgetDraft } from "../services/budgetTemplates";
import type { PlanningMethod } from "../services/budgetPlanning";
import { allCategories } from "@billie/finance-core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDraftState } from "../hooks/useMode";
import { categoryChoices } from "../components/common";
import { PlanWithBillie } from "../components/PlanWithBillie";
import { useFinance } from "../hooks/useFinance";
import { categoryLabel, useI18n } from "../i18n";
import { LedgerError, type Budget } from "../services/ledger";
import { BudgetsHome, type BudgetFormDraft, type BudgetsBackend, type BudgetsSlots, type BudgetSummary, type LifecycleStatus } from "./BudgetsHome";

/** `focus: "budget-<cents>"` (from NextStep's overspend/underbudgeted nudges) opens the New budget flow
 * pre-filled with that suggested amount. */
export function Budgets(props: { focus?: string | null } = {}) {
  const { activeDatabaseId } = useFinance();
  return <BookBudgets key={activeDatabaseId} {...props} />;
}

function BookBudgets({ focus = null }: { focus?: string | null }) {
  const { m } = useI18n();
  const x = m.ledger.budgets;
  const { store, activeDatabaseId, accounts, customCategories, categoryTree, currency, refresh, transactions } = useFinance();
  const cur = currency ?? accounts[0]?.currency ?? "USD";
  const suggested = focus?.startsWith("budget-") && /^\d+$/.test(focus.slice(7)) ? (Number(focus.slice(7)) / 100).toFixed(2) : null;
  const draftState = useDraftState<BudgetFormDraft>(`${activeDatabaseId}:budgets-page`, "budget",
    { method: "simple", period: "month", scope: "", amount: suggested ?? "", alert: "90" });
  const [monthStart, setMonthStart] = useState(1);
  const [monthStartError, setMonthStartError] = useState(false);
  const savedMonthStart = useRef(1);
  useEffect(() => { void store.ledger.monthStartDay().then((day) => { savedMonthStart.current = day; setMonthStart(day); }); }, [store]);

  const backend = useMemo<BudgetsBackend>(() => {
    let rows: Budget[] = [];
    const categories = allCategories(customCategories).filter((c) => categoryTree.kindOf(c) !== "transfer" && categoryTree.kindOf(c) !== "income");
    const plans = async () => {
      try {
        const found = await store.sql.select<{ budget_id: number; document: string }>("SELECT budget_id, document FROM budget_plans");
        return new Map(found.map((row) => {
          try { return [Number(row.budget_id), JSON.parse(row.document) as { method?: PlanningMethod; status?: LifecycleStatus }] as const; } catch { return [Number(row.budget_id), {}] as const; }
        }));
      } catch {
        return new Map<number, { method?: PlanningMethod; status?: LifecycleStatus }>();
      }
    };
    const write = async (action: () => Promise<void>) => { await action(); await refresh(); };
    return {
      async load() {
        const [budgets, projects, plan] = await Promise.all([store.ledger.budgets(), store.ledger.dimensions("project"), plans()]);
        rows = budgets;
        const summaries: BudgetSummary[] = budgets.map((budget) => ({
          id: String(budget.id), label: budget.category ? categoryLabel(m, budget.category) : budget.projectName ?? x.everything,
          period: budget.period, category: budget.category, projectId: budget.projectId === null ? null : String(budget.projectId), projectName: budget.projectName,
          amountCents: budget.amountCents, alertPercent: budget.alertPercent, method: plan.get(budget.id)?.method ?? null, status: plan.get(budget.id)?.status ?? null,
          from: budget.from, to: budget.to, spentCents: budget.status.spentMinor, remainingCents: budget.status.remainingMinor,
          ratio: Number.isFinite(budget.status.ratio) ? budget.status.ratio : null, level: budget.status.level as BudgetSummary["level"],
          missing: Number(budget.missingValuations ?? 0), view: budget.view,
        }));
        return {
          budgets: summaries, currency: cur,
          periods: [{ value: "month", label: x.month }, { value: "year", label: x.year }],
          scopes: [
            { value: "", label: x.everything, group: "total" as const },
            ...categoryChoices(categoryTree, categories).map((c) => ({ value: `c:${c.name}`, label: categoryLabel(m, c.name), depth: c.depth, group: "category" as const })),
            ...projects.map((project) => ({ value: `p:${project.id}`, label: project.name, group: "project" as const })),
          ],
        };
      },
      create: (input) => write(() => {
        const kind = input.scope.slice(0, 1);
        const value = input.scope.slice(2);
        return store.ledger.saveBudget({
          period: input.period as Budget["period"], category: kind === "c" ? value : null, projectId: kind === "p" ? Number(value) : null,
          amountCents: input.amountCents, alertPercent: input.alertPercent, ...(input.method !== "simple" ? { planningMethod: input.method } : {}),
        });
      }),
      update: (id, input) => write(() => {
        const current = rows.find((row) => String(row.id) === id);
        if (!current) throw new LedgerError("invalid_budget", "Unknown budget.");
        return store.ledger.saveBudget({ id: current.id, period: input.period as Budget["period"], category: current.category, projectId: current.projectId, amountCents: input.amountCents, alertPercent: input.alertPercent });
      }),
      remove: (id) => write(() => store.ledger.deleteBudget(Number(id))),
      setView: (id, view) => write(() => store.ledger.setBudgetView(Number(id), view)),
    };
  }, [store, transactions, customCategories, categoryTree, cur, m]); // eslint-disable-line react-hooks/exhaustive-deps

  const slots: BudgetsSlots = {
    billie: ({ heading, placeholder, suggestions, seed, onSeedUsed }) => <PlanWithBillie heading={heading} placeholder={placeholder} suggestions={suggestions} seed={seed} onSeedUsed={onSeedUsed} />,
    plan: (budget) => <BudgetPlanPanel key={budget.id} id={Number(budget.id)} currency={cur} />,
    personalTemplates: ({ draft, creating, use }) => (
      <PersonalBudgetTemplates draft={draft as BudgetDraft} creating={creating} onUse={(next) => use(next as BudgetFormDraft)} />
    ),
    headerExtras: <WebsiteBookEditor page="budgets" />,
    createExtras: (
      <label className="bw-field">
        <span>{x.monthStart}</span>
        <input type="number" min={1} max={28} value={monthStart} onChange={(e) => { setMonthStartError(false); setMonthStart(Number(e.target.value)); }}
          onBlur={() => {
            const day = Math.min(28, Math.max(1, Math.round(Number(monthStart)) || 1));
            const previous = savedMonthStart.current;
            setMonthStart(day);
            if (day === previous) return;
            store.ledger.setMonthStartDay(day).then(() => { savedMonthStart.current = day; return refresh(); })
              .catch(() => { setMonthStart(savedMonthStart.current); setMonthStartError(true); });
          }} />
        {monthStartError && <small role="alert">{m.ledger.errors.unknown}</small>}
        <small>{x.monthStartHelp}</small>
      </label>
    ),
    errorMessage: (error) => error instanceof LedgerError ? m.ledger.errors[error.code] ?? m.ledger.errors.unknown : null,
  };
  return <BudgetsHome backend={backend} slots={slots} draftState={draftState} startCreating={Boolean(suggested)} />;
}
