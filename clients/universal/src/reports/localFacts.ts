// Reports 2.0 — the desktop fact provider (docs/architecture/reports-2.md §Calculation).
//
// Builds the shared Facts document (`billie-report-facts/1`) from the device's local SQLite ledger, using
// the SAME services every other desktop screen uses, so a report never disagrees with them:
// - entries: LedgerStore.ledgerEntries() (live rows; the spending basis COALESCE(settled_amount, amount),
//   cancelled rows marked excluded; multi-currency-ledger.md §4);
// - classification: finance-core countsAs(kind) — income/refund/expense as the ledger domain says; transfers
//   and card payments are "transfer"; opening balances, adjustments, ignored and excluded rows are "excluded";
// - valuation: fxLedger.valueEntries() (the store's report path: conversion at the entry's own date with the
//   7-day stale-sheet rule and transaction FX evidence); an entry without a usable rate gets `amount: null`;
// - balances: fxLedger.valueLocalPosition() per month end (as LedgerStore.netWorthHistory) and at the window
//   end for the per-account list (fixed assets and crypto included exactly as Net Worth includes them).
//   Liabilities are the positive amount owed; a credit LIMIT is never read. An account whose balance is
//   unknown (unknown opening balance, unassigned, unconvertible) is `balance: null` and counted as missing;
// - budgets: LedgerStore.budgets(on) per budget period in the window (read-only; Budget files are not touched);
// - recurring: LedgerStore.recurringRules(), monthly equivalent of each active income/expense rule.
//
// Fact amount signs: income > 0; expense > 0 and refund < 0 (= −account-signed amount, so refunds net);
// transfer = |amount| (magnitude only); excluded = the account-signed amount, informational.
import { centsToDecimalString, convertFx, countsAs, currencyExponent, decimalToMinor, isLiability, localToday, type TransactionKind } from "@billie/finance-core";
import type { studio } from "@billie/reporting";
import { valueEntries, valueLocalPosition, type DenominatedEntry } from "../services/fxLedger";
import { FxCache } from "../services/fxCache";
import type { FinanceStore } from "../services/store";
import type { Account } from "../services/ledger";

type ReportFacts = studio.ReportFacts;
type FactTransaction = studio.FactTransaction;
type FactBalancePoint = studio.FactBalancePoint;
type FactAccountBalance = studio.FactAccountBalance;
type FactBudgetLine = studio.FactBudgetLine;
type FactRecurringItem = studio.FactRecurringItem;
type FactExchangeRate = studio.FactExchangeRate;

/** Bump when a classification or valuation rule here changes. */
export const LOCAL_FACTS_POLICY = "local-facts/1";
export const DEFAULT_ROW_LIMIT = 50_000;
/** Month-end balance points / budget periods computed at most (the most recent ones are kept). */
export const MAX_MONTHS = 120;

export interface LocalFactsOptions {
  /** The workspace's local day (no clock reads inside). */
  today?: string;
  generatedAt: string;
  /** Reporting currency; defaults to the book currency. */
  currency?: string;
  rowLimit?: number;
  /** Features to report; derived from the data when omitted. */
  features?: string[];
}

type Window = { start: string | null; end: string };

export function flowOf(entry: Pick<DenominatedEntry, "kind" | "excluded">): FactTransaction["flow"] {
  if (entry.excluded) return "excluded";
  const counts = countsAs(entry.kind as TransactionKind);
  if (counts) return counts;
  return entry.kind === "transfer" || entry.kind === "card_payment" ? "transfer" : "excluded";
}

const inWindow = (day: string, window: Window) => (window.start === null || day >= window.start) && day <= window.end;

