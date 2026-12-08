// Sanitizer for statement descriptions that come from real data. Pure, local, no I/O.
// It removes what identifies a person or an account and keeps what is being evaluated: merchant names and
// descriptor words. It is a safety net applied to every row before anything is scored or written; it is not a
// guarantee, so row-level output still stays outside the repository (guard.ts).
//
// Two renderings of the same redaction:
//  - "tag":     readable placeholders ([PHONE], [NAME]) for the private row-level output.
//  - "neutral": placeholders that cost the classifier nothing (digits become zeros, names and emails vanish),
//               so the engine is not scored on the word "NAME" or "NUM". This is what the engine sees.

export type Redaction = "email" | "phone" | "card" | "account" | "number" | "reference" | "name";
export type RedactionCounts = Partial<Record<Redaction, number>>;
export interface Sanitized { tagged: string; neutral: string; counts: RedactionCounts }

const TAGS: Record<Redaction, string> = { email: "[EMAIL]", phone: "[PHONE]", card: "[CARD]", account: "[ACCT]", number: "[NUM]", reference: "[REF]", name: "[NAME]" };

const NEUTRAL_EMPTY = new Set<Redaction>(["email", "name", "phone"]);

interface Hit { start: number; end: number; kind: Redaction; keep?: string }

const HAN = "\\u3400-\\u9fff";

// Words after "to/from" in a transfer that are not people.
const NOT_A_NAME = new Set([
  "savings", "checking", "account", "acct", "card", "credit", "debit", "loan", "brokerage", "investment", "ira", "roth", "401k", "mortgage", "rent", "bank", "chase",
  "wells", "fargo", "citi", "amex", "paypal", "venmo", "zelle", "cash", "app", "wire", "ach", "transfer", "payment", "pmt", "deposit", "withdrawal", "fee", "refund",
  "external", "internal", "online", "mobile", "ref", "conf", "confirmation", "memo", "for", "id", "the", "my", "your", "self", "own", "joint", "business", "payroll",
  "to", "from", "a", "an", "and", "of", "in", "on", "at", "by", "with", "sent", "received", "money", "tax", "irs", "insurance", "utilities", "landlord", "fidelity", "vanguard", "schwab", "robinhood", "coinbase", "capital", "one", "bofa", "td", "usaa", "sofi", "ally",
]);
const CN_NOT_A_NAME = /^(尾号|备注|手续费|还款|余额宝|银行卡|信用卡|储蓄卡|借记卡|基金|理财|零钱|零钱通|花呗|白条|商家|平台|本人|自己|账户|银行|支付宝|微信|财付通|京东|淘宝|美团|拼多多)/;

// A Latin word that looks like part of a personal name: capitalised or all caps letters, with . ' - allowed.
const NAME_WORD = "[A-Z][A-Za-z'’.\\-]{1,24}";
const NAME_RUN = `${NAME_WORD}(?: ${NAME_WORD}){0,3}`;

function add(hits: Hit[], re: RegExp, text: string, kind: Redaction, pick?: (m: RegExpExecArray) => { start: number; end: number; keep?: string } | null) {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === "") { re.lastIndex++; continue; }
    const span = pick ? pick(m) : { start: m.index, end: m.index + m[0].length };
    if (span) hits.push({ ...span, kind });
  }
}

const digitCount = (value: string) => (value.match(/\d/g) ?? []).length;
const cardLike = (value: string) => { const n = digitCount(value); return n >= 13 && n <= 19; };

