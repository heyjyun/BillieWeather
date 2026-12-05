// The desktop command bar's router (Billie Command, docs/architecture/billie-command.md §Cross-platform). In order:
//   1. this device's command parser (@nlae/core) — answers to open questions too;
//   2. this device's quick-entry reader (quickEntry.ts), the most common command, offline;
//   3. the BillieWeather server's interpretation (System 1 there, then BillieWeather AI), only when signed in and
//      online, and only for interpretation: the plan is mapped onto this device's own actions, resolved against
//      this device's accounts and categories, previewed, confirmed and run by the local trusted executor.
// Whatever the route, data changes go through the same executor: preview → confirmation → idempotency → undo.
// A command the device cannot run is reported, never guessed.

import type { ActionPlan, ArgumentValue, DateRangeValue, DialogueSession, EntityProvider, Message, MoneyValue, ParseContext, PlanArgument } from "@nlae/core";
import type { CommandController } from "@nlae/react";
import type { Account } from "../services/ledger";
import type { Interpretation, ServerPlan, ServerStep } from "../services/commandApi";
import { entryAccounts } from "./handlers";
import { entriesText, readQuickEntry, type QuickItem } from "./quickEntry";
import { reportRequest } from "./reportRequest";

export interface DesktopControllerOptions {
  base: CommandController;
  session: DialogueSession;
  entities: EntityProvider;
  parseContext: () => ParseContext;
  today: () => string;
  accounts: () => readonly Account[];
  /** Server interpretation; resolves to null when it is not available (offline, signed out). */
  remote?: (text: string) => Promise<Interpretation | null>;
}

/** Server pages → this app's pages (pages the app does not have are reported as not available here). */
const PAGES: Record<string, string> = { overview: "dashboard", accounts: "accounts", transactions: "transactions", categories: "categories", import: "import", reports: "reports", settings: "settings", data_management: "data" };
const AI_DOWN = new Set(["ai_not_allowed", "ai_unavailable", "ai_failed", "ai_invalid_result", "rate_limited", "unauthorized", "network", "failed"]);

const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