function storageToMinor(cents: number, currency: string | null): number {
  const parsed = decimalToMinor(centsToDecimalString(cents), currencyExponent(currency ?? "USD"));
  return parsed.ok ? parsed.minor : cents;
}
function decimalMinor(text: string | null | undefined, exponent: number): number | null {
  if (text === null || text === undefined) return null;
  const parsed = decimalToMinor(text, exponent);
  return parsed.ok ? parsed.minor : null;
}
function monthEnds(start: string, end: string): string[] {
  const out: string[] = [];
  let [y, m] = start.split("-").map(Number);
  for (;;) {
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    out.push(last < end ? last : end);
    if (last >= end) break;
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out.slice(-MAX_MONTHS);
}

export async function buildLocalFacts(store: FinanceStore, window: Window, options: LocalFactsOptions): Promise<ReportFacts> {
  const ledger = store.ledger;
  const db = store.sql;
  const today = options.today ?? localToday();
  const currency = options.currency ?? (await ledger.bookCurrency()) ?? "USD";
  const exponent = currencyExponent(currency);
  const limit = options.rowLimit ?? DEFAULT_ROW_LIMIT;
  const notes: string[] = [];

  const [all, accounts, tree, projects, tags] = await Promise.all([
    ledger.ledgerEntries(), ledger.accounts({ includeArchived: true }), ledger.categoryIndex(),
    ledger.dimensions("project", { includeArchived: true }), ledger.dimensions("tag", { includeArchived: true }),
  ]);
  const live = all.filter((entry) => !entry.deleted);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const projectId = new Map(projects.map((p) => [p.name, String(p.id)]));
  const tagId = new Map(tags.map((t) => [t.name, String(t.id)]));
  let earliest: string | null = null;
  for (const entry of live) if (!earliest || entry.occurredOn < earliest) earliest = entry.occurredOn;

  // Entries in the window, newest kept when over the row limit.
  let scoped = live.filter((entry) => inWindow(entry.occurredOn, window));
  const truncated = scoped.length > limit;
  if (truncated) scoped = [...scoped].sort((a, b) => (a.occurredOn < b.occurredOn ? 1 : a.occurredOn > b.occurredOn ? -1 : 0)).slice(0, limit);

  // Valuation through the store's own report path. valueEntries values counted entries only, so transfer and
  // excluded rows are passed as counted copies purely to obtain their converted amount (same rate rules).
  const flows = new Map(scoped.map((entry) => [entry.id, flowOf(entry)]));
  const asCounted = scoped.map((entry) => (flows.get(entry.id) === "income" || flows.get(entry.id) === "expense" ? entry : { ...entry, kind: "expense" as TransactionKind, excluded: false }));
  const { valued } = await valueEntries(db, asCounted, currency);
  const converted = new Map(valued.map((entry) => [entry.id, entry.amountMinor]));

  const categoryPath = (name: string): string[] => {
    if (!name || name.toLowerCase() === "uncategorized") return [];
    const node = tree.get(name);
    return node ? [...tree.ancestors(node.name), node.name] : [name];
  };
  const transactions: FactTransaction[] = scoped.map((entry) => {
    const flow = flows.get(entry.id)!;
    const value = converted.get(entry.id);
    const amount = value === undefined ? null : flow === "income" ? value : flow === "expense" ? -value : flow === "transfer" ? Math.abs(value) : value;
    const account = entry.accountId === null ? undefined : accountById.get(Number(entry.accountId));
    return {
      id: String(entry.id), date: entry.occurredOn, flow, amount: amount === 0 ? 0 : amount,
      originalAmount: storageToMinor(entry.amountMinor, entry.currency), originalCurrency: entry.currency ?? account?.currency ?? currency,
      category: categoryPath(entry.category),
      account: account ? { id: String(account.id), name: account.name, institution: account.institution } : null,
      merchant: entry.merchant ?? null,
      project: entry.project ? { id: projectId.get(entry.project) ?? entry.project, name: entry.project } : null,
      tags: (entry.tags ?? []).map((name) => ({ id: tagId.get(name) ?? name, name })),
      recurring: entry.recurringRuleId != null,
      description: entry.description ?? "",
      workspace: null,
    };
  }).sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.id.localeCompare(b.id)));
  const missingRates = transactions.filter((t) => t.amount === null).length;
  if (truncated) notes.push("facts_truncated");

  const balances = await balancePoints(store, accounts, all, currency, exponent, window, earliest, today);
  const accountBalances = await accountList(store, accounts, all, currency, exponent, window.end <= today ? window.end : today);
  const budgets = await budgetLines(store, window, today, currency, notes);
  const recurring = await recurringItems(store, accounts, currency, exponent, today, notes, categoryPath);
  const exchangeRates = await rates(store, transactions, currency, window.end <= today ? window.end : today);

  const features = options.features ?? [
    ...(budgets ? ["budgets"] : []), ...(recurring ? ["recurring"] : []), ...(projects.length ? ["projects"] : []),
    ...(accounts.some((a) => a.type === "investment") ? ["investments"] : []),
  ];
  return {
    schema: "billie-report-facts/1", provider: "local", policyVersion: LOCAL_FACTS_POLICY, currency, exponent,
    generatedAt: options.generatedAt, coverage: { start: window.start, end: window.end },
    transactions, balances, accounts: accountBalances, budgets, recurring, exchangeRates,
    quality: {
      missingRates, uncategorized: transactions.filter((t) => (t.flow === "income" || t.flow === "expense") && t.category.length === 0).length,
      truncated, earliestData: earliest, notes,
    },
    features,
  };
}

