// Account screenshots: what each amount on a banking app's screen means.
//
// A banking screen shows several figures next to each other: the balance, what is available, the
// credit limit, the last statement, the minimum payment, pending card authorisations, a portfolio's
// market value. Only one of them is the account's balance, and reading the wrong one is a costly
// mistake: a credit limit read as debt, or available credit read as the current balance.
//
// Input is recognised text lines in reading order (from any OCR engine, or typed). Every amount is
// tied to its label (on the same line, before or after it, or on the line above when the app stacks
// the label over the figure), classified into a role, and then the account's balance is chosen by
// rules that never take a limit, available credit, a minimum payment or a pending amount as the
// balance. Nothing is written anywhere: the result is a proposal a person reviews and confirms.
//
// Amounts are integers at scale 2 (the ledger's fixed scale: ¥80,000 is 8000000). Account numbers are
// reduced to their last four digits; a longer number is never returned.
import { KNOWN_CURRENCIES } from "../universal/currency";
import { Check, minorStep, OCR_REVIEW_HINT, type FieldCheck } from "./status";

export type AmountRole =
  | "current_balance" | "available_balance" | "statement_balance" | "available_credit" | "credit_limit"
  | "outstanding_debt" | "pending" | "market_value" | "minimum_payment" | "unknown";

export type ScreenshotAccountKind = "credit_card" | "loan" | "deposit" | "investment" | "unknown";

export type ScreenshotReason =
  | "low_ocr_confidence" | "decimal_ambiguous" | "precision" | "currency_unknown" | "label_missing"
  | "conflicting_amounts" | "statement_not_current" | "available_not_current" | "kind_unknown"
  | "limit_mismatch" | "balance_equals_limit" | "full_number_seen" | "several_accounts";

export interface ScreenshotLine {
  text: string;
  /** 0..1 from the engine, null when unknown. A weak hint only. */
  confidence?: number | null;
}

export interface ScreenshotAmount {
  role: AmountRole;
  /** Magnitude at scale 2; `negative` says whether the screen printed it with a minus sign or in brackets. */
  minor: number;
  negative: boolean;
  /** Decimals as printed (0 for "$9,000", 2 for "$800.00"). */
  decimals: number;
  currency: string | null;
  /** The label the amount was tied to, as printed. Null when no label was found. */
  label: string | null;
  /** 0-based index of the line holding the amount. */
  line: number;
  check: FieldCheck<ScreenshotReason>;
}

export interface ScreenshotBalance {
  role: AmountRole;
  minor: number;
  decimals: number;
  /** True for a debt account: the amount is what is owed (a liability). */
  owed: boolean;
  currency: string | null;
  check: FieldCheck<ScreenshotReason>;
}

export interface AccountScreenshotReading {
  kind: ScreenshotAccountKind;
  /** Last four digits of each account number shown, masked ("•••• 1234"). */
  identifiers: Array<{ last4: string; masked: string }>;
  amounts: ScreenshotAmount[];
  /** The figure to propose as the account's balance, or null when none can be told apart safely. */
  balance: ScreenshotBalance | null;
  /** Statement-level remarks, e.g. `full_number_seen` (a full account number was on screen and was dropped). */
  notes: ScreenshotReason[];
}

