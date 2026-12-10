// The local client's AccountBackend (macOS / Windows / mobile): the same plans the website's trusted
// executor runs, applied to the device's SQLite ledger. Reads use the page's own rows, so they always
// agree with the table. There is no server here and no AI: Billie AI is a website feature, and the
// assistant says so instead of pretending.
import type { ActionPlan } from "@nlae/core";
import { currencyExponent, decimalToMinor, isLiability, toStorageCents } from "@billie/finance-core";
import { BackendError, type AccountBackend, type ClassificationCategory, type ClassificationTag, type ExecResult, type Msg, type NewAccount, type Operation, type PreviewResult } from "./backend";
import { groupOf, shown, statusOf, daysBetween, type AccountRow } from "./model";
import { INSTITUTIONS, institutionDisplayName } from "../../../../packages/finance-core/src/institutions";
import type { Account, AccountInput, UserInstitutionRow } from "../services/ledger";
import type { CreditFacilityStore } from "../services/creditFacilities";
import { accountScreenshotOcr } from "./screenshotOcr";

type Ledger = {
  createAccounts(inputs: AccountInput[], actor?: string, batch?: { key: string; source: "text" | "screenshot"; origins?: Record<string, string>[] }): Promise<Account[]>;
  updateAccount(id: number, patch: Partial<AccountInput>, actor?: string): Promise<Account>;
  setAccountArchived(id: number, archived: boolean, actor?: string): Promise<void>;
  adjustBalance(accountId: number, targetCents: number, occurredOn: string, note?: string | null, actor?: string): Promise<number | null>;
  userInstitutions(): Promise<UserInstitutionRow[]>;
  accountCategories(): Promise<ClassificationCategory[]>;
  restoreAccountCategoryDefaults(): Promise<void>;
  dimensions(kind: "tag"): Promise<ClassificationTag[]>;
};

const msg = (code: string, message: string, vars: Record<string, string | number> = {}): Msg => ({ code, message, vars });
const arg = (plan: ActionPlan, name: string) => plan.arguments[name]?.value;
const base = (type: string) => ({ term_deposit: "savings", retirement: "investment", mortgage: "loan", auto_loan: "loan", personal_loan: "loan", custom: "other" } as Record<string, string>)[type] ?? type;
const dec = (minor: number | null) => (minor === null ? null : (minor / 100).toFixed(2));

/**
 * An amount as reviewed ("1234.5", "-12", "１２３") → the ledger's storage cents for `currency`, exactly:
 * the decimal is parsed as a string at the currency's ISO 4217 exponent (JPY/KRW 0, USD 2, BHD/KWD 3;
 * finance-core currencies.json), never through a float, then moved to the ledger's fixed scale of 2
 * (¥1000 is stored as 100000). A value with more decimals than the currency has ("1.5" JPY, "1.234" USD)
 * or that the scale of 2 cannot hold exactly ("1.234" BHD) is refused, never rounded. Empty → null.
 */