async function balancePoints(store: FinanceStore, accounts: Account[], entries: DenominatedEntry[], currency: string, exponent: number, window: Window, earliest: string | null, today: string): Promise<FactBalancePoint[] | null> {
  if (!accounts.length) return null;
  const first = window.start ?? earliest;
  if (!first) return [];
  const end = window.end < today ? window.end : today;
  if (first > end) return [];
  const points: FactBalancePoint[] = [];
  for (const day of monthEnds(first, end)) {
    const position = await valueLocalPosition(store.sql, accounts, entries, currency, day);
    const anyKnown = position.rows.some((row) => row.converted_amount !== null);
    const pick = (text: string) => (anyKnown ? decimalMinor(text, exponent) : null);
    points.push({ on: day, assets: pick(position.known_totals.assets), liabilities: pick(position.known_totals.liabilities), netWorth: pick(position.known_totals.net_worth), missing: position.missing });
  }
  return points;
}

async function accountList(store: FinanceStore, accounts: Account[], entries: DenominatedEntry[], currency: string, exponent: number, day: string): Promise<FactAccountBalance[] | null> {
  if (!accounts.length) return null;
  const position = await valueLocalPosition(store.sql, accounts, entries, currency, day);
  const byUuid = new Map(accounts.map((a) => [a.uuid, a]));
  // One account can have several holdings (foreign-currency pockets): known only when every component is.
  const merged = new Map<string, FactAccountBalance & { unknown: boolean }>();
  for (const row of position.rows) {
    const account = byUuid.get(row.account);
    const liability = account ? isLiability(account.type) : false;
    const id = account ? String(account.id) : row.account;
    const current = merged.get(id) ?? {
      id, name: account?.name ?? row.account.replace(/^fixed:/, ""), institution: account?.institution ?? null,
      side: liability ? "liability" as const : "asset" as const, type: account?.type ?? (row.account.startsWith("fixed:") ? "fixed_asset" : "crypto"),
      balance: 0, originalCurrency: account?.currency ?? row.original_currency ?? currency, unknown: false,
    };
    const minor = decimalMinor(row.converted_amount, exponent);
    if (minor === null) current.unknown = true;
    else current.balance = (current.balance ?? 0) + (liability ? -minor : minor);
    merged.set(id, current);
  }
  return [...merged.values()].map(({ unknown, ...rest }) => ({ ...rest, balance: unknown ? null : rest.balance === 0 ? 0 : rest.balance }));
}