// ---------------------------------------------------------------- labels (en, zh-CN, zh-TW, ja, ko, es)
//
// Order matters: the first role whose pattern matches a label wins, so the specific phrases come
// before the words they contain ("可用余额" before "余额", "ご利用可能残高" before "残高").
const ROLES: Array<[AmountRole, RegExp]> = [
  ["minimum_payment", /minimum\s*(?:payment|due|amount)|min\.?\s*(?:payment|due)|最低还款|最低還款|最低应还|最低應繳|最低应缴|最低支払|최소\s*결제|최소\s*납부|pago\s*m[ií]nimo/i],
  ["pending", /\bpending\b|待入账|待入帳|处理中|處理中|未入账|未入帳|保留中|未確定|승인\s*대기|보류|pendiente/i],
  ["available_credit", /available\s*credit|credit\s*available|available\s*to\s*spend|remaining\s*credit|open\s*to\s*buy|可用额度|可用額度|剩余额度|剩餘額度|剩余可用|剩餘可用|可透支余额|可透支餘額|授信余额|授信餘額|信用余额|信用餘額|ご?利用可能(?:額|残高|枠)|ショッピング枠残高|残り利用可能|이용\s*가능\s*(?:한도|금액)|사용\s*가능\s*(?:한도|금액|잔액)|잔여\s*한도|cr[eé]dito\s*disponible|disponible\s*para\s*compras|l[ií]mite\s*disponible/i],
  // "Used credit" contains the word for a limit (额度): it is debt, and must be decided before the limit.
  ["outstanding_debt", /已用额度|已用額度|已使用额度|已使用額度|使用済(?:み)?額/],
  ["credit_limit", /credit\s*limit|credit\s*line|line\s*of\s*credit|spending\s*limit|\blimit\b|信用额度|信用額度|授信额度|授信額度|总额度|總額度|固定额度|固定額度|临时额度|額度|额度|ご?利用限度額|限度額|ショッピング枠|이용\s*한도|신용\s*한도|한도|l[ií]mite\s*de\s*cr[eé]dito|l[ií]nea\s*de\s*cr[eé]dito|l[ií]mite/i],
  ["available_balance", /available\s*(?:balance|now|funds)?|可用余额|可用餘額|可取余额|可取餘額|可提现|お?引出可能額|支払可能残高|출금\s*가능|인출\s*가능|saldo\s*disponible|disponible/i],
  ["statement_balance", /statement\s*balance|last\s*statement|new\s*balance|账单金额|帳單金額|本期账单|本期帳單|账单余额|帳單餘額|本期应还|本期應繳|ご?請求(?:金)?額|確定額|청구\s*금액|결제\s*예정\s*금액|saldo\s*del\s*extracto|importe\s*del\s*extracto|saldo\s*de\s*la\s*liquidaci[oó]n/i],
  ["market_value", /market\s*value|portfolio\s*value|total\s*value|account\s*value|holdings\s*value|市值|总市值|總市值|资产总值|資產總值|時価評価額|評価額|평가\s*금액|평가액|valor\s*de\s*mercado|valor\s*total|valor\s*de\s*la\s*cartera/i],
  ["outstanding_debt", /outstanding|amount\s*owed|total\s*owed|balance\s*owed|you\s*owe|loan\s*balance|principal\s*balance|payoff\s*amount|欠款|待还|待還|应还总额|應還總額|未还|未還|已用额度|已用額度|贷款余额|貸款餘額|剩余本金|剩餘本金|ご?利用残高|借入残高|ローン残高|대출\s*잔액|미결제\s*금액|이용\s*금액|사용\s*금액|saldo\s*pendiente|saldo\s*deudor|importe\s*adeudado|deuda/i],
  ["current_balance", /current\s*balance|actual\s*balance|ledger\s*balance|\bbalance\b|当前余额|當前餘額|账户余额|帳戶餘額|余额|餘額|現在残高|残高|현재\s*잔액|잔액|잔고|saldo\s*actual|saldo/i],
];

const KIND_WORDS: Array<[ScreenshotAccountKind, RegExp]> = [
  ["credit_card", /credit\s*card|\bvisa\b|mastercard|\bamex\b|信用卡|クレジットカード|신용\s*카드|tarjeta\s*de\s*cr[eé]dito/i],
  ["loan", /\bloan\b|mortgage|贷款|貸款|房贷|房貸|ローン|대출|pr[eé]stamo|hipoteca/i],
  ["investment", /brokerage|investment|portfolio|\bIRA\b|401\(?k\)?|证券|證券|投资|投資|証券|증권|투자|inversi[oó]n|cartera/i],
  ["deposit", /checking|chequing|savings|current\s*account|debit\s*card|储蓄|儲蓄|活期|定期|借记卡|借記卡|普通預金|当座|定期預金|입출금|저축|예금|cuenta\s*(?:corriente|de\s*ahorro|n[oó]mina)/i],
];

