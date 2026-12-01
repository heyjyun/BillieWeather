// The Accounts & Assets contextual assistant's interpretation layer. Pure functions plus a small
// learning store; no React and no network. It decides how a sentence is handled, in this order:
//
// 1. Requests the product cannot do (merging accounts) → an explicit "unsupported" result.
// 2. Cash in one or more currencies ("$300 and RMB 2,000 in cash") → per-currency cash proposals.
// 3. "Move savings accounts into liquid assets" → a group explanation or type choices.
// 4. The shared command engine (@nlae/core + @billie/commands accountsRegistry) → a structured plan.
// 5. Accounts described in a sentence (public/account-capture.mjs) → reviewed account proposals.
// 6. A command shape the person confirmed before after Billie AI interpreted it (learned locally).
// 7. Nothing matched → the caller may offer Billie AI (server-side, with the person's consent).
//
// The AI never runs from here; it only proposes, and its proposals pass the same review, the same
// trusted-side validation and the same confirmation as any local interpretation.
import { NaturalLanguageEngine, type ActionPlan, type EntityCandidate, type ParseContext } from "@nlae/core";
import { ACCOUNT_GROUP_OPTIONS, ACCOUNT_TYPE_OPTIONS, accountsRegistry } from "@billie/commands";
import { proposeAccounts, subtypeBase } from "../../../../public/account-capture.mjs";
import { suggestedName } from "../../../../public/account-assistant.mjs";
import { GROUPS, groupOf, shown, type AccountRow, type Group } from "./model";

export interface Proposal {
  key: string;
  name: string;
  institution: string;
  type: string;
  currency: string;
  /** Decimal string as the person sees it (owed for a liability), "" when unknown. */
  amount: string;
  last4: string;
  date: string;
  /** Name of an existing account this looks like, when any. */
  duplicateOf: string | null;
  include: boolean;
}

export interface CashUpdate { row: AccountRow; amountMinor: number; currency: string }

export type Interpretation =
  | { kind: "merge" }
  | { kind: "plan"; plan: ActionPlan; source: "text" | "learned" }
  | { kind: "create"; proposals: Proposal[] }
  | { kind: "cash"; proposals: Proposal[]; updates: CashUpdate[] }
  | { kind: "group"; type: string; group: Group; rows: AccountRow[]; targetTypes: string[] }
  | { kind: "none" };

export interface AssistantEnv {
  rows: AccountRow[];
  typeNames: Record<string, string>;
  typeOrder: readonly string[];
  /** The book (default) currency: preselected, never forced. */
  currency: string;
  locale: string;
  product: string;
  tenant: string;
  today: string;
  newKey(): string;
}

const MERGE = /\b(?:merge|combine|consolidate|unify)\b|合并|合併|統合|まとめ|병합|합치|fusionar|combinar|unificar/i;
const CASH_WORD = /\bcash\b|现金|現金|현금|efectivo|手元/i;
const MOVE_WORD = /\b(?:move|put|classify|reclassify|group)\b|移到|放到|归入|归到|歸入|移动|移動|分到|分类到|に移|으로 옮|로 옮|mover|clasificar/i;

/** Entity candidates for the engine: each active account by name, institution, last four, type. */
export function accountEntities(rows: AccountRow[], typeNames: Record<string, string>): EntityCandidate[] {
  const active = rows.filter((row) => !row.archived && !row.readonly);
  const byType = new Map<string, number>();
  for (const row of active) byType.set(row.type, (byType.get(row.type) ?? 0) + 1);
  return active.map((row) => {
    const aliases = new Set<string>();
    if (row.institution) {
      aliases.add(row.institution);
      const initials = row.institution.split(/[\s.&-]+/).filter(Boolean).map((w) => w[0]).join("");
      if (initials.length >= 2 && initials.length <= 5) aliases.add(initials);
      aliases.add(`${row.institution} ${typeNames[row.type] ?? row.type}`);
    }
    if (row.last4) { aliases.add(row.last4); aliases.add(`ending in ${row.last4}`); aliases.add(`尾号${row.last4}`); }
    // A type name finds the account only while it is the only one of that type ("this credit card").
    if (byType.get(row.type) === 1) {
      aliases.add(typeNames[row.type] ?? row.type);
      for (const option of ACCOUNT_TYPE_OPTIONS.find((o) => o.value === row.type)?.aliases ?? []) aliases.add(option);
    }
    aliases.delete(row.name);
    return { id: row.id, label: row.name, aliases: [...aliases] };
  });
}

