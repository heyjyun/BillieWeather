// System 0/1 entity extraction for account descriptions ("招商银行有一个储蓄卡现在余额是…，一个人民币信用卡和一个
// 美元信用卡…共享一个账户…总额度是170,000，可用额度是99251.3"). Deterministic, bounded, no model call.
//
// It turns a description into billie-actions/1 operations:
//   - one account.create per asset account (balance stated, or unknown — never 0);
//   - for credit cards that share one credit line: ONE credit_facility.create (the liability, with its
//     limit, available credit, derived utilized credit and an UNKNOWN outstanding balance) plus one
//     payment_instrument.create per card, each depending on and drawing on the facility. Two cards on one
//     line never become two liabilities;
//   - cards that do not share a line: one credit account each.
// Facts the person did not give (instalment principal, interest rate, schedule, card numbers, statement
// balance, amount owed) are listed as unknown and never invented.
//
// The Rails port is app/services/billie_command/intelligence/account_description.rb; both are pinned by
// fixtures/nl-intelligence-cases.json.
import { field, fromMinor, toMinor, unknownField, derive, type Operation } from "./actionLanguage";

export interface Institution { id: string; en: string; zh: string; currency: string | null; pattern: RegExp }

/** Institutions recognized by name. `currency` is the usual currency of a deposit account there (an inference the person can edit). */
export const INSTITUTIONS: Institution[] = [
  { id: "cmb", en: "China Merchants Bank", zh: "招商银行", currency: "CNY", pattern: /招商银行|招商銀行|招行|china merchants bank|\bcmb\b/i },
  { id: "icbc", en: "ICBC", zh: "工商银行", currency: "CNY", pattern: /工商银行|工商銀行|工行|\bicbc\b/i },
  { id: "ccb", en: "China Construction Bank", zh: "建设银行", currency: "CNY", pattern: /建设银行|建設銀行|建行|china construction bank|\bccb\b/i },
  { id: "boc", en: "Bank of China", zh: "中国银行", currency: "CNY", pattern: /中国银行|中國銀行|中行|bank of china/i },
  { id: "abc", en: "Agricultural Bank of China", zh: "农业银行", currency: "CNY", pattern: /农业银行|農業銀行|农行|agricultural bank of china/i },
  { id: "bocom", en: "Bank of Communications", zh: "交通银行", currency: "CNY", pattern: /交通银行|交通銀行|交行|bank of communications/i },
  { id: "spdb", en: "SPD Bank", zh: "浦发银行", currency: "CNY", pattern: /浦发银行|浦發銀行|浦发|\bspdb\b/i },
  { id: "citic", en: "China CITIC Bank", zh: "中信银行", currency: "CNY", pattern: /中信银行|中信銀行|citic/i },
  { id: "pingan", en: "Ping An Bank", zh: "平安银行", currency: "CNY", pattern: /平安银行|平安銀行|ping an bank/i },
  { id: "cgb", en: "China Guangfa Bank", zh: "广发银行", currency: "CNY", pattern: /广发银行|廣發銀行|广发|guangfa/i },
  { id: "cmbc", en: "China Minsheng Bank", zh: "民生银行", currency: "CNY", pattern: /民生银行|民生銀行|minsheng/i },
  { id: "cib", en: "Industrial Bank", zh: "兴业银行", currency: "CNY", pattern: /兴业银行|興業銀行|industrial bank/i },
  { id: "psbc", en: "Postal Savings Bank of China", zh: "邮储银行", currency: "CNY", pattern: /邮储银行|郵儲銀行|邮政储蓄|postal savings bank/i },
  { id: "hsbc", en: "HSBC", zh: "汇丰银行", currency: null, pattern: /汇丰|滙豐|\bhsbc\b/i },
  { id: "chase", en: "Chase", zh: "大通银行", currency: "USD", pattern: /\bchase\b|大通银行/i },
  { id: "bofa", en: "Bank of America", zh: "美国银行", currency: "USD", pattern: /bank of america|\bbofa\b|\bboa\b|美国银行/i },
  { id: "wells", en: "Wells Fargo", zh: "富国银行", currency: "USD", pattern: /wells fargo|富国银行/i },
  { id: "citi", en: "Citibank", zh: "花旗银行", currency: null, pattern: /citibank|\bciti\b|花旗/i },
  { id: "capone", en: "Capital One", zh: "第一资本", currency: "USD", pattern: /capital one/i },
  { id: "amex", en: "American Express", zh: "美国运通", currency: "USD", pattern: /american express|\bamex\b|美国运通/i },
];

type AccountType = "savings" | "checking" | "credit_card" | "loan" | "investment" | "cash";