// ---------------------------------------------------------------- amounts

const SYMBOL_BEFORE = /(US\$|C\$|CA\$|A\$|AU\$|HK\$|NT\$|S\$|MX\$|\$|€|£|¥|￥|₩|₹)\s?$/;
const SUFFIX = /^\s?(元|人民币|人民幣|美元|円|원|€|\b(?:USD|EUR|GBP|JPY|CNY|RMB|CAD|AUD|KRW|INR|MXN|CHF|HKD|TWD|SGD|NZD)\b)/i;
const NUMBER = /(?<![\d.,])([-−]\s?|\()?((?:\d{1,3}(?:[.,\s]\d{3})+|\d+)(?:[.,]\d{1,2})?)(\))?(?![\d])/g;

const SYMBOL_CODES: Record<string, string> = {
  "US$": "USD", "C$": "CAD", "CA$": "CAD", "A$": "AUD", "AU$": "AUD", "HK$": "HKD", "NT$": "TWD", "S$": "SGD", "MX$": "MXN",
  "€": "EUR", "£": "GBP", "₩": "KRW", "₹": "INR", "元": "CNY", "人民币": "CNY", "人民幣": "CNY", "美元": "USD", "円": "JPY", "원": "KRW", RMB: "CNY",
};

interface Token { start: number; end: number; minor: number; decimals: number; negative: boolean; currency: string | null; ambiguous: boolean; precision: boolean }

/** "1,234.56", "1.234,56", "50,000.00", "¥420,000", "4,200,000원", "(35.00)". Null when it is not money. */
function parseNumber(raw: string): { minor: number; decimals: number; ambiguous: boolean } | null {
  const text = raw.replace(/\s/g, "");
  const lastDot = text.lastIndexOf(".");
  const lastComma = text.lastIndexOf(",");
  let decimalAt = -1;
  let ambiguous = false;
  if (lastDot >= 0 && lastComma >= 0) decimalAt = Math.max(lastDot, lastComma);
  else if (lastDot >= 0 || lastComma >= 0) {
    const at = Math.max(lastDot, lastComma);
    const after = text.length - at - 1;
    const separators = (text.match(/[.,]/g) ?? []).length;
    if (after === 3) {
      // "4.200" is four thousand two hundred in Spain and 4.2 nowhere a balance is printed with three decimals.
      ambiguous = separators === 1 && text[at] === ".";
    } else if (separators === 1) decimalAt = at;
    else return null; // "1,23,45": not an amount
  }
  const whole = (decimalAt >= 0 ? text.slice(0, decimalAt) : text).replace(/[.,]/g, "");
  const fraction = decimalAt >= 0 ? text.slice(decimalAt + 1) : "";
  if (!/^\d+$/.test(whole) || whole.length > 13 || (fraction && !/^\d{1,2}$/.test(fraction))) return null;
  return { minor: Number(whole) * 100 + Number(fraction.padEnd(2, "0")), decimals: fraction.length, ambiguous };
}

function yenOrYuan(allText: string): string {
  return /[぀-ヿ]/.test(allText) ? "JPY" : /[一-鿿]/.test(allText) ? "CNY" : "JPY";
}

function tokensIn(text: string, allText: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = text.slice(Math.max(0, start - 4), start);
    const after = text.slice(end, end + 6);
    const symbol = before.match(SYMBOL_BEFORE)?.[1];
    const suffix = after.match(SUFFIX)?.[1];
    const code = before.match(/\b([A-Z]{3})\s?$/)?.[1];
    if (/^\s?%/.test(after)) continue; // a rate, not money
    const parsed = parseNumber(match[2]);
    if (!parsed) continue;
    // A bare integer next to no currency is a count, a date part or an account number, not money.
    if (!symbol && !suffix && !code && parsed.decimals === 0 && !/[.,]/.test(match[2])) continue;
    if (/^\d{4}$/.test(match[2]) && /[•*·x×]\s?$|ending\s*(?:in)?\s*$|尾号\s*$|尾號\s*$/i.test(text.slice(0, start))) continue;
    let currency: string | null = null;
    const mark = symbol ?? suffix ?? code ?? null;
    if (mark) {
      const upper = mark.toUpperCase();
      currency = mark === "¥" || mark === "￥" ? yenOrYuan(allText) : mark === "$" ? null : SYMBOL_CODES[mark] ?? SYMBOL_CODES[upper] ?? (KNOWN_CURRENCIES.has(upper) ? upper : null);
    }
    const precision = currency !== null && parsed.decimals > 0 && parsed.minor % minorStep(currency) !== 0;
    tokens.push({ start, end, minor: parsed.minor, decimals: parsed.decimals, negative: Boolean(match[1] && (match[1].trim() !== "(" || match[3])), currency, ambiguous: parsed.ambiguous, precision });
  }
  return tokens;
}

