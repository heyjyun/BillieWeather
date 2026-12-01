// System 1 on this device for the most common command: recording expenses and income typed the short way
// ("午饭25刀", "星巴克6.5", "昨天Uber 20美元", "Lunch $25", "早餐8刀，午饭15刀，打车22刀", "今天收到工资5000美元").
// It mirrors the server's deterministic rules (app/services/billie_command/system_one, seed rules
// expense_quick_entry / income_entry / batch_entry) and their safety guards: a negated or hypothetical
// sentence is never an entry, and questions, periods, transfers, budgets, recategorizations and asset
// purchases are left to other commands. Pure and offline: it only reads the text and today's date.

const CURRENCY: Record<string, string | null> = {
  "美元": "USD", "美金": "USD", "刀": "USD", dollars: "USD", dollar: "USD", bucks: "USD", usd: "USD", "us$": "USD", $: "USD",
  "人民币": "CNY", rmb: "CNY", cny: "CNY", "¥": null, "￥": null, "元": null, "块": null, "块钱": null, "塊": null,
  "欧元": "EUR", "歐元": "EUR", euro: "EUR", euros: "EUR", eur: "EUR", "€": "EUR",
  "英镑": "GBP", "英鎊": "GBP", pounds: "GBP", pound: "GBP", gbp: "GBP", "£": "GBP",
  "日元": "JPY", "日圓": "JPY", "円": "JPY", yen: "JPY", jpy: "JPY",
  "港币": "HKD", "港幣": "HKD", hkd: "HKD", "hk$": "HKD", "台币": "TWD", "新台币": "TWD", "台幣": "TWD", "新台幣": "TWD", twd: "TWD", ntd: "TWD", "nt$": "TWD",
  "韩元": "KRW", "韓元": "KRW", krw: "KRW", "원": "KRW", "加元": "CAD", cad: "CAD", "澳元": "AUD", aud: "AUD",
};
const CURRENCY_WORDS = Object.keys(CURRENCY).sort((a, b) => b.length - a.length);
const CNY_CONTEXT = /人民币|rmb|cny/i;

const A_NOT_A = /会不会|會不會|有没有|有沒有|是不是|能不能|要不要|够不够|夠不夠|对不对|對不對|行不行|可不可以|算不算/g;
const NEGATION = /不要|别|別|不用|不需要|无需|勿|取消|没有花|没花|不记|不算|\bdon'?t\b|\bdo not\b|\bnever\b|\bno need\b|\bcancel\b/i;
const HYPOTHETICAL = /如果|假如|要是|假设|假設|万一|萬一|\bif\b|\bsuppose\b|\bwhat if\b|\bwould\b|\bshould i\b|\bcould i\b/i;
const QUESTION = /[?？]|吗|嗎|多少|几|幾|什么|什麼|哪|怎么|怎麼|\bhow\b|\bwhat\b|\bwhich\b|\bwhy\b|\bis it\b/i;
const CORRECTION = /不对|不對|我是说|我是說|应该是|應該是|\bactually\b|\bi meant\b/i;
const PERIOD = /本月|这个月|這個月|上个月|上個月|上月|今年|去年|本周|这周|這週|本週|上周|上週|过去|過去|最近|以来|以來|\bthis (month|year|week)\b|\blast (month|year|week)\b|\bpast \d+|\bytd\b/i;
// Other commands, or things that are not everyday entries (asset purchases have no local command).
const NOT_AN_ENTRY = /转账|转到|轉帳|转|轉|\btransfer\b|预算|預算|\bbudget\b|归类|歸類|分类|分類|改成|改为|\bmove\b.+\bto\b|余额|餘額|\bbalance\b|净资产|淨資產|net worth|超过|超過|以上|\bover\b|\babove\b|查找|\bfind\b|\bshow\b|房产|房產|房子|一套|资产|資產|价值|價值|汽车|汽車|\bproperty\b|\bhouse\b|\bapartment\b|\basset\b|\bworth\b|\bvehicle\b|然后|然後|\bthen\b|删除|刪除|\bdelete\b|\bremove\b/i;
const INCOME = /收到|收入|进账|進帳|工资|薪水|奖金|报销|\breceived?\b|\bearned?\b|\bsalary\b|\bpaycheck\b|\bincome\b|\bbonus\b/i;