const TYPE_WORDS: Array<[RegExp, AccountType]> = [
  [/信用卡|credit\s*cards?/gi, "credit_card"],
  [/储蓄卡|儲蓄卡|储蓄账户|儲蓄帳戶|储蓄帐户|定期存款|活期账户|存折|savings\s+accounts?|savings/gi, "savings"],
  [/借记卡|借記卡|支票账户|checking\s+accounts?|checking|debit\s*cards?/gi, "checking"],
  [/房贷|房貸|车贷|車貸|贷款|貸款|mortgage|\bloans?\b/gi, "loan"],
  [/证券账户|股票账户|投资账户|brokerage(?:\s+account)?|investment\s+account/gi, "investment"],
];

/** Currency words that may stand right before an account word ("美元信用卡", "a USD credit card"). */
const CURRENCY_WORDS: Array<[RegExp, string]> = [
  [/人民币|人民幣|rmb|cny|yuan/i, "CNY"], [/美元|美金|usd|us\s*dollar|dollar/i, "USD"], [/港币|港幣|港元|hkd/i, "HKD"],
  [/欧元|歐元|eur|euro/i, "EUR"], [/英镑|英鎊|gbp|pound/i, "GBP"], [/日元|日圓|jpy|yen/i, "JPY"], [/新台币|台币|twd/i, "TWD"],
];
const CURRENCY_BEFORE = /(人民币|人民幣|rmb|cny|美元|美金|usd|us\s*dollar|港币|港幣|港元|hkd|欧元|歐元|eur|英镑|英鎊|gbp|日元|日圓|jpy|新台币|台币|twd)\s*$/i;
/** A quantifier or possession right before the account word: the sentence introduces a NEW account. */
const INTRODUCES = /(?:[一两二三四五六七八九几兩幾\d]\s*[个張张個只枚份]|有|还有|還有|以及|\b(?:a|an|one|two|three|another|my|also)\b)\s*(?:[\p{L}\s]{0,8})$/iu;

const LABELS: Array<[RegExp, "balance" | "credit_limit" | "available_credit" | "outstanding_balance"]> = [
  [/(?:可用额度|可用額度|可用信用|剩余额度|available\s+credit|available\s+limit|available)\s*(?:是|为|為|有|还有|:|：|of|is|=)?\s*$/i, "available_credit"],
  [/(?:总额度|總額度|信用额度|信用額度|授信额度|额度|額度|credit\s+limit|total\s+limit|credit\s+line|limit)\s*(?:是|为|為|有|:|：|of|is|=)?\s*$/i, "credit_limit"],
  [/(?:欠款|欠了|欠|待还|應還|应还|账单金额|owe|owed|outstanding(?:\s+balance)?|statement\s+balance)\s*(?:是|为|為|有|:|：|of|is|=)?\s*$/i, "outstanding_balance"],
  [/(?:余额|餘額|结余|存款|里面有|裡面有|balance|has|with)\s*(?:是|为|為|有|:|：|of|is|=)?\s*$/i, "balance"],
];

const SHARED = /共享|共用|同一个账户|同一個帳戶|同一个额度|一个额度|shared?\s+(?:one\s+|a\s+|the\s+same\s+)?(?:credit\s+)?(?:line|limit|account)|share\s+(?:one|a|the\s+same)/i;
const INSTALLMENTS = /分期|installments?|instalments?|\bemi\b/i;
const SETTLEMENT = /(?:自动|自動)?(?:结算|結算|还款|購匯|购汇|转换|轉換)(?:成|为|為|到)?\s*(人民币|人民幣|rmb|cny)|settle[sd]?\s+(?:in|into|as)\s+(cny|rmb|yuan)|auto-?\s*convert(?:ed|s)?\s+(?:to|into)\s+(cny|rmb|yuan)/i;
const PARTIAL = /有些|有的|部分|一部分|some\b|partly|partially|part\s+of/i;
const OWED_UNKNOWN = /(?:欠款|欠多少|owe|owed|outstanding)[^。.!?？！]{0,14}(?:不知道|不清楚|不确定|不確定|说不清|說不清|unknown|not\s+sure|don'?t\s+know)|(?:不知道|不清楚|not\s+sure|don'?t\s+know)[^。.!?？！]{0,10}(?:欠|owe)/i;

const NUMBER = /(?<![\d.])(\d+(?:\.\d{1,2})?)(?:\s*(万|萬|k|K))?(?![\d.]*\d)/g;

export interface DescribeOptions {
  /** The book currency; used only when nothing in the sentence or the institution says otherwise. */
  bookCurrency: string;
  locale: string;
  today: string;
  /** Localized account type names, for suggested account names. */
  typeNames?: Record<string, string>;
}