const roleOf = (label: string): AmountRole | null => {
  const text = label.normalize("NFKC");
  if (!/\p{L}/u.test(text)) return null;
  return ROLES.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
};

// ---------------------------------------------------------------- identifiers

const MASKED = /(?:[•*·xX]{2,}\s?|ending\s*(?:in)?\s*|last\s*(?:four|4)\s*[:：]?\s*|尾号\s*|尾號\s*|末尾\s*|下4桁\s*[:：]?\s*|끝\s*자리\s*|terminada\s*en\s*|acabada\s*en\s*|\.{3}\s?)(\d{4})(?!\d)/gi;
const FULL_NUMBER = /(?<!\d)\d{4}(?:[\s-]?\d{4}){2,3}(?!\d)|(?<!\d)\d{10,19}(?!\d)/;

// ---------------------------------------------------------------- reading

export function readAccountScreenshot(input: string | readonly ScreenshotLine[]): AccountScreenshotReading {
  const lines: ScreenshotLine[] = (typeof input === "string" ? input.split(/\r?\n/).map((text): ScreenshotLine => ({ text, confidence: null })) : [...input])
    .map((line) => ({ text: line.text.normalize("NFKC").replace(/\s+/g, " ").trim(), confidence: line.confidence ?? null }));
  const allText = lines.map((line) => line.text).join("\n");
  const notes = new Set<ScreenshotReason>();

  // Identifiers: last four digits only. A full number on screen is dropped, and said so.
  const last4 = new Set<string>();
  for (const line of lines) for (const match of line.text.matchAll(MASKED)) last4.add(match[1]);
  for (const line of lines) {
    const full = line.text.match(FULL_NUMBER);
    if (full && !tokensIn(line.text, allText).some((token) => line.text.slice(token.start, token.end).includes(full[0]))) {
      last4.add(full[0].replace(/\D/g, "").slice(-4));
      notes.add("full_number_seen");
    }
  }
  if (last4.size > 1) notes.add("several_accounts");

  // Amounts, each with its label.
  const amounts: ScreenshotAmount[] = [];
  lines.forEach((line, index) => {
    const tokens = tokensIn(line.text, allText);
    tokens.forEach((token, position) => {
      const before = line.text.slice(position > 0 ? tokens[position - 1].end : 0, token.start);
      const after = line.text.slice(token.end, position + 1 < tokens.length ? tokens[position + 1].start : line.text.length);
      let label: string | null = null;
      let role: AmountRole | null = roleOf(before);
      if (role) label = before.trim();
      else if ((role = roleOf(after))) label = after.trim();
      else if (tokens.length === 1 && index > 0) {
        // Stacked layout: the label alone on the line above ("Available credit" / "$4,200.00").
        const above = lines[index - 1].text;
        if (tokensIn(above, allText).length === 0 && (role = roleOf(above))) label = above;
      }
      const check = new Check<ScreenshotReason>();
      if (!role) check.look("label_missing");
      if (token.ambiguous) check.look("decimal_ambiguous");
      if (token.precision) check.bad("precision");
      const confidence = line.confidence;
      if (typeof confidence === "number" && confidence < OCR_REVIEW_HINT) check.look("low_ocr_confidence");
      amounts.push({ role: role ?? "unknown", minor: token.minor, decimals: token.decimals, negative: token.negative, currency: token.currency, label, line: index, check: check.done() });
    });
  });

  // The kind of account: words on screen first, then what the figures imply.
  let kind: ScreenshotAccountKind = KIND_WORDS.find(([, pattern]) => pattern.test(allText))?.[0] ?? "unknown";
  if (kind === "unknown" && amounts.some((amount) => amount.role === "credit_limit" || amount.role === "available_credit" || amount.role === "minimum_payment")) kind = "credit_card";
  if (kind === "unknown" && amounts.some((amount) => amount.role === "market_value")) kind = "investment";
  // On a card or a loan, "available" is available credit, never money the person has.
  if (kind === "credit_card" || kind === "loan") for (const amount of amounts) if (amount.role === "available_balance") amount.role = "available_credit";

  return { kind, identifiers: [...last4].map((digits) => ({ last4: digits, masked: `•••• ${digits}` })), amounts, balance: chooseBalance(kind, amounts, notes), notes: [...notes] };
}