async function budgetLines(store: FinanceStore, window: Window, today: string, currency: string, notes: string[]): Promise<FactBudgetLine[] | null> {
  const book = (await store.ledger.bookCurrency()) ?? "USD";
  const current = await store.ledger.budgets(today);
  if (!current.length) return null;
  if (book !== currency) { notes.push("budget_currency_differs"); return null; }
  const tree = await store.ledger.categoryIndex();
  const path = (name: string | null) => {
    if (!name) return [];
    const node = tree.get(name);
    return node ? [...tree.ancestors(node.name), node.name] : [name];
  };
  const end = window.end < today ? window.end : today;
  const start = window.start ?? current.reduce((min, b) => (b.from < min ? b.from : min), end);
  const lines = new Map<string, FactBudgetLine>();
  let projectBudgets = 0;
  for (const day of monthEnds(start, end)) {
    for (const budget of await store.ledger.budgets(day)) {
      if (budget.projectId !== null) { projectBudgets += 1; continue; }
      const key = `${budget.id}:${budget.from}`;
      if (lines.has(key) || budget.to < (window.start ?? "") || budget.from > window.end) continue;
      const unknown = (budget.missingValuations ?? 0) > 0;
      lines.set(key, { periodStart: budget.from, periodEnd: budget.to, category: path(budget.category), budgeted: storageToMinor(budget.amountCents, currency), actual: unknown ? null : storageToMinor(budget.status.spentMinor, currency) });
    }
  }
  if (projectBudgets) notes.push("project_budgets_not_reported");
  return [...lines.values()].sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.category.join("/").localeCompare(b.category.join("/")));
}

const PER_MONTH: Record<string, number> = { daily: 365 / 12, weekly: 52 / 12, monthly: 1, yearly: 1 / 12 };

async function recurringItems(store: FinanceStore, accounts: Account[], currency: string, exponent: number, today: string, notes: string[], categoryPath: (name: string) => string[]): Promise<FactRecurringItem[] | null> {
  const rules = (await store.ledger.recurringRules()).filter((rule) => !rule.paused && (rule.template.kind === "income" || rule.template.kind === "expense"));
  if (!rules.length) return null;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const sheet = await new FxCache(store.sql).asOf(today);
  return rules.map((rule): FactRecurringItem => {
    const t = rule.template;
    const kindOfAmount = t.amountKind ?? "fixed";
    const cents = kindOfAmount === "unknown" ? null
      : kindOfAmount === "estimated" && t.estimatedMinCents != null && t.estimatedMaxCents != null ? Math.round((t.estimatedMinCents + t.estimatedMaxCents) / 2)
      : t.amountCents ?? null;
    const account = byId.get(t.accountId);
    let monthly: number | null = null;
    if (cents !== null && account && PER_MONTH[rule.frequency]) {
      const result = convertFx(centsToDecimalString(Math.abs(cents)), account.currency, currency, today, sheet);
      const minor = decimalMinor(result.converted_amount, exponent);
      monthly = minor === null ? null : Math.round(minor * PER_MONTH[rule.frequency] / Math.max(1, rule.interval));
    }
    if (monthly === null && !notes.includes("recurring_unknown_amounts")) notes.push("recurring_unknown_amounts");
    return { name: rule.name, category: categoryPath(t.category ?? ""), cadence: rule.interval > 1 ? `${rule.frequency}/${rule.interval}` : rule.frequency, monthlyAmount: monthly, nextDue: rule.nextOn, kind: t.kind as "income" | "expense" };
  });
}

async function rates(store: FinanceStore, transactions: FactTransaction[], currency: string, day: string): Promise<FactExchangeRate[]> {
  const foreign = [...new Set(transactions.map((t) => t.originalCurrency).filter((code) => code !== currency))].sort();
  if (!foreign.length) return [];
  const sheet = await new FxCache(store.sql).asOf(day);
  if (!sheet) return [];
  return foreign.flatMap((from) => {
    const result = convertFx("1", from, currency, day, sheet);
    return result.converted_amount === null ? [] : [{ from, to: currency, rate: String(result.rate ?? result.converted_amount), on: sheet.effective_on, source: sheet.provider }];
  });
}