export interface Description {
  operations: Operation[];
  /** True when the text describes at least one account (the router's description signal). */
  describes: boolean;
}

interface Mention { type: AccountType; at: number; end: number; currency: string | null; institution: Institution | null }

const DEFAULT_TYPE_NAMES: Record<string, string> = { savings: "Savings", checking: "Checking", credit_card: "Credit card", loan: "Loan", investment: "Investment", cash: "Cash" };

/** Thousands separators removed ("170,000" → "170000") so clause splitting cannot cut a number. */
export function normalizeText(text: string): string {
  let out = text.normalize("NFKC").slice(0, 2000);
  for (let i = 0; i < 3; i += 1) out = out.replace(/(\d)[,，](\d{3})(?!\d)/g, "$1$2");
  return out;
}

function currencyWord(text: string): string | null {
  for (const [pattern, code] of CURRENCY_WORDS) if (pattern.test(text)) return code;
  return null;
}

function institutionsIn(text: string): Array<{ at: number; inst: Institution }> {
  const found: Array<{ at: number; inst: Institution }> = [];
  for (const inst of INSTITUTIONS) {
    const re = new RegExp(inst.pattern.source, inst.pattern.flags.includes("g") ? inst.pattern.flags : inst.pattern.flags + "g");
    for (const m of text.matchAll(re)) found.push({ at: m.index ?? 0, inst });
  }
  return found.sort((a, b) => a.at - b.at);
}

/** The text right before an account word ends with an institution name ("招商银行信用卡"). */
function institutionBefore(window: string) {
  return INSTITUTIONS.some((inst) => new RegExp(`(?:${inst.pattern.source})\\s*$`, "i").test(window));
}

function mentions(text: string): Mention[] {
  const insts = institutionsIn(text);
  const raw: Mention[] = [];
  for (const [pattern, type] of TYPE_WORDS) {
    for (const m of text.matchAll(pattern)) {
      const at = m.index ?? 0;
      if (raw.some((r) => at < r.end && at + m[0].length > r.at)) continue; // overlapping words: first pattern wins
      const window = text.slice(Math.max(0, at - 40), at);
      const cut = Math.max(window.lastIndexOf("，"), window.lastIndexOf(","), window.lastIndexOf("。"), window.lastIndexOf("；"), window.lastIndexOf(";"));
      // Institution names between the quantifier and the account word do not count ("a Bank of America savings account").
      const local = INSTITUTIONS.reduce((acc, inst) => acc.replace(new RegExp(inst.pattern.source, "gi"), " "), cut >= 0 ? window.slice(cut + 1) : window);
      // An account word right after a conjunction in a list ("…信用卡和一个美元信用卡") is introduced by its own quantifier.
      if (!INTRODUCES.test(local) && !(local.trim() === "" && institutionBefore(window))) continue;
      const cur = local.match(CURRENCY_BEFORE);
      const inst = [...insts].reverse().find((i) => i.at < at) ?? null;
      raw.push({ type, at, end: at + m[0].length, currency: cur ? currencyWord(cur[1]) : null, institution: inst?.inst ?? null });
    }
  }
  return raw.sort((a, b) => a.at - b.at);
}

interface LabeledAmount { label: "balance" | "credit_limit" | "available_credit" | "outstanding_balance"; minor: bigint; at: number; currency: string | null }

function amounts(text: string): LabeledAmount[] {
  const out: LabeledAmount[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const at = m.index ?? 0;
    const before = text.slice(Math.max(0, at - 24), at);
    const after = text.slice(at + m[0].length, at + m[0].length + 6);
    if (/^\s*(?:年|月|日|号|號|天|个月|個月|%|％|位|期)/.test(after) || /(?:尾号|尾號|ending\s*in|last\s*4)\s*$/i.test(before)) continue;
    const unprefixed = before.replace(/(US\$|\$|¥|￥|€|£|人民币|美元|rmb|cny|usd)\s*$/i, "");
    const label = LABELS.find(([re]) => re.test(unprefixed))?.[1];
    if (!label) continue;
    let minor = toMinor(m[1]);
    if (minor === null) continue;
    if (m[2] === "万" || m[2] === "萬") minor *= 10000n;
    if (m[2] === "k" || m[2] === "K") minor *= 1000n;
    const prefix = before.match(/(US\$|\$|¥|￥|€|£|人民币|美元|rmb|cny|usd)\s*$/i)?.[1];
    const suffix = after.match(/^\s*(美元|美金|人民币|元|块|usd|cny|rmb|dollars?)/i)?.[1];
    const word = prefix ?? suffix ?? null;
    const currency = word ? (word === "$" || word === "US$" ? "USD" : word === "¥" || word === "￥" ? "CNY" : /^(元|块)$/.test(word) ? null : currencyWord(word)) : null;
    out.push({ label, minor, at, currency });
  }
  return out;
}