/** Roles that are never an account's balance, whatever the account. */
export const NEVER_BALANCE: ReadonlySet<AmountRole> = new Set(["credit_limit", "available_credit", "minimum_payment", "pending", "unknown"]);

function chooseBalance(kind: ScreenshotAccountKind, amounts: readonly ScreenshotAmount[], notes: Set<ScreenshotReason>): ScreenshotBalance | null {
  if (notes.has("several_accounts")) return null; // a combined overview: no figure can be tied to one account
  const of = (role: AmountRole) => amounts.filter((amount) => amount.role === role && amount.check.status !== "invalid");
  const order: AmountRole[] = kind === "credit_card" || kind === "loan" ? ["outstanding_debt", "current_balance", "statement_balance"]
    : kind === "investment" ? ["market_value", "current_balance"]
      : kind === "deposit" ? ["current_balance", "available_balance"]
        : ["current_balance", "outstanding_debt", "market_value"];
  for (const role of order) {
    const found = of(role);
    if (found.length === 0) continue;
    const [first] = found;
    const check = new Check<ScreenshotReason>();
    for (const reason of first.check.reasons) check.look(reason);
    if (new Set(found.map((amount) => amount.minor)).size > 1) check.look("conflicting_amounts");
    if (role === "statement_balance") check.look("statement_not_current");
    if (role === "available_balance") check.look("available_not_current");
    if (kind === "unknown") check.look("kind_unknown");
    const owed = kind === "credit_card" || kind === "loan" || role === "outstanding_debt";
    if (kind === "credit_card") {
      // The screen's own arithmetic: balance + available credit = limit, when all three are shown.
      const limit = of("credit_limit")[0];
      const available = of("available_credit")[0];
      if (limit && first.minor === limit.minor) check.look("balance_equals_limit");
      if (limit && available && first.minor + available.minor !== limit.minor && of("pending").length === 0) check.look("limit_mismatch");
    }
    return { role, minor: first.minor, decimals: first.decimals, owed, currency: first.currency, check: check.done() };
  }
  return null;
}

/** Roles that are a balance, but not today's: proposed only where the review can say so. */
const NOT_CURRENT: ReadonlySet<AmountRole> = new Set(["statement_balance", "available_balance"]);

/**
 * The proposed balance as the screen printed it ("800.00", "9000"), or "" when none. Never a limit or
 * available credit. `currentOnly` also leaves out a statement balance or an available balance, for
 * review forms that cannot show why such a figure needs a look.
 */
export function screenshotBalanceText(reading: AccountScreenshotReading, options: { currentOnly?: boolean } = {}): string {
  const balance = reading.balance;
  if (!balance || NEVER_BALANCE.has(balance.role) || (options.currentOnly && NOT_CURRENT.has(balance.role))) return "";
  const whole = String(Math.floor(balance.minor / 100));
  if (balance.decimals === 0 && balance.minor % 100 === 0) return whole;
  const cents = String(balance.minor % 100).padStart(2, "0");
  return `${whole}.${balance.decimals === 1 ? cents[0] : cents}`;
}
