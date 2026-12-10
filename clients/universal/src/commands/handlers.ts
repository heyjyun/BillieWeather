// Trusted-side handlers: each command runs through the app's existing FinanceStore methods, the
// same ones the pages use. The local SQLite driver has no multi-statement transactions (Tauri's
// SQL plugin pools connections), so bulk changes record the exact previous state first and put it
// back if anything fails: all-or-nothing by compensation. The same record powers Undo.

import type { ActionArguments, ActionHandler, Authorizer, DateRangeValue, EntityProvider, Message, MoneyValue } from "@nlae/core";
import type { Category, MerchantRule, Transaction } from "@billie/shared-types";
import { basisCents, basisCurrency, formatMoney, isCounted, isUncategorized, kindOf, merchantKey, normalizeCategoryName, subtreeMatcher, type CategoryTree } from "@billie/finance-core";
import type { FinanceStore, TransactionFlags } from "../services/store";
import type { Account } from "../services/ledger";
import { readQuickEntry, type QuickItem } from "./quickEntry";
import type { Page } from "../App";
import { categoryEntities } from "./actions";

/** At most this many transactions change in one command; larger changes belong on the pages. */
export const MAX_BULK = 500;

export interface TransactionFilter {
  activity?: "income" | "spending" | "counted";
  accountId?: number;
  currency?: string;
  query?: string;
  category?: string;
  period?: DateRangeValue;
  amount?: MoneyValue;
}

export interface HostDeps {
  store: FinanceStore;
  /** The current data of the database in use. */
  data: () => { transactions: readonly Transaction[]; customCategories: readonly string[]; currency: string | null; categoryTree?: CategoryTree | null; accounts?: readonly Account[] };
  /** The device's local date (YYYY-MM-DD); tests pass a fixed one. */
  today?: () => string;
  refresh: () => Promise<void>;
  /** reportsTab/reportsRequest only apply when page is "reports" (Reports Studio tab and Build-with-AI request). */
  navigate: (page: Page, filter?: TransactionFilter, reportsTab?: string, reportsRequest?: string) => void;
  locale?: () => string;
  setLanguage: (locale: string) => void;
  setTheme: (theme: "light" | "dark" | "system") => void;
  categoryLabel: (name: string) => string;
}

const msg = (code: string, message: string, vars: Record<string, string | number> = {}): Message => ({ code, message, vars });
const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Same rule for previews, totals and changes: description contains the phrase (or same merchant). A
 * category means the category and everything below it (`tree`; without one, only that category).
 */
export function matchTransactions(transactions: readonly Transaction[], filter: TransactionFilter, tree?: CategoryTree | null): Transaction[] {
  const query = filter.query ? fold(filter.query) : "";
  const inCategory = filter.category ? subtreeMatcher(tree, filter.category) : null;
  const queryMerchant = filter.query ? merchantKey(filter.query) : null;
  return transactions.filter((t) => {
    if (query && !fold(t.description).includes(query) && !(queryMerchant && merchantKey(t.description) === queryMerchant)) return false;
    if (inCategory && !inCategory(t.category)) return false;
    if (filter.period?.start && t.bookedOn < filter.period.start) return false;
    if (filter.period?.end && t.bookedOn > filter.period.end) return false;
    if (filter.amount) {
      const size = Math.abs(t.amountCents);
      const target = filter.amount.amountMinor;
      const ok = { eq: size === target, gt: size > target, gte: size >= target, lt: size < target, lte: size <= target }[filter.amount.comparator];
      if (!ok) return false;
    }
    return true;
  });
}

const filterOf = (args: ActionArguments): TransactionFilter => ({
  query: typeof args.query === "string" ? args.query : undefined,
  category: typeof args.category === "string" ? args.category : undefined,
  period: (args.period as DateRangeValue | undefined) ?? undefined,
  amount: (args.amount as MoneyValue | undefined) ?? undefined,
});

/**
 * Which accounts may record an entry, most suitable first — the same purposes as the server
 * (BillieCommand::Execution::EntityResolver::PURPOSES): loans, investment and receivable accounts never pay for a
 * purchase; credit cards and loans never receive income.
 */
export const ENTRY_ACCOUNT_TYPES: Record<"expense" | "income", readonly string[]> = {
  expense: ["credit_card", "checking", "cash", "payment_app", "savings", "other"],
  income: ["checking", "savings", "cash", "payment_app", "investment", "other"],
};