/** Luhn is deliberately not required: a mistyped or truncated card number is still a card number. */
export function sanitize(input: string): Sanitized {
  const text = input.normalize("NFKC");
  const hits: Hit[] = [];

  // 1. Emails.
  add(hits, /[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+/g, text, "email");

  // 2. Account / card numbers named by their label (English and Chinese). "ending in 1234" and 尾号1234 are
  //    already last-4 only and stay.
  add(hits, /\b(?:acct|account|a\/c|acc|routing|iban)(?:\s*(?:no|num|number|#))?\s*[:#]?\s*(\d[\d \-]{5,}\d)/gi, text, "account", (m) => {
    const start = m.index + m[0].length - m[1].length;
    return { start, end: m.index + m[0].length };
  });
  add(hits, /(?:账号|账户|帐号|帐户|卡号|银行卡号)[:：]?\s*(\d[\d \-]{5,}\d)/g, text, "account", (m) => ({ start: m.index + m[0].length - m[1].length, end: m.index + m[0].length }));

  // 3. Personal names in person-to-person lines.
  add(hits, new RegExp(`\\b(?:zelle(?: payment| pmt)?(?: to| from)?|venmo(?: payment| cashout)?(?: to| from)?|cash app(?: payment)?(?: to| from)?|send(?:ing)? money to|sent money to|payment (?:to|from)|p2p(?: to| from)?|paypal inst xfer(?: to| from)?|transfer (?:to|from)|xfer (?:to|from)|wire (?:to|from)|deposit from|ach (?:credit|debit) from|from|to)[ :*]+(${NAME_RUN})`, "gi"), text, "name", (m) => {
    // Only a lead-in that names a P2P channel or a transfer may take a bare "to"/"from"; otherwise "FROM" in free text would eat words.
    const lead = m[0].slice(0, m[0].length - m[1].length).trim().toLowerCase();
    if (/^(?:from|to)$/.test(lead)) return null;
    const words = m[1].split(" ");
    // Keep leading non-name words ("TO SAVINGS ACCOUNT"): a transfer to your own account is not a person.
    let first = 0;
    while (first < words.length && NOT_A_NAME.has(words[first].toLowerCase().replace(/[^a-z0-9]/g, ""))) first++;
    if (first === words.length) return null;
    let last = words.length;
    while (last > first && NOT_A_NAME.has(words[last - 1].toLowerCase().replace(/[^a-z0-9]/g, ""))) last--;
    const before = words.slice(0, first).join(" ");
    const startOffset = m[0].length - m[1].length + (before ? before.length + 1 : 0);
    const kept = words.slice(first, last).join(" ");
    return { start: m.index + startOffset, end: m.index + startOffset + kept.length };
  });
  add(hits, new RegExp(`(?:转账给|转账至|转账-|转给|收款人[:：]?|付款人[:：]?|收款方[:：]?|付款方[:：]?|红包给|红包-|转账收款-|二维码收款-|扫码付款-)([${HAN}]{2,4})`, "g"), text, "name", (m) =>
    CN_NOT_A_NAME.test(m[1]) ? null : { start: m.index + m[0].length - m[1].length, end: m.index + m[0].length });
  // Title forms: 张先生, 李女士 (family name plus honorific), also Latin "MR JOHN SMITH".
  add(hits, new RegExp(`[${HAN}]{1,3}(?:先生|女士|小姐)`, "g"), text, "name");
  add(hits, new RegExp(`\\b(?:mr|mrs|ms|miss|dr)\\.? (${NAME_RUN})`, "gi"), text, "name", (m) => ({ start: m.index + m[0].length - m[1].length, end: m.index + m[0].length }));

  // 4. Reference identifiers: a label followed by a code, and bare mixed letter/digit codes.
  add(hits, /\b(?:ref(?:erence)?|conf(?:irmation)?|trace|trn|txn|trans(?:action)?|auth|authorization|order|invoice|inv|receipt|check|chk|id)\s*(?:no|num|number|#)?\s*[:#.]?\s*([A-Za-z0-9\-]{5,})/gi, text, "reference", (m) => {
    const code = m[1];
    // "check 1234" is a check number only when it has a digit; "order online" is not a reference.
    if (!/\d/.test(code)) return null;
    return { start: m.index + m[0].length - code.length, end: m.index + m[0].length };
  });
  add(hits, /(?:单号|流水号|订单号|参考号|交易号|凭证号|授权码|编号)[:：#]?\s*([A-Za-z0-9\-]{5,})/g, text, "reference", (m) => ({ start: m.index + m[0].length - m[1].length, end: m.index + m[0].length }));
  // Processor suffix: "AMZN MKTP US*2K4XY7ZQ0", "SQ *SHOP 4F7A9C2B"; a long token with letters and digits.
  add(hits, /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{8,}(?![A-Za-z0-9])/g, text, "reference", (m) => (digitCount(m[0]) >= 3 ? { start: m.index, end: m.index + m[0].length } : null));

  // 5. Card numbers: masked ones keep their last 4, full ones go entirely.
  add(hits, /(?:[*xX•●#]{2,}[ \-]?)+(\d{4})(?!\d)/g, text, "card", (m) => ({ start: m.index, end: m.index + m[0].length, keep: m[1] }));
  add(hits, /(?<![\d+])\d(?:[ \-]?\d){12,18}(?!\d)/g, text, "card", (m) => (cardLike(m[0]) ? { start: m.index, end: m.index + m[0].length } : null));

  // 6. Phone numbers: international or national forms with separators, and mainland China mobiles.
  add(hits, /(?<![\d])(?:\+\d{1,3}[ .\-]?)?(?:\(\d{2,4}\)[ .\-]?|\d{2,4}[ .\-])\d{3,4}[ .\-]\d{3,4}(?:[ .\-]\d{1,4})?(?!\d)/g, text, "phone", (m) => {
    const n = digitCount(m[0]);
    return n >= 9 && n <= 15 ? { start: m.index, end: m.index + m[0].length } : null;
  });
  add(hits, /(?<![\d])(?:\+?86[ \-]?)?1[3-9]\d{9}(?!\d)/g, text, "phone");
  add(hits, /(?<![\d])\+\d{9,14}(?!\d)/g, text, "phone");

  // 7. Any remaining long digit run (store, terminal, account fragments).
  add(hits, /\d{6,}/g, text, "number");

  return render(text, hits);
}

function render(text: string, hits: Hit[]): Sanitized {
  // Earlier-registered kinds win on overlap; among equals the longer span wins.
  const priority: Redaction[] = ["email", "account", "name", "reference", "card", "phone", "number"];
  const ordered = [...hits].sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind) || (b.end - b.start) - (a.end - a.start));
  const taken: Hit[] = [];
  for (const hit of ordered) if (!taken.some((other) => hit.start < other.end && other.start < hit.end)) taken.push(hit);
  taken.sort((a, b) => a.start - b.start);
  let tagged = "", neutral = "", cursor = 0;
  const counts: RedactionCounts = {};
  for (const hit of taken) {
    const original = text.slice(hit.start, hit.end);
    const tail = hit.keep ? ` ...${hit.keep}` : "";
    tagged += text.slice(cursor, hit.start) + (hit.keep ? `[CARD${tail}]` : TAGS[hit.kind]);
    neutral += text.slice(cursor, hit.start) + (hit.keep ? hit.keep : NEUTRAL_EMPTY.has(hit.kind) ? "" : original.replace(/[A-Za-z0-9]/g, "0").replace(/[^0]/g, ""));
    counts[hit.kind] = (counts[hit.kind] ?? 0) + 1;
    cursor = hit.end;
  }
  tagged += text.slice(cursor);
  neutral += text.slice(cursor);
  return { tagged: tagged.replace(/\s+/g, " ").trim(), neutral: neutral.replace(/\s+/g, " ").trim(), counts };
}

/** True when the text still contains something the sanitizer is meant to remove (used as a paranoid output check). */
export function looksSensitive(text: string): boolean {
  const out = sanitize(text);
  return out.tagged !== text.normalize("NFKC").replace(/\s+/g, " ").trim() && Object.keys(out.counts).length > 0;
}