function isoShift(today: string, days: number): string {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

/** The server's date words are resolved here, from this device's own today. */
export function serverDate(value: unknown, today: string): string | null {
  if (typeof value !== "string") return null;
  const back = { today: 0, yesterday: 1, day_before_yesterday: 2 }[value];
  if (back !== undefined) return isoShift(today, back);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** Period presets (the server's names) as a date range from this device's today. */
export function serverPeriod(value: unknown, today: string): DateRangeValue | null {
  if (typeof value !== "string") return null;
  const custom = value.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/);
  if (custom) return { start: custom[1], end: custom[2] };
  const [y, m, d] = today.split("-").map(Number);
  const iso = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Monday = 0
  const ranges: Record<string, DateRangeValue> = {
    today: { start: today, end: today }, yesterday: { start: isoShift(today, 1), end: isoShift(today, 1) },
    this_week: { start: isoShift(today, weekday), end: today }, last_week: { start: isoShift(today, weekday + 7), end: isoShift(today, weekday + 1) },
    this_month: { start: iso(y, m, 1), end: today }, last_month: { start: iso(y, m - 1, 1), end: iso(y, m, 0) },
    last_3_months: { start: iso(y, m - 2, 1), end: today }, last_6_months: { start: iso(y, m - 5, 1), end: today },
    last_30_days: { start: isoShift(today, 29), end: today }, last_90_days: { start: isoShift(today, 89), end: today },
    this_year: { start: iso(y, 1, 1), end: today }, year_to_date: { start: iso(y, 1, 1), end: today }, last_year: { start: iso(y - 1, 1, 1), end: iso(y - 1, 12, 31) },
    all_time: { start: null, end: today },
  };
  return ranges[value] ?? null;
}

/** "6.50" → 650 without floating point. */
export function decimalCents(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,12}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}

export function createDesktopController(o: DesktopControllerOptions): CommandController & { lastRoute(): string | null } {
  let route: string | null = null;
  const unsupported = (plan: ActionPlan, code: string, message: string, vars?: Record<string, string | number>): ActionPlan =>
    ({ ...plan, status: "unsupported", intent: null, clarification: null, issues: [{ code, message, vars } as Message] });

  const findAccount = (reference: unknown, kind: "expense" | "income" | "any"): string | null => {
    if (typeof reference !== "string" || !reference.trim()) return null;
    const candidates = entryAccounts(o.accounts(), kind);
    const byRef = candidates.find((a) => String(a.id) === reference);
    if (byRef) return String(byRef.id);
    const wanted = fold(reference);
    const hits = candidates.filter((a) => [a.name, a.institution].some((name) => name && (fold(name).includes(wanted) || wanted.includes(fold(name)))));
    return hits.length === 1 ? String(hits[0].id) : null;
  };

  const findCategory = async (name: unknown): Promise<string | null> => {
    if (typeof name !== "string" || !name.trim()) return null;
    const ctx = o.parseContext();
    const list = await o.entities.list("category", { product: ctx.product, tenant: ctx.tenant });
    const wanted = fold(name);
    const hit = list.find((e) => fold(e.id) === wanted || fold(e.label) === wanted || (e.aliases ?? []).some((a) => fold(a) === wanted));
    return hit?.id ?? null;
  };

  const interpretAs = async (text: string, actionId: string, values: Record<string, ArgumentValue | null | undefined>, note?: Message): Promise<ActionPlan> => {
    const answers: Record<string, PlanArgument> = {};
    for (const [name, value] of Object.entries(values)) if (value !== null && value !== undefined && value !== "") answers[name] = { value, source: "input" };
    const plan = await o.session.engine.interpret(text, o.parseContext(), { actionId, answers, intentConfirmed: true });
    const withNote = note ? { ...plan, notes: [...plan.notes, { kind: "assumption" as const, ...note }] } : plan;
    return o.session.adopt(withNote, answers);
  };

  const money = (cents: number, currency: string | null): MoneyValue => ({ amountMinor: cents, currency, comparator: "eq" });

  const entry = (text: string, kind: "expense" | "income", item: QuickItem, accountHint: string | null, note?: Message) =>
    interpretAs(text, "transactions.add", {
      amount: money(item.amountCents, item.currency), kind, description: item.description || null, date: item.date, account: findAccount(accountHint, kind),
    }, note);

  const entries = (text: string, items: QuickItem[], accountHint: string | null, date: string | null, note?: Message) =>
    interpretAs(text, "transactions.add_many", { entries: entriesText(items), account: findAccount(accountHint, "expense"), date }, note);

  const fromServer = async (text: string, local: ActionPlan, plan: ServerPlan, viaAi: boolean): Promise<ActionPlan> => {
    if (plan.kind === "unsupported") {
      const reason = plan.reason === "negated" || plan.reason === "hypothetical" ? plan.reason : "server_unsupported";
      return unsupported(local, reason, "BillieWeather couldn't turn that into a command.");
    }
    if (plan.kind === "clarification" || plan.steps.length === 0) return unsupported(local, "server_unsupported", plan.question ?? "BillieWeather couldn't turn that into a command.");
    if (plan.steps.length > 1) return unsupported(local, "multi_step_not_here", "Commands with several steps work on the BillieWeather website.");
    const step: ServerStep = plan.steps[0];
    const p = step.parameters as Record<string, string>;
    const today = o.today();
    const note = viaAi ? { code: "interpreted_by_ai", message: "Interpreted by BillieWeather AI; please check it." } : undefined;
    switch (step.intent) {
      case "transaction.create": {
        const cents = decimalCents(p.amount);
        if (cents === null) return unsupported(local, "invalid_amount", "That amount can't be used.");
        const kind = p.transaction_type === "income" ? "income" : "expense";
        return entry(text, kind, { amountCents: cents, currency: p.currency ?? null, description: p.merchant || p.description || p.category_hint || "", date: serverDate(p.date, today) }, p.account ?? null, note);
      }
      case "transaction.batch_create": {
        const rows = Array.isArray(step.parameters.items) ? (step.parameters.items as Array<Record<string, string>>) : [];
        const items: QuickItem[] = [];
        for (const row of rows) {
          const cents = decimalCents(row.amount);
          if (cents === null || (row.transaction_type ?? "expense") !== "expense") return unsupported(local, "server_unsupported", "BillieWeather couldn't turn that into a command.");
          items.push({ amountCents: cents, currency: row.currency ?? null, description: row.merchant || row.description || row.category_hint || "", date: serverDate(row.date, today) });
        }
        if (items.length < 2) return unsupported(local, "server_unsupported", "BillieWeather couldn't turn that into a command.");
        return entries(text, items, p.account ?? null, serverDate(p.date, today), note);
      }
      case "spending.query":
      case "income.query":
        return interpretAs(text, step.intent === "spending.query" ? "finance.spending" : "finance.income",
          { period: serverPeriod(p.period, today), category: await findCategory(p.category), query: p.query }, note);
      case "transaction.query":
        return interpretAs(text, "transactions.find", {
          query: p.query, category: await findCategory(p.category), period: serverPeriod(p.period, today),
          amount: decimalCents(p.min_amount) !== null ? { amountMinor: decimalCents(p.min_amount)!, currency: null, comparator: "gte" } : null,
        }, note);
      case "transaction.recategorize":
        return interpretAs(text, "transactions.categorize", { query: p.query, category: await findCategory(p.category), period: serverPeriod(p.period, today) }, note);
      case "transaction.exclude":
      case "transaction.include":
        return interpretAs(text, step.intent === "transaction.exclude" ? "transactions.exclude" : "transactions.include", { query: p.query, period: serverPeriod(p.period, today) }, note);
      case "category.create":
        return interpretAs(text, "categories.create", { name: p.name }, note);
      case "category.rename":
        return interpretAs(text, "categories.rename", { from: await findCategory(p.from), to: p.to }, note);
      case "navigation.open":
        if (PAGES[p.page]) return interpretAs(text, "app.navigate", { page: PAGES[p.page], reportsTab: p.tab, reportsRequest: p.request }, note);
        return unsupported(local, "not_on_this_device", "That command works on the BillieWeather website, not on this device yet.");
      default:
        return unsupported(local, "not_on_this_device", "That command works on the BillieWeather website, not on this device yet.");
    }
  };

  return {
    ...o.base,
    lastRoute: () => route,
    async submit(text) {
      // Explicit "make a … report" requests open the Report Builder with the text as its Build-with-AI
      // request, before the local rules can read them as a spending query or a transaction search.
      const report = reportRequest(text);
      if (report) {
        route = "local";
        return interpretAs(text, "app.navigate", { page: PAGES.reports, reportsTab: "builder", reportsRequest: report });
      }
      const local = await o.base.submit(text);
      route = "local";
      if (local.status !== "unsupported" && local.status !== "invalid") return local;
      const quick = readQuickEntry(text, o.today());
      if (quick.status === "no_action") return unsupported(local, quick.reason, quick.reason === "negated" ? "That sounds like something not to do, so nothing was planned." : "That sounds hypothetical, so nothing was planned.");
      route = "quick_entry";
      if (quick.status === "entry") return entry(text, quick.kind, quick.item, quick.accountHint);
      if (quick.status === "entries") return entries(text, quick.items, quick.accountHint, quick.date);
      route = "server";
      let answer: Interpretation | null = null;
      try {
        answer = o.remote ? await o.remote(text) : null;
      } catch (error) {
        const code = error instanceof Error ? error.message : "network";
        route = null;
        return unsupported(local, AI_DOWN.has(code) ? "ai_fallback_unavailable" : "server_unsupported", "BillieWeather AI isn't available right now.");
      }
      if (!answer) {
        route = null;
        return unsupported(local, "ai_fallback_unavailable", "BillieWeather AI isn't available right now.");
      }
      if (!answer.plan) {
        route = null;
        return unsupported(local, AI_DOWN.has(answer.code ?? "") ? "ai_fallback_unavailable" : "server_unsupported", "BillieWeather couldn't turn that into a command.");
      }
      route = answer.route;
      return fromServer(text, local, answer.plan, answer.route === "system2");
    },
  };
}