export function entryAccounts(accounts: readonly Account[] | undefined, kind: "expense" | "income" | "any" = "any"): Account[] {
  const open = (accounts ?? []).filter((a) => !a.archived);
  const order = kind === "any" ? [...new Set([...ENTRY_ACCOUNT_TYPES.expense, ...ENTRY_ACCOUNT_TYPES.income])] : ENTRY_ACCOUNT_TYPES[kind];
  return open.filter((a) => order.includes(a.type)).map((a, i) => ({ a, i })).sort((x, y) => order.indexOf(x.a.type) - order.indexOf(y.a.type) || x.i - y.i).map(({ a }) => a);
}

export function createEntities(deps: Pick<HostDeps, "data" | "categoryLabel">): EntityProvider {
  return {
    list(kind) {
      const { customCategories, categoryTree, accounts } = deps.data();
      if (kind === "category") return categoryEntities(customCategories, deps.categoryLabel);
      if (kind === "account") {
        return entryAccounts(accounts).map((a) => ({ id: String(a.id), label: a.name, aliases: [a.institution, a.last4 ? `尾号${a.last4}` : null, a.last4].filter((x): x is string => !!x) }));
      }
      // "Which of your categories?": the ones the person made first, then the defaults.
      const made = (name: string) => (categoryTree?.get(name)?.key ? 1 : 0);
      if (kind === "customCategory") return [...customCategories].sort((a, b) => made(a) - made(b)).map((name) => ({ id: name, label: name }));
      return [];
    },
  };
}

/** Signed in, and the plan was made for the database in use (the tenant includes its id). */
export function createAuthorizer(): Authorizer {
  return {
    authorize({ ctx }) {
      if (!ctx.principal) return { allowed: false, code: "unauthenticated", message: "Sign in first." };
      if (!ctx.tenant.startsWith(`${ctx.principal}#`)) return { allowed: false, code: "forbidden", message: "This database belongs to another account." };
      return { allowed: true };
    },
  };
}

type FlagsPayload = { flags: TransactionFlags[]; written: TransactionFlags[] };

/** Undo of a bulk change: rows the person changed again since keep their newer values, and are counted. */
async function undoFlags(store: FinanceStore, { flags, written }: FlagsPayload) {
  const restored = await store.restoreTransactionFlags(flags, written);
  const kept = flags.length - restored;
  return kept > 0 ? msg("undone_kept", "Undone. {count} transaction(s) changed since then were kept as they are.", { count: kept }) : msg("undone", "Undone.");
}

async function withCompensation<T>(store: FinanceStore, ids: number[], apply: () => Promise<T>): Promise<{ result: T; before: TransactionFlags[] }> {
  const before = await store.transactionFlags(ids);
  try {
    return { result: await apply(), before };
  } catch (error) {
    await store.restoreTransactionFlags(before).catch(() => undefined);
    throw error;
  }
}