function institutionLabel(inst: Institution | null, locale: string) {
  if (!inst) return "";
  return locale.startsWith("zh") ? inst.zh : inst.en;
}

/** Deterministic extraction of the accounts a sentence describes. */
export function describeAccounts(input: string, options: DescribeOptions): Description {
  const text = normalizeText(input);
  const found = mentions(text);
  if (!found.length) return { operations: [], describes: false };
  const types = { ...DEFAULT_TYPE_NAMES, ...(options.typeNames ?? {}) };
  const labeled = amounts(text);
  const shared = SHARED.test(text);
  const installments = INSTALLMENTS.test(text);
  const settlement = text.match(SETTLEMENT);
  const partial = settlement ? PARTIAL.test(text) : false;
  const owedUnknown = OWED_UNKNOWN.test(text);
  let n = 0;
  const ref = () => `op${(n += 1)}`;
  const nameOf = (inst: Institution | null, type: string) => [institutionLabel(inst, options.locale), types[type] ?? type].filter(Boolean).join(options.locale.startsWith("zh") ? "" : " ").slice(0, 60);
  const ops: Operation[] = [];

  const assets = found.filter((m) => m.type !== "credit_card");
  const credits = found.filter((m) => m.type === "credit_card");
  // Balances belong to the nearest account mentioned before them; limits and available credit belong to the credit line.
  const nearest = (at: number, pool: Mention[]) => [...pool].reverse().find((m) => m.at < at) ?? null;

  for (const mention of assets) {
    const balance = labeled.find((a) => a.label === "balance" && nearest(a.at, found) === mention);
    const currency = balance?.currency ?? mention.currency;
    const inferred = mention.institution?.currency ?? options.bookCurrency;
    const op: Operation = {
      ref: ref(), operation: "account.create", entity: "account", selected: true, relationships: [], dependsOn: [],
      fields: {
        name: field(nameOf(mention.institution, mention.type), "inferred"),
        institution: mention.institution ? field(institutionLabel(mention.institution, options.locale), "stated") : unknownField(),
        account_type: field(mention.type, "stated"),
        currency: currency ? field(currency, "stated") : field(inferred, "inferred", { note: mention.institution?.currency ? "currency_from_institution" : "currency_from_book" }),
        balance: balance ? field(fromMinor(balance.minor), "stated") : unknownField(),
        balance_date: balance ? field(options.today, "inferred") : unknownField(),
      },
      unknown: [...(balance ? [] : ["balance"]), "last4"],
    };
    ops.push(op);
  }

  if (credits.length) {
    const limit = labeled.find((a) => a.label === "credit_limit");
    const available = labeled.find((a) => a.label === "available_credit");
    const owed = labeled.find((a) => a.label === "outstanding_balance");
    const currencies = credits.map((c) => c.currency).filter((c): c is string => Boolean(c));
    const settlementCurrency = settlement ? "CNY" : null;
    const facilityCurrency = settlementCurrency ?? (currencies.includes(credits[0].institution?.currency ?? "") ? credits[0].institution!.currency! : currencies[0]) ?? credits[0].institution?.currency ?? options.bookCurrency;
    const institution = credits[0].institution;
    const oneLine = credits.length === 1 || shared;
    const facilityFields = (amountCurrency: string) => ({
      credit_limit: limit ? field(fromMinor(limit.minor), "stated") : unknownField(),
      available_credit: available ? field(fromMinor(available.minor), "stated") : unknownField(),
      outstanding_balance: owed && !owedUnknown ? field(fromMinor(owed.minor), "stated") : unknownField(owedUnknown ? "owed_unknown_stated" : undefined),
      balance_date: available || owed ? field(options.today, "inferred") : unknownField(),
      currency: field(limit?.currency ?? available?.currency ?? amountCurrency, limit?.currency || available?.currency ? "stated" : "inferred",
        { note: settlementCurrency ? "currency_settlement" : "currency_from_cards" }),
    });
    const unknownFacts = ["installment_principal", "interest_rate", "repayment_schedule", "statement_balance", "card_number"];
    if (oneLine) {
      const facility: Operation = derive({
        ref: ref(), operation: "credit_facility.create", entity: "credit_facility", selected: true, relationships: [], dependsOn: [],
        fields: {
          name: field(nameOf(institution, "credit_card"), "inferred"),
          institution: institution ? field(institutionLabel(institution, options.locale), "stated") : unknownField(),
          account_type: field("credit_card", "stated"),
          ...facilityFields(facilityCurrency),
          shared: field(shared && credits.length > 1 ? "true" : "false", shared ? "stated" : "inferred"),
          installments: installments ? field("true", "stated") : unknownField(),
        },
        unknown: [...(owed && !owedUnknown ? [] : ["outstanding_balance"]), ...(installments ? unknownFacts : unknownFacts.filter((f) => f !== "installment_principal"))],
      });
      ops.push(facility);
      if (credits.length > 1) {
        for (const card of credits) {
          const currency = card.currency ?? facilityCurrency;
          const settles = settlementCurrency && currency !== settlementCurrency;
          ops.push({
            ref: ref(), operation: "payment_instrument.create", entity: "payment_instrument", selected: true,
            relationships: [{ type: "draws_on", target: facility.ref }, ...(settles ? [{ type: "settles_into" as const, target: facility.ref, detail: { currency: settlementCurrency!, mode: partial ? "partial" : "full" } }] : [])],
            dependsOn: [facility.ref],
            fields: {
              label: field(`${currency} ${types.credit_card ?? "Credit card"}`.slice(0, 60), "inferred"),
              currency: field(currency, card.currency ? "stated" : "inferred"),
              settles_into: settles ? field(settlementCurrency, "stated") : unknownField(),
              settlement_mode: settles ? field(partial ? "partial" : "full", "stated") : unknownField(),
            },
            unknown: ["last4", "card_number"],
          });
        }
      }
    } else {
      for (const card of credits) {
        ops.push(derive({
          ref: ref(), operation: "credit_facility.create", entity: "credit_facility", selected: true, relationships: [], dependsOn: [],
          fields: {
            name: field(`${nameOf(card.institution, "credit_card")}${card.currency ? ` ${card.currency}` : ""}`.slice(0, 60), "inferred"),
            institution: card.institution ? field(institutionLabel(card.institution, options.locale), "stated") : unknownField(),
            account_type: field("credit_card", "stated"),
            credit_limit: unknownField(), available_credit: unknownField(), outstanding_balance: unknownField(), balance_date: unknownField(),
            currency: field(card.currency ?? facilityCurrency, card.currency ? "stated" : "inferred"),
            shared: field("false", "inferred"), installments: installments ? field("true", "stated") : unknownField(),
          },
          unknown: ["outstanding_balance", "credit_limit", ...unknownFacts],
        }));
      }
    }
  }
  return { operations: ops, describes: ops.length > 0 };
}