export function exactStorageCents(value: string | undefined | null, currency: string): number | null {
  // Spaces and thousands separators only ("1,234,567.50", "1 234"); a decimal comma ("4,20") is not guessed: it is refused.
  const text = (value ?? "").normalize("NFKC").replace(/[\s\u00a0\u202f]/g, "").replace(/[,'](?=\d{3}(?!\d))/g, "");
  if (!text) return null;
  const exponent = currencyExponent(currency);
  const amount = decimalToMinor(text, exponent);
  if (!amount.ok) throw new BackendError("invalid");
  const cents = toStorageCents(amount.minor, exponent);
  if (cents === null) throw new BackendError("invalid");
  return cents;
}

/**
 * Reviewed field provenance for the ledger's batch record, only when some row carries it. The review states
 * "text" for a value read from the source; for any other source (a screenshot) that is the source itself,
 * which is the only value the ledger accepts besides suggested / edited / unknown.
 */
export function batchOrigins(rows: NewAccount[], source: "text" | "screenshot"): { origins?: Record<string, string>[] } {
  if (!rows.some((row) => row.origins)) return {};
  return { origins: rows.map((row) => Object.fromEntries(Object.entries(row.origins ?? {}).map(([field, origin]) => [field, origin === "text" ? source : origin]))) };
}

/** Read commands over the page's rows: the same data shapes as Finance::SmartCommand::AccountHandlers. */
export function readAccounts(actionId: string, args: Record<string, unknown>, rows: AccountRow[], today: string, primary: string): { summary: Msg; data: unknown } {
  const active = rows.filter((r) => !r.archived && !r.readonly);
  const describe = (r: AccountRow) => ({ id: r.id, name: r.name, institution: r.institution, last4: r.last4, type: r.type, liability: r.liability, currency: r.currency, balance: dec(shown(r)), archived: r.archived });
  // Ledger-signed by default, so a mixed list nets what is owed against what is held (PWA-026); `owed` totals the
  // amount owed, for a list of liabilities only. Mirrors AccountHandlers#totals.
  const totals = (list: AccountRow[], owed = false) => {
    const by = new Map<string, AccountRow[]>();
    for (const r of list) by.set(r.currency, [...(by.get(r.currency) ?? []), r]);
    return [...by.entries()].sort(([a], [b]) => (a === primary ? -1 : b === primary ? 1 : a.localeCompare(b))).map(([currency, group]) => {
      const known = group.map((r) => (owed ? shown(r) : r.balance)).filter((v): v is number => v !== null);
      return { currency, amount: known.length ? dec(known.reduce((a, b) => a + b, 0)) : null, unknown: group.length - known.length, count: group.length };
    });
  };
  const ofType = (r: AccountRow, type: unknown) => !type || r.type === type || base(r.type) === type;
  switch (actionId) {
    case "accounts.find": {
      const list = active.filter((r) => (!args.currency || r.currency === args.currency) && ofType(r, args.type) && (!args.group || groupOf(r) === args.group));
      return { summary: list.length ? msg("accounts_found", "{count} account(s).", { count: list.length }) : msg("accounts_none", "No accounts match."), data: { kind: "accounts", accounts: list.slice(0, 50).map(describe), totals: totals(list) } };
    }
    case "accounts.liabilities": {
      const list = active.filter((r) => r.liability && ofType(r, args.type));
      const sums = totals(list, true);
      return { summary: list.length ? msg("liabilities_total", "You owe {amounts} across {count} account(s).", { count: list.length, amounts: sums.map((t) => `${t.currency} ${t.amount ?? "—"}`).join(" + ") }) : msg("liabilities_none", "No liability accounts."),
        data: { kind: "accounts", accounts: list.map(describe), totals: sums, liabilities: true } };
    }
    case "accounts.stale": {
      const list = active.flatMap((r) => {
        const status = statusOf(r, today);
        const reason = status === "unknown" ? "unknown" : status === "undated" ? "undated" : status === "stale" ? "stale" : null;
        return reason ? [{ id: r.id, name: r.name, institution: r.institution, last4: r.last4, type: r.type, currency: r.currency, confirmedOn: r.confirmedOn, reason, days: r.confirmedOn ? daysBetween(r.confirmedOn, today) : null }] : [];
      });
      return { summary: list.length ? msg("stale_found", "{count} account(s) need an update.", { count: list.length }) : msg("stale_none", "Every account was updated recently."), data: { kind: "stale", accounts: list } };
    }
    case "accounts.duplicates": {
      const norm = (s: string | null) => (s ?? "").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
      const groups: Array<{ reason: string; ids: string[] }> = [];
      const by = (key: (r: AccountRow) => string | null, reason: string) => {
        const map = new Map<string, AccountRow[]>();
        for (const r of active) { const k = key(r); if (k) map.set(k, [...(map.get(k) ?? []), r]); }
        for (const list of map.values()) if (list.length > 1) groups.push({ reason, ids: list.map((r) => r.id) });
      };
      by((r) => norm(r.name), "same_name");
      by((r) => (r.institution && r.last4 ? `${norm(r.institution)}|${r.last4}|${base(r.type)}` : null), "same_number");
      const seen = new Set<string>();
      const unique = groups.filter((g) => { const k = [...g.ids].sort().join(","); if (seen.has(k)) return false; seen.add(k); return true; });
      const byId = new Map(active.map((r) => [r.id, r]));
      return { summary: unique.length ? msg("duplicates_found", "{count} possible duplicate group(s).", { count: unique.length }) : msg("duplicates_none", "No duplicate accounts found."),
        data: { kind: "duplicates", groups: unique.map((g) => ({ reason: g.reason, accounts: g.ids.map((id) => describe(byId.get(id)!)) })) } };
    }
    default: return { summary: msg("unknown_action", "That action is not available."), data: null };
  }
}

/** A credit card account described with credit-line facts (the Accounts assistant's account.create_batch rows). */
const isCreditLine = (r: NewAccount) => r.type === "credit_card" && Boolean(r.availableCredit || r.sharedCredit || r.installments || r.cards?.length);

export function localBackend(options: { ledger: Ledger; rows: () => AccountRow[]; today: () => string; primary: () => string; refresh: () => Promise<void>; credit?: Pick<CreditFacilityStore, "save"> }): AccountBackend {
  // Only this book backend can issue its approval handle. Keeping a weak reference
  // preserves a retry result while the reviewed plan is open, including concurrent retries.
  const previews = new WeakMap<ActionPlan, { fingerprint: string; expires: number; result?: Promise<ExecResult> }>();
  const stale = (): ExecResult => ({ status: "rejected", code: "stale_preview", summary: msg("stale_preview", "Review the change again.") });
  const find = (id: unknown) => options.rows().find((r) => r.id === String(id) && !r.readonly);
  function prepare(plan: ActionPlan): { operations: Operation[]; problem?: Msg } {
    const id = plan.intent?.actionId ?? "";
    if (["accounts.find", "accounts.liabilities", "accounts.stale", "accounts.duplicates", "finance.balance"].includes(id)) return { operations: [{ op: "read", target: { kind: "view", id, label: id } }] };
    const row = find(arg(plan, "account"));
    if (!row) return { operations: [], problem: msg("invalid_arguments", "account does not exist") };
    const target = { kind: "account", id: row.id, label: row.name };
    switch (id) {
      case "accounts.update_balance": {
        const money = arg(plan, "balance") as { amountMinor: number; currency: string | null } | undefined;
        if (!money || !Number.isSafeInteger(money.amountMinor)) return { operations: [], problem: msg("invalid_arguments", "balance must be an amount") };
        if (row.archived) return { operations: [], problem: msg("account_archived", "{name} is archived.", { name: row.name }) };
        if (money.currency && money.currency !== row.currency) return { operations: [], problem: msg("currency_mismatch", "{name} is kept in {currency}.", { name: row.name, currency: row.currency }) };
        if (shown(row) === money.amountMinor) return { operations: [], problem: msg("no_effect", "Nothing would change.") };
        return { operations: [{ op: "update", target, before: { balance: dec(shown(row)), currency: row.currency }, after: { balance: dec(money.amountMinor), currency: row.currency, date: (arg(plan, "date") as string) || options.today() } }] };
      }
      case "accounts.rename": {
        const name = String(arg(plan, "name") ?? "").trim();
        if (name === row.name) return { operations: [], problem: msg("same_name", "That is already its name.") };
        if (options.rows().some((r) => r.id !== row.id && !r.archived && r.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return { operations: [], problem: msg("account_exists", "{name} already exists.", { name }) };
        return { operations: [{ op: "update", target, before: { name: row.name }, after: { name } }] };
      }
      case "accounts.set_type": {
        const type = String(arg(plan, "type"));
        if (type === row.type) return { operations: [], problem: msg("same_type", "It already has that type.") };
        if (isLiability(base(type) as never) !== row.liability) return { operations: [], problem: msg("type_class_change", "Asset and liability types can't be swapped here.") };
        return { operations: [{ op: "update", target, before: { type: row.type }, after: { type } }] };
      }
      case "accounts.archive":
        if (row.archived) return { operations: [], problem: msg("already_archived", "{name} is already archived.", { name: row.name }) };
        return { operations: [{ op: "update", target, before: { archived: false }, after: { archived: true } }] };
      default: return { operations: [], problem: msg("unknown_action", "That action is not available.") };
    }
  }
  async function applyChange(plan: ActionPlan, operations: Operation[]): Promise<ExecResult> {
    const id = plan.intent?.actionId;
    const row = find(arg(plan, "account"))!;
    const accountId = Number(row.id);
    try {
      if (id === "accounts.update_balance") {
        const money = arg(plan, "balance") as { amountMinor: number };
        await options.ledger.adjustBalance(accountId, row.liability ? -money.amountMinor : money.amountMinor, (arg(plan, "date") as string) || options.today());
        return { status: "succeeded", summary: msg("balance_updated", "{name}: balance updated.", { name: row.name }), operations, undo: null };
      }
      if (id === "accounts.rename") { const name = String(arg(plan, "name")).trim(); await options.ledger.updateAccount(accountId, { name }); return { status: "succeeded", summary: msg("account_renamed", "Renamed to {name}.", { name }), operations, undo: null }; }
      if (id === "accounts.set_type") { await options.ledger.updateAccount(accountId, { type: String(arg(plan, "type")) as never }); return { status: "succeeded", summary: msg("account_type_changed", "{name} is now {type}.", { name: row.name, type: String(arg(plan, "type")) }), operations, undo: null }; }
      if (id === "accounts.archive") { await options.ledger.setAccountArchived(accountId, true); return { status: "succeeded", summary: msg("account_archived_done", "{name} was archived.", { name: row.name }), operations, undo: null }; }
    } catch {
      return { status: "failed", code: "handler_error", summary: msg("handler_error", "The action could not be completed.") };
    }
    return { status: "rejected", code: "unknown_action", summary: msg("unknown_action", "That action is not available.") };
  }
  return {
    async preview(plan) {
      const { operations, problem } = prepare(plan);
      if (problem) return { ok: false, plan, rejection: { code: problem.code, summary: problem } } as PreviewResult;
      const fingerprint = JSON.stringify(operations);
      const reviewed = { ...plan, operations, fingerprint };
      previews.set(reviewed, { fingerprint, expires: Date.now() + 10 * 60_000 });
      return { ok: true, plan: reviewed };
    },
    async execute(plan): Promise<ExecResult> {
      const id = plan.intent?.actionId ?? "";
      if (id === "finance.balance" || id.startsWith("accounts.") && ["find", "liabilities", "stale", "duplicates"].includes(id.split(".")[1])) {
        const args = Object.fromEntries(Object.entries(plan.arguments).map(([k, v]) => [k, v.value]));
        if (id === "finance.balance") return { status: "rejected", code: "unknown_action", summary: msg("unknown_action", "That action is not available.") };
        const result = readAccounts(id, args, options.rows(), options.today(), options.primary());
        return { status: "succeeded", ...result };
      }
      const approval = previews.get(plan);
      if (!approval || approval.expires <= Date.now()) return stale();
      if (approval.result) return approval.result;
      const { operations, problem } = prepare(plan);
      if (problem) return { status: "rejected", code: problem.code, summary: problem };
      if (approval.fingerprint !== JSON.stringify(operations)) return stale();
      approval.result = applyChange(plan, operations);
      return approval.result;
    },
    async createAccounts(rows: NewAccount[], source, key) {
      const book = options.primary();
      // The local ledger keeps one book currency per device; other currencies are a website feature.
      if (rows.some((r) => r.currency !== book)) throw new BackendError("invalid");
      const inputs: AccountInput[] = rows.map((r) => {
        // Exact integer conversion in the account's own currency: never a float, never a silent rounding.
        const cents = exactStorageCents(r.amount, r.currency);
        const liability = isLiability(base(r.type) as never);
        return { name: r.name, type: r.type as never, currency: r.currency, institution: r.institution || null, last4: r.last4 || null,
          openingBalanceCents: cents === null ? null : liability ? -cents : cents, openingBalanceOn: cents === null ? null : r.date || options.today(),
          // Typed by hand (Quick Add): an opening balance that later entries move, like the account form. Read from a document: a dated snapshot.
          balanceSnapshot: cents !== null && source !== "manual", creditLimitCents: exactStorageCents(r.creditLimit, r.currency), includeInNetWorth: r.include !== false,
          // One liability per credit line: its cards become payment instruments with their currency subledgers, and what is
          // known about the line is saved as a structured profile below (credit_facility_profiles, migration 0019). The
          // note is written only when there is no profile store, or the structured save fails (then nothing is lost).
          ...(r.note && !(options.credit && isCreditLine(r)) ? { note: r.note } : {}),
          ...(r.cards?.length ? { cards: r.cards.map((c) => ({ currency: c.currency, label: c.label, ...(c.last4 ? { last4: c.last4 } : {}) })) } : {}),
          globalInstitutionId: r.globalInstitutionId ?? null, institutionPick: r.institutionPick ?? null,
          accountCategoryId: r.accountCategoryId ?? null, newCategoryName: r.newCategoryName ?? null,
          tagIds: r.tagIds, newTagName: r.newTagName ?? null, cryptoKind: r.cryptoKind ?? null, cryptoHoldings: r.cryptoHoldings };
      });
      try {
        const created = await options.ledger.createAccounts(inputs, "user", source === "text" || source === "screenshot" ? { key, source, ...batchOrigins(rows, source) } : undefined);
        const creditProfileFailed: string[] = [];
        if (options.credit) {
          for (const [index, row] of rows.entries()) {
            const account = created[index];
            if (!account || !isCreditLine(row)) continue;
            try {
              await options.credit.save({ accountId: account.id, shared: Boolean(row.sharedCredit) || (row.cards?.length ?? 0) > 1, availableCredit: row.availableCredit || null,
                availableCreditOn: row.availableCredit ? row.date || options.today() : null, outstandingKnown: Boolean(row.amount), installments: row.installments ? "present" : "unknown",
                source: source === "screenshot" ? "screenshot" : source === "ai" ? "ai" : source === "manual" ? "manual" : "text",
                cards: (row.cards ?? []).map((c) => ({ currency: c.currency, label: c.label, settlesInto: c.settles_into ?? null, settlementMode: (c.settlement_mode as "full" | "partial" | undefined) ?? null })) });
            } catch {
              creditProfileFailed.push(account.name);
              if (row.note) await options.ledger.updateAccount(account.id, { note: row.note }).catch(() => undefined);
            }
          }
        }
        return { ids: created.map((a) => String(a.id)), ...(creditProfileFailed.length ? { creditProfileFailed } : {}) };
      } catch (error) {
        throw new BackendError((error as { code?: string }).code === "name_taken" ? "duplicate" : "invalid");
      }
    },
    // On-device OCR for account screenshots and its correction statistics; both absent (no screenshot
    // button, nothing recorded) when OCR is off in this build.
    ...accountScreenshotOcr(),
    refresh: options.refresh,
    classification: {
      async institutionNames() {
        const personal = await options.ledger.userInstitutions();
        return [...new Set([...INSTITUTIONS.map((institution) => institutionDisplayName(institution)), ...personal.map((row) => row.name)])].sort((a, b) => a.localeCompare(b));
      },
      categories: async () => { await options.ledger.restoreAccountCategoryDefaults(); return options.ledger.accountCategories(); },
      tags: () => options.ledger.dimensions("tag"),
    },
  };
}