export function createHandlers(deps: HostDeps): Record<string, ActionHandler> {
  const currency = () => deps.data().currency ?? "USD";
  const matches = (args: ActionArguments) => matchTransactions(deps.data().transactions, filterOf(args), deps.data().categoryTree);
  const counted = (args: ActionArguments, code: string) =>
    matches(args).filter((row) => isCounted(row) && basisCurrency(row, row.sourceCurrency === undefined ? code : row.sourceCurrency) === code);
  const describe = (t: Transaction) => ({ kind: "transaction", id: String(t.id), label: `${t.bookedOn} · ${t.description}` });

  const readOnly = (op: string, label: string) => ({ operations: [{ op, target: { kind: "view", id: label, label } }] });

  const setExcluded = (excluded: boolean): ActionHandler<number[]> => ({
    async prepare(args) {
      const rows = matches(args).filter((t) => t.excluded !== excluded);
      if (rows.length > MAX_BULK) return { operations: [], summary: msg("too_many", `More than ${MAX_BULK} transactions match. Narrow it down.`, { max: MAX_BULK }) };
      if (!rows.length) return { operations: [], summary: msg("no_match", "No transactions match.") };
      return { operations: rows.map((t) => ({ op: "update", target: describe(t), before: { excluded: t.excluded }, after: { excluded } })), payload: rows.map((t) => t.id) };
    },
    async execute(prepared) {
      const ids = prepared.payload!;
      const { before } = await withCompensation(deps.store, ids, async () => deps.store.record("exclude", async (book) => { for (const id of ids) await book.setExcluded(id, excluded); }));
      await deps.refresh();
      return { summary: msg(excluded ? "excluded" : "included", excluded ? "{count} transaction(s) excluded from totals." : "{count} transaction(s) counted again.", { count: ids.length }), undo: { flags: before, written: await deps.store.transactionFlags(ids) } satisfies FlagsPayload };
    },
    async undo(payload) {
      const result = await undoFlags(deps.store, payload as FlagsPayload);
      await deps.refresh();
      return result;
    },
  });

  const today = () => deps.today?.() ?? new Date().toLocaleDateString("en-CA");
  const accountOf = (id: unknown) => (deps.data().accounts ?? []).find((a) => String(a.id) === String(id) && !a.archived) ?? null;
  type EntryPayload = { inputs: Array<{ kind: "expense" | "income"; amountCents: number; occurredOn: string; accountId: number; description: string }> };
  type EntryUndo = { ids: number[]; snapshot: Array<{ id: number; amountCents: number; description: string; bookedOn: string; category: string }> };
  const money = (cents: number, code: string) => formatMoney(cents, code, deps.locale?.());
  const refuseAccount = (account: Account | null, kind: "expense" | "income", wanted: string | null) => {
    if (!account) return msg("not_found", "That no longer exists. Choose one:");
    if (!ENTRY_ACCOUNT_TYPES[kind].includes(account.type)) return msg("account_incompatible", "That account can't be used for this. Choose another account.");
    if (wanted && account.currency !== wanted) return msg("currency_mismatch", "That account uses {currency}.", { currency: account.currency, wanted });
    return null;
  };
  const created = async (ids: number[]): Promise<EntryUndo> => {
    await deps.refresh();
    const rows = deps.data().transactions.filter((t) => ids.includes(t.id));
    return { ids, snapshot: rows.map((t) => ({ id: t.id, amountCents: t.amountCents, description: t.description, bookedOn: t.bookedOn, category: t.category })) };
  };
  const undoEntries = async (payload: unknown) => {
    const { ids, snapshot } = payload as EntryUndo;
    await deps.refresh(); // compare with what is stored now, not with what the page last loaded
    const now = deps.data().transactions.filter((t) => ids.includes(t.id));
    // Undo never overwrites a later edit: if anything changed since, nothing is removed.
    const changed = snapshot.some((s) => {
      const t = now.find((row) => row.id === s.id);
      return !t || t.amountCents !== s.amountCents || t.description !== s.description || t.bookedOn !== s.bookedOn || t.category !== s.category;
    });
    if (changed) throw new Error("This entry changed since, so it was kept.");
    await deps.store.ledger.deleteEntries(ids);
    await deps.refresh();
    return msg("undone", "Undone.");
  };

  return {
    // Recording entries. Same risk and confirmation as the server registry; saved with the Ledger like the
    // entry form, only on this device (local-first: nothing is sent anywhere by recording).
    "transactions.add": {
      async prepare(args) {
        const amount = args.amount as MoneyValue | undefined;
        const kind: "expense" | "income" = args.kind === "income" ? "income" : "expense";
        const account = accountOf(args.account);
        if (!amount || amount.amountMinor <= 0 || !Number.isSafeInteger(amount.amountMinor)) return { operations: [], summary: msg("invalid_amount", "That amount can't be used.") };
        const refusal = refuseAccount(account, kind, amount.currency);
        if (refusal || !account) return { operations: [], summary: refusal! };
        const description = (typeof args.description === "string" && args.description.trim()) || (kind === "income" ? "Income" : "Expense");
        const occurredOn = typeof args.date === "string" ? args.date : today();
        const input = { kind, amountCents: amount.amountMinor, occurredOn, accountId: account.id, description };
        return {
          operations: [{ op: "create", target: { kind: "transaction", id: "new", label: description }, after: { kind, amount: money(amount.amountMinor, account.currency), account: account.name, date: occurredOn } }],
          payload: { inputs: [input] } satisfies EntryPayload,
        };
      },
      async execute(prepared) {
        const { inputs } = prepared.payload as EntryPayload;
        const ids = await deps.store.ledger.createEntry(inputs[0]);
        return { summary: msg("entry_added", "Saved {count} entr(ies) on this device.", { count: 1 }), undo: await created(ids) };
      },
      undo: undoEntries,
    },
    "transactions.add_many": {
      async prepare(args) {
        const read = readQuickEntry(String(args.entries ?? ""), today());
        if (read.status !== "entries") return { operations: [], summary: msg("entries_not_understood", "Some of these entries could not be read.") };
        const account = accountOf(args.account);
        const wanted = read.items.find((item) => item.currency)?.currency ?? null;
        const refusal = refuseAccount(account, "expense", wanted);
        if (refusal || !account) return { operations: [], summary: refusal! };
        if (read.items.some((item: QuickItem) => item.currency && item.currency !== account.currency)) return { operations: [], summary: msg("currency_mismatch", "That account uses {currency}.", { currency: account.currency, wanted: wanted ?? account.currency }) };
        const date = typeof args.date === "string" ? args.date : null;
        const inputs = read.items.map((item) => ({ kind: "expense" as const, amountCents: item.amountCents, occurredOn: item.date ?? date ?? today(), accountId: account.id, description: item.description || "Expense" }));
        const total = inputs.reduce((sum, i) => sum + i.amountCents, 0);
        return {
          operations: inputs.map((i, n) => ({ op: "create", target: { kind: "transaction", id: `new-${n}`, label: i.description }, after: { amount: money(i.amountCents, account.currency), account: account.name, date: i.occurredOn } })),
          summary: msg("entries_preview", "{count} entries, {total} in total.", { count: inputs.length, total: money(total, account.currency) }),
          payload: { inputs } satisfies EntryPayload,
        };
      },
      async execute(prepared) {
        const { inputs } = prepared.payload as EntryPayload;
        const ids: number[] = [];
        try {
          for (const input of inputs) ids.push(...(await deps.store.ledger.createEntry(input)));
        } catch (error) {
          // All or nothing by compensation: entries saved before the failure are removed again.
          if (ids.length) await deps.store.ledger.deleteEntries(ids).catch(() => undefined);
          throw error;
        }
        return { summary: msg("entry_added", "Saved {count} entr(ies) on this device.", { count: inputs.length }), undo: await created(ids) };
      },
      undo: undoEntries,
    },
    "app.navigate": {
      async prepare(args) { return readOnly("navigate", String(args.page)); },
      async execute(_p, args) {
        deps.navigate(args.page as Page, undefined, args.reportsTab as string | undefined, args.reportsRequest as string | undefined);
        return { summary: msg("navigated", "Opened {page}.", { page: String(args.page) }) };
      },
    },
    "transactions.find": {
      async prepare() { return readOnly("read", "transactions"); },
      async execute(_p, args) {
        const count = matches(args).length;
        deps.navigate("transactions", filterOf(args));
        return { summary: msg("found", "{count} matching transaction(s).", { count }), data: { count } };
      },
    },
    "finance.spending": {
      async prepare() { return readOnly("read", "spending"); },
      async execute(_p, args) {
        const code = currency();
        const rows = counted(args, code).filter((t) => kindOf(t) !== "income");
        const total = rows.reduce((sum, t) => sum - basisCents(t), 0);
        return { summary: msg("spending_total", "Spent {amount} across {count} transaction(s).", { amount: money(total, code), count: rows.length }), data: { totalCents: total, count: rows.length } };
      },
    },
    "finance.income": {
      async prepare() { return readOnly("read", "income"); },
      async execute(_p, args) {
        const code = currency();
        const rows = counted(args, code).filter((t) => kindOf(t) === "income");
        const total = rows.reduce((sum, t) => sum + basisCents(t), 0);
        return { summary: msg("income_total", "Received {amount} across {count} transaction(s).", { amount: money(total, code), count: rows.length }), data: { totalCents: total, count: rows.length } };
      },
    },
    "transactions.categorize": {
      async prepare(args) {
        const category = String(args.category);
        const rows = matches({ ...args, category: undefined as never }).filter((t) => t.category !== category);
        if (rows.length > MAX_BULK) return { operations: [], summary: msg("too_many", `More than ${MAX_BULK} transactions match. Narrow it down.`, { max: MAX_BULK }) };
        if (!rows.length) return { operations: [], summary: msg("no_match", "No transactions match.") };
        return {
          operations: rows.map((t) => ({ op: "update", target: describe(t), before: { category: t.category }, after: { category } })),
          payload: rows.map((t) => t.id),
        };
      },
      async execute(prepared, args) {
        const ids = prepared.payload as number[];
        const category = String(args.category) as Category;
        const { before } = await withCompensation(deps.store, ids, () => deps.store.setCategoryMany(ids, category));
        await deps.refresh();
        return { summary: msg("categorized", "{count} transaction(s) moved to {category}.", { count: ids.length, category: deps.categoryLabel(category) }), undo: { flags: before, written: await deps.store.transactionFlags(ids) } satisfies FlagsPayload };
      },
      async undo(payload) {
        const result = await undoFlags(deps.store, payload as FlagsPayload);
        await deps.refresh();
        return result;
      },
    },
    "transactions.exclude": setExcluded(true) as ActionHandler,
    "transactions.include": setExcluded(false) as ActionHandler,
    "categories.create": {
      async prepare(args) {
        const name = normalizeCategoryName(String(args.name));
        const existing = deps.data().customCategories;
        if (isUncategorized(name) || existing.some((c) => c.toLowerCase() === name.toLowerCase())) return { operations: [], summary: msg("category_exists", "{name} already exists.", { name }) };
        return { operations: [{ op: "create", target: { kind: "category", id: name, label: name } }] };
      },
      async execute(_p, args) {
        const stored = await deps.store.addCategory(String(args.name));
        await deps.refresh();
        return { summary: msg("category_created", "Created category {name}.", { name: stored }), undo: { name: stored } };
      },
      async undo(payload) {
        const { name } = payload as { name: string };
        // Compensation only while nothing uses it; otherwise the person's later work would be lost.
        if (deps.data().transactions.some((t) => t.category === name)) throw new Error("The category is in use now, so it was kept.");
        await deps.store.deleteCategory(name);
        await deps.refresh();
        return msg("undone", "Undone.");
      },
    },
    "categories.rename": {
      async prepare(args) {
        const from = String(args.from);
        const to = normalizeCategoryName(String(args.to));
        if (to === from) return { operations: [], summary: msg("same_name", "That is already its name.") };
        const affected = deps.data().transactions.filter((t) => t.category === from).length;
        return { operations: [{ op: "rename", target: { kind: "category", id: from, label: from }, before: from, after: to }], summary: msg("rename_preview", "{count} transaction(s) use it.", { count: affected }) };
      },
      async execute(_p, args) {
        const stored = await deps.store.renameCategory(String(args.from), String(args.to));
        await deps.refresh();
        return { summary: msg("category_renamed", "Renamed {from} to {to}.", { from: String(args.from), to: stored }), undo: { from: stored, to: String(args.from) } };
      },
      async undo(payload) {
        const { from, to } = payload as { from: string; to: string };
        await deps.store.renameCategory(from, to);
        await deps.refresh();
        return msg("undone", "Undone.");
      },
    },
    "categories.delete": {
      async prepare(args) {
        const name = String(args.target);
        const moved = deps.data().transactions.filter((t) => t.category === name);
        return {
          operations: [
            { op: "delete", target: { kind: "category", id: name, label: name } },
            ...moved.map((t) => ({ op: "update", target: describe(t), before: { category: name }, after: { category: "Uncategorized" } })),
          ],
          payload: moved.map((t) => t.id),
        };
      },
      async execute(prepared, args) {
        const name = String(args.target);
        const ids = prepared.payload as number[];
        const flags = await deps.store.transactionFlags(ids);
        const rules: MerchantRule[] = (await deps.store.rules()).filter((r) => r.category === name);
        await deps.store.deleteCategory(name, "Uncategorized");
        const written = await deps.store.transactionFlags(ids);
        await deps.refresh();
        return { summary: msg("category_deleted", "Deleted {name}; {count} transaction(s) are now Uncategorized.", { name, count: ids.length }), undo: { name, flags, written, rules } };
      },
      async undo(payload) {
        const { name, flags, written, rules } = payload as FlagsPayload & { name: string; rules: MerchantRule[] };
        await deps.store.addCategory(name);
        const result = await undoFlags(deps.store, { flags, written });
        await deps.store.restoreRules(rules);
        await deps.refresh();
        return result;
      },
    },
    "app.language": {
      async prepare(args) { return { operations: [{ op: "set", target: { kind: "preference", id: "language", label: "language" }, after: args.language }] }; },
      async execute(_p, args) {
        deps.setLanguage(String(args.language));
        return { summary: msg("language_set", "Language changed.") };
      },
    },
    "app.theme": {
      async prepare(args) { return { operations: [{ op: "set", target: { kind: "preference", id: "theme", label: "theme" }, after: args.theme }] }; },
      async execute(_p, args) {
        deps.setTheme(args.theme as "light" | "dark" | "system");
        return { summary: msg("theme_set", "Appearance changed.") };
      },
    },
  };
}