const NUMBER = /(?<![\d.])(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?:\s*(万|萬|k|K))?(?!\d)/g;
const NOT_MONEY_AFTER = /^\s*(天|日|号|號|月|年|周|週|个月|個月|点|點|:|%|％|days?\b|weeks?\b|months?\b|years?\b|am\b|pm\b|次|个|個|位)/i;
const NOT_MONEY_BEFORE = /(尾号|尾號|ending\s*in|ending|last\s*4|•+|x{2,}|\d+[-/]|过去|過去|最近|未来|未來|\bnext|\bpast|\blast|前)\s*$/i;
const PREFIX = /(US\$|HK\$|NT\$|\$|¥|￥|€|£|人民币|RMB|CNY|USD|EUR|GBP)\s*$/i;

const DAYS: Array<[RegExp, number]> = [[/前天|day before yesterday/i, 2], [/昨天|昨日|昨晚|\byesterday\b/i, 1], [/今天|今日|\btoday\b|\btonight\b/i, 0]];
const ACCOUNT_MARKER = /(?:用|使用|刷|\bwith\b|\busing\b|\bon my\b|\bvia\b)\s*(?:my\s+)?([^,，;；。.]+?)\s*(?:信用卡|储蓄卡|借记卡|卡|credit card|debit card|card|account)?\s*(?:[,，;；。.]|$)/i;
const FILLERS = /今天|今日|昨天|昨日|昨晚|前天|\btoday\b|\btonight\b|\byesterday\b|在|花了|花|买了|买|付了|付|支付|消费|支出|记一笔|记账|记|添加|新增|一笔|\badd\b|\ban\b|\ba\b|\bthe\b|\bfor\b|\bat\b|\bexpense\b|\bspent\b|\bspend\b|\bpaid\b|\bpay\b|\bbought\b|\bmy\b|了|的/gi;
const SEPARATORS = /[，,；;、]|\band\b|以及|还有|還有/;

export interface QuickItem {
  amountCents: number;
  /** ISO code, or null when the text names no currency or only a vague one (元/块: the account's currency is used). */
  currency: string | null;
  description: string;
  /** ISO date, when the text names a day. */
  date: string | null;
}

export type QuickEntryResult =
  | { status: "none" }
  | { status: "no_action"; reason: "negated" | "hypothetical" }
  | { status: "entry"; kind: "expense" | "income"; item: QuickItem; accountHint: string | null }
  | { status: "entries"; items: QuickItem[]; accountHint: string | null; date: string | null };

interface Amount { cents: number; currency: string | null; from: number; to: number }

const fold = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();