/**
 * The account note that records what the schema has no column for yet (available credit, the shared
 * line and its cards, instalments, the unknown amount owed). Plain, deterministic text; the Rails side
 * writes the same note (Finance::AccountCapture.facility_note).
 */
export function facilityNote(facility: Operation, cards: Operation[], locale: string): string {
  const f = (name: string) => facility.fields[name]?.value ?? null;
  const zh = locale.startsWith("zh");
  const currency = f("currency") ?? "";
  const parts: string[] = [];
  if (f("shared") === "true" || cards.length > 1) {
    const list = cards.map((c) => {
      const settles = c.fields.settles_into?.value;
      const mode = c.fields.settlement_mode?.value;
      return settles ? (zh ? `${c.fields.currency?.value}（${mode === "partial" ? "部分" : ""}结算为${settles}）` : `${c.fields.currency?.value} (${mode === "partial" ? "partly " : ""}settled in ${settles})`) : `${c.fields.currency?.value}`;
    });
    parts.push(zh ? `共享信用额度；卡：${list.join("、")}` : `Shared credit line; cards: ${list.join(", ")}`);
  }
  if (f("available_credit")) parts.push(zh ? `可用额度 ${f("available_credit")} ${currency}（${f("balance_date") ?? ""}）` : `Available credit ${f("available_credit")} ${currency} on ${f("balance_date") ?? ""}`);
  if (f("utilized_credit")) parts.push(zh ? `已用额度 ${f("utilized_credit")} ${currency}（不等于欠款）` : `Utilized credit ${f("utilized_credit")} ${currency} (not the amount owed)`);
  if (f("installments") === "true") parts.push(zh ? "有分期付款（明细未知）" : "Instalment plans: yes (details unknown)");
  if (!f("outstanding_balance")) parts.push(zh ? "实际欠款：未知" : "Amount owed: unknown");
  return parts.join(zh ? "。" : ". ").slice(0, 500);
}

export { toMinor, fromMinor };