export function createEngine(env: Pick<AssistantEnv, "rows" | "typeNames" | "product">) {
  const entities = accountEntities(env.rows, env.typeNames);
  return new NaturalLanguageEngine(accountsRegistry(env.product), { list: (kind) => (kind === "account" ? entities : []) });
}

export const parseContext = (env: AssistantEnv): ParseContext => ({ product: env.product, tenant: env.tenant, today: env.today, now: new Date(), defaultCurrency: env.currency });

// ---------- currencies in free text ----------

const DOLLAR_BOOKS = new Set(["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "TWD", "MXN"]);
const CODE_WORDS: Array<[RegExp, string]> = [
  [/^(?:usd|us\$|美元|美金|dollars?|dólares?|ドル|달러)$/i, "USD"], [/^(?:cny|rmb|人民币|人民幣|元|块|塊|yuan|위안)$/i, "CNY"], [/^(?:eur|€|欧元|歐元|euros?|ユーロ|유로)$/i, "EUR"],
  [/^(?:gbp|£|英镑|英鎊|pounds?|ポンド|파운드)$/i, "GBP"], [/^(?:jpy|円|日元|日圓|yen|엔)$/i, "JPY"], [/^(?:krw|원|韩元|韓元|won)$/i, "KRW"], [/^(?:hkd|港币|港幣|港元)$/i, "HKD"],
  [/^(?:twd|ntd|新台币|新台幣|台币|台幣)$/i, "TWD"], [/^(?:cad|加元|加币|加幣)$/i, "CAD"], [/^(?:aud|澳元|澳币)$/i, "AUD"], [/^(?:sgd|新币|新加坡元)$/i, "SGD"], [/^(?:mxn|pesos?)$/i, "MXN"], [/^(?:chf)$/i, "CHF"],
];

function currencyOf(token: string, env: Pick<AssistantEnv, "currency" | "locale">): string | null {
  const t = token.trim();
  if (!t) return null;
  if (t === "$") return DOLLAR_BOOKS.has(env.currency) ? env.currency : "USD";
  if (t === "¥" || t === "￥") return env.currency === "JPY" || (env.locale === "ja" && env.currency !== "CNY") ? "JPY" : "CNY";
  for (const [pattern, code] of CODE_WORDS) if (pattern.test(t)) return code;
  return null;
}

const AMOUNT = /(?:(US\$|[$€£¥￥]|usd|cny|rmb|eur|gbp|jpy|krw|hkd|twd|cad|aud|sgd|mxn|chf)\s*)?(\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(dollars?|dólares?|usd|euros?|eur|pounds?|gbp|rmb|cny|yuan|jpy|yen|krw|won|hkd|twd|cad|aud|sgd|mxn|pesos?|chf|美元|美金|人民币|人民幣|元|块|塊|欧元|歐元|英镑|英鎊|日元|円|韩元|원|港币|港元|新台币|台币|加元|澳元|ドル|달러|ユーロ|유로|엔|위안)?/gi;

/** Every amount with a currency in the text (amounts with no currency use the book currency). */
export function amountsIn(text: string, env: Pick<AssistantEnv, "currency" | "locale">) {
  const found: Array<{ minor: number; currency: string; explicit: boolean }> = [];
  for (const match of text.matchAll(AMOUNT)) {
    const [, before, whole, cents, after] = match;
    const currency = currencyOf(before ?? "", env) ?? currencyOf(after ?? "", env);
    if (!currency && !before && !after) continue; // plain numbers are not money (years, counts)
    const minor = Number(whole.replace(/[,，]/g, "")) * 100 + Number((cents ?? "").padEnd(2, "0") || 0);
    if (Number.isSafeInteger(minor)) found.push({ minor, currency: currency ?? env.currency, explicit: Boolean(currency) });
  }
  return found;
}

const decimal = (minor: number) => (minor / 100).toFixed(2).replace(/\.00$/, "");

function duplicateOf(proposal: Pick<Proposal, "name" | "institution" | "last4" | "type">, rows: AccountRow[]) {
  const same = rows.find((row) => !row.readonly && (row.name.toLocaleLowerCase() === proposal.name.toLocaleLowerCase() ||
    (proposal.institution && proposal.last4 && row.institution?.toLocaleLowerCase() === proposal.institution.toLocaleLowerCase() && row.last4 === proposal.last4 &&
      (subtypeBase[row.type] ?? row.type) === (subtypeBase[proposal.type] ?? proposal.type))));
  return same?.name ?? null;
}

function proposal(env: AssistantEnv, fields: Partial<Proposal> & { type: string }): Proposal {
  const accounts = env.rows.filter((r) => !r.readonly).map((r) => ({ name: r.name, institution: r.institution, type: r.type }));
  const name = fields.name || suggestedName(fields.institution ?? "", fields.type, accounts, env.typeNames) || env.typeNames[fields.type] || fields.type;
  const base: Proposal = { key: env.newKey(), name: name.slice(0, 60), institution: fields.institution ?? "", type: fields.type, currency: fields.currency || env.currency,
    amount: fields.amount ?? "", last4: fields.last4 ?? "", date: fields.date || (fields.amount ? env.today : ""), duplicateOf: null, include: true };
  base.duplicateOf = duplicateOf(base, env.rows);
  base.include = !base.duplicateOf;
  return base;
}

function cash(text: string, env: AssistantEnv): Interpretation | null {
  if (!CASH_WORD.test(text)) return null;
  const amounts = amountsIn(text, env).filter((a) => a.explicit);
  if (!amounts.length) return null;
  const byCurrency = new Map<string, number>();
  for (const a of amounts) byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0) + a.minor);
  const proposals: Proposal[] = [];
  const updates: CashUpdate[] = [];
  for (const [currency, minor] of byCurrency) {
    const existing = env.rows.filter((r) => !r.archived && !r.readonly && r.type === "cash" && r.currency === currency);
    if (existing.length === 1) updates.push({ row: existing[0], amountMinor: minor, currency });
    else {
      const label = env.typeNames.cash ?? "Cash";
      proposals.push(proposal(env, { type: "cash", currency, amount: decimal(minor), name: currency === env.currency ? label : `${label} (${currency})` }));
    }
  }
  return { kind: "cash", proposals, updates };
}

function optionIn(text: string, options: typeof ACCOUNT_TYPE_OPTIONS) {
  const lower = text.toLocaleLowerCase();
  let best: { value: string; at: number; length: number } | null = null;
  for (const option of options) {
    for (const alias of [option.value.replace("_", " "), ...option.aliases]) {
      const at = lower.indexOf(alias.toLocaleLowerCase());
      if (at >= 0 && (!best || alias.length > best.length)) best = { value: option.value, at, length: alias.length };
    }
  }
  return best;
}

function groupMove(text: string, env: AssistantEnv): Interpretation | null {
  if (!MOVE_WORD.test(text)) return null;
  const group = optionIn(text, ACCOUNT_GROUP_OPTIONS);
  const type = optionIn(text.replace(new RegExp(ACCOUNT_GROUP_OPTIONS.flatMap((o) => o.aliases).sort((a, b) => b.length - a.length).map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi"), " "), ACCOUNT_TYPE_OPTIONS);
  if (!group || !type || !(GROUPS as readonly string[]).includes(group.value)) return null;
  const target = group.value as Group;
  const rows = env.rows.filter((r) => !r.archived && !r.readonly && (r.type === type.value || subtypeBase[r.type] === type.value));
  const liability = rows.some((r) => r.liability);
  const targetTypes = env.typeOrder.filter((t) => groupOf({ type: t, liability: target === "liabilities" }) === target)
    .filter(() => (target === "liabilities") === liability);
  return { kind: "group", type: type.value, group: target, rows, targetTypes };
}

/** True when the engine found a real command (not just "show"/"list" with nothing to show). */
function strong(plan: ActionPlan) {
  if (!plan.intent || plan.status === "unsupported" || plan.status === "cancelled") return false;
  if (plan.intent.actionId === "accounts.find" && Object.keys(plan.arguments).length === 0) return false;
  if (plan.intent.actionId === "accounts.create") return false;
  return true;
}

/**
 * "Everyday balance is now 900": the shared engine only reads an amount with a currency, so it asks for one.
 * On this page an account's balance has exactly one possible currency (the account's), so a single plain
 * number in the sentence is that balance. Digits that are part of the account's name or last four are not.
 */
export function withBareBalance(plan: ActionPlan, input: string, env: Pick<AssistantEnv, "rows">): ActionPlan {
  if (plan.intent?.actionId !== "accounts.update_balance" || plan.status !== "needs_clarification" || plan.arguments.balance) return plan;
  const row = env.rows.find((r) => r.id === plan.arguments.account?.value && !r.readonly);
  if (!row) return plan;
  let rest = input;
  for (const part of [plan.arguments.account?.raw, row.name, row.last4, row.institution]) if (part) rest = rest.split(part).join(" ");
  const numbers = [...rest.matchAll(/(?<![\d.,])(\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\d.,]*\d)/g)];
  if (numbers.length !== 1) return plan;
  const [raw, whole, cents] = numbers[0];
  const amountMinor = Number(whole.replace(/[,，]/g, "")) * 100 + Number((cents ?? "").padEnd(2, "0") || 0);
  if (!Number.isSafeInteger(amountMinor)) return plan;
  return { ...plan, status: "ready", clarification: null,
    arguments: { ...plan.arguments, balance: { value: { amountMinor, currency: row.currency, comparator: "eq" }, source: "input", raw } } } as ActionPlan;
}

export async function interpret(text: string, env: AssistantEnv, engine = createEngine(env), learned?: LearningStore): Promise<Interpretation> {
  const input = text.trim().slice(0, 2000);
  if (!input) return { kind: "none" };
  if (MERGE.test(input)) return { kind: "merge" };
  const money = cash(input, env);
  const plan = withBareBalance(await engine.interpret(input, parseContext(env)), input, env);
  if (money && !(strong(plan) && plan.arguments.account)) return money;
  const move = groupMove(input, env);
  if (move) return move;
  if (strong(plan)) return { kind: "plan", plan, source: "text" };
  const described = proposeAccounts(input, false) as Array<{ institution: string; type: string; last4: string; date: string; currency: string; amount: string }>;
  if (described.length) {
    const explicit = amountsIn(input, env).filter((a) => a.explicit);
    const single = new Set(explicit.map((a) => a.currency)).size === 1 ? explicit[0].currency : "";
    return {
      kind: "create",
      proposals: described.filter((d) => d.type).map((d) => proposal(env, { type: d.type, institution: d.institution, last4: d.last4, date: d.date,
        currency: d.currency || single || env.currency, amount: d.amount.replace(/^-/, "") })),
    };
  }
  if (plan.intent?.actionId === "accounts.create" && plan.arguments.type) {
    const value = (name: string) => (plan.arguments[name]?.value as string | undefined) ?? "";
    return { kind: "create", proposals: [proposal(env, { type: value("type"), name: value("name"), institution: value("institution"), currency: value("currency") })] };
  }
  if (plan.intent && plan.status !== "unsupported") return { kind: "plan", plan, source: "text" };
  const remembered = learned?.match(input, env);
  if (remembered) {
    const forced = await engine.interpret(input, parseContext(env), { actionId: remembered, intentConfirmed: true } as never);
    if (forced.intent) return { kind: "plan", plan: forced, source: "learned" };
  }
  return { kind: "none" };
}

// ---------- local learning ----------

/** Actions whose command shape may be learned: no free-text values, nothing destructive. */
export const LEARNABLE = new Set(["accounts.update_balance", "accounts.archive", "accounts.set_type", "accounts.find", "accounts.liabilities", "accounts.stale", "accounts.duplicates", "finance.balance"]);

/**
 * The shape of a command with every value removed: amounts and numbers become "#", every account
 * name, institution and last four the person has become "@". Only shapes are stored, per person and
 * per device, never amounts, names or account details.
 */
export function templateOf(text: string, rows: AccountRow[], typeNames: Record<string, string>) {
  let out = ` ${text.toLocaleLowerCase().replace(/[“”"'‘’]/g, " ")} `;
  const names = accountEntities(rows, typeNames).flatMap((e) => [e.label, ...(e.aliases ?? [])]).map((n) => n.toLocaleLowerCase()).filter((n) => n.length >= 2)
    .sort((a, b) => b.length - a.length);
  for (const name of names) out = out.split(name).join(" @ ");
  out = out.replace(AMOUNT, " # ").replace(/\d+/g, " # ");
  return out.replace(/[^\p{L}#@]+/gu, " ").replace(/(?:@\s*)+/g, "@ ").replace(/(?:#\s*)+/g, "# ").trim();
}

interface Pattern { t: string; a: string; n: number }
const MAX_PATTERNS = 60;

export class LearningStore {
  private patterns: Pattern[];
  constructor(private readonly key: string, private readonly storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage()) {
    this.patterns = [];
    try {
      const raw = JSON.parse(this.storage?.getItem(key) ?? "[]");
      if (Array.isArray(raw)) this.patterns = raw.filter((p): p is Pattern => p && typeof p.t === "string" && typeof p.a === "string" && LEARNABLE.has(p.a) && typeof p.n === "number").slice(0, MAX_PATTERNS);
    } catch { this.patterns = []; }
  }
  /** Records a confirmed, successful interpretation; returns false when it is not learnable. */
  learn(text: string, actionId: string, env: Pick<AssistantEnv, "rows" | "typeNames">) {
    if (!LEARNABLE.has(actionId)) return false;
    const t = templateOf(text, env.rows, env.typeNames);
    if (!t || t.replace(/[#@\s]/g, "").length < 3) return false;
    const existing = this.patterns.find((p) => p.t === t);
    if (existing && existing.a !== actionId) this.patterns = this.patterns.filter((p) => p !== existing); // conflicting shape: forget it
    else if (existing) existing.n += 1;
    else this.patterns.unshift({ t, a: actionId, n: 1 });
    this.patterns = this.patterns.slice(0, MAX_PATTERNS);
    try { this.storage?.setItem(this.key, JSON.stringify(this.patterns)); } catch { /* storage unavailable: keep in memory */ }
    return true;
  }
  match(text: string, env: Pick<AssistantEnv, "rows" | "typeNames">) {
    const t = templateOf(text, env.rows, env.typeNames);
    return this.patterns.find((p) => p.t === t)?.a ?? null;
  }
  get size() { return this.patterns.length; }
}

function safeStorage() {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

// ---------- helpers for results ----------

export function shownMinor(row: AccountRow) { return shown(row); }
export const accountLabel = (row: Pick<AccountRow, "name" | "institution" | "last4">) => [row.name, row.institution && row.institution !== row.name ? row.institution : null, row.last4 ? `•••• ${row.last4}` : null].filter(Boolean).join(" · ");