function isoShift(today: string, days: number): string {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function dateOf(text: string, today: string): string | null {
  for (const [pattern, back] of DAYS) if (pattern.test(text)) return isoShift(today, back);
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  return iso ? iso[0] : null;
}

/** Decimal text to cents without floating point ("6.5" → 650, "1,234.56" → 123456). */
function cents(text: string, multiplier: string | undefined): number | null {
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  if (fraction.length > 2) return null;
  let value = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
  if (multiplier === "万" || multiplier === "萬") value *= 10000n;
  if (multiplier === "k" || multiplier === "K") value *= 1000n;
  if (value <= 0n || value >= 100_000_000_000_000n) return null;
  return Number(value);
}

function amounts(text: string): Amount[] {
  const found: Amount[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const from = match.index!;
    const to = from + match[0].length;
    const before = text.slice(0, from);
    const after = text.slice(to);
    if (NOT_MONEY_AFTER.test(after) || NOT_MONEY_BEFORE.test(before) || /\d\s*[月/-]\s*$/.test(before)) continue;
    const value = cents(match[1], match[2]);
    if (value === null) continue;
    const prefix = before.match(PREFIX);
    const lowerAfter = after.trimStart().toLowerCase();
    const suffix = CURRENCY_WORDS.find((word) => lowerAfter.startsWith(word) && !(/[a-z]$/.test(word) && /[a-z]/.test(lowerAfter[word.length] ?? "")));
    const word = (prefix?.[1] ?? suffix)?.toLowerCase();
    let currency = word !== undefined ? (CURRENCY[word] ?? null) : null;
    if (currency === null && word && ["元", "¥", "￥", "块"].includes(word) && CNY_CONTEXT.test(text)) currency = "CNY";
    const spanFrom = prefix ? before.length - prefix[0].length : from;
    const spanTo = suffix ? to + (after.length - after.trimStart().length) + suffix.length : to;
    found.push({ cents: value, currency, from: spanFrom, to: spanTo });
  }
  return found;
}

function describe(text: string, spans: Amount[], accountPart: string | null): string {
  let rest = text;
  for (const span of [...spans].sort((a, b) => b.from - a.from)) rest = rest.slice(0, span.from) + " " + rest.slice(span.to);
  if (accountPart) rest = rest.replace(accountPart, " ");
  rest = rest.replace(/(?:用|使用|刷|\bwith\b|\busing\b|\bvia\b)\s*$/i, " ");
  for (const word of CURRENCY_WORDS.filter((w) => w.length > 1)) rest = rest.split(word).join(" ");
  rest = rest.replace(FILLERS, " ").replace(/(?:信用卡|储蓄卡|借记卡|credit card|debit card)/gi, " ").replace(/[，,。.!！:：;；$¥￥€£()（）"“”]/g, " ");
  return rest.replace(/\s+/g, " ").trim().slice(0, 80);
}

/** Reads a short entry command. `today` is the device's local date (YYYY-MM-DD). */
export function readQuickEntry(input: string, today: string): QuickEntryResult {
  const text = fold(input).slice(0, 500);
  if (!text) return { status: "none" };
  const found = amounts(text);
  const neutral = text.replace(A_NOT_A, " ");
  if (found.length > 0 || INCOME.test(text)) {
    if (NEGATION.test(neutral)) return { status: "no_action", reason: "negated" };
    if (HYPOTHETICAL.test(text)) return { status: "no_action", reason: "hypothetical" };
  }
  if (found.length === 0 || QUESTION.test(text) || CORRECTION.test(text) || PERIOD.test(text) || NOT_AN_ENTRY.test(text)) return { status: "none" };
  if (/["“「『].*\d.*["”」』]/.test(text)) return { status: "none" };
  const account = text.match(ACCOUNT_MARKER);
  const accountHint = account ? account[1].trim().slice(0, 60) || null : null;
  const date = dateOf(text, today);
  if (found.length === 1) {
    const description = describe(text, found, account?.[0] ?? null);
    if (description.length > 40) return { status: "none" };
    const kind = INCOME.test(text) ? "income" : "expense";
    return { status: "entry", kind, item: { amountCents: found[0].cents, currency: found[0].currency, description, date }, accountHint };
  }
  if (INCOME.test(text)) return { status: "none" };
  const segments = text.split(SEPARATORS).map((s) => s.trim()).filter(Boolean);
  const items: QuickItem[] = [];
  for (const segment of segments) {
    const inside = amounts(segment);
    if (inside.length === 0 && account && segment.includes(account[1].trim())) continue;
    if (inside.length !== 1) return { status: "none" };
    items.push({ amountCents: inside[0].cents, currency: inside[0].currency, description: describe(segment, inside, null), date: dateOf(segment, today) ?? date });
  }
  if (items.length < 2 || items.length > 20 || items.length !== found.length) return { status: "none" };
  return { status: "entries", items, accountHint, date };
}

/** The canonical text of several entries ("早餐 8.00 USD, 午饭 15.00 USD"), read again by the trusted handler. */
export function entriesText(items: readonly QuickItem[]): string {
  return items.map((item) => {
    const amount = `${Math.trunc(item.amountCents / 100)}.${String(item.amountCents % 100).padStart(2, "0")}`;
    return [item.description || "-", amount, item.currency ?? ""].join(" ").trim();
  }).join(", ");
}
