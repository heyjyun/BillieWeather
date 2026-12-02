// The unified Intent Router (BAIE System 1, deterministic layer). Every natural-language request passes
// through it first. It decides whether the person wants information (ANSWER), a change (ACTION), both
// (HYBRID) or must be asked (CLARIFICATION), using the text, the entry point's purpose and the page.
//
// Precedence: what the person explicitly says beats context. An explicit question ("我有哪些信用卡？",
// "how much do I owe?") is an ANSWER even inside the account-creation interface; a declarative account
// description inside that interface is an ACTION (account.create_batch), never a liabilities query.
// Only when the text gives no explicit signal does the entry point's purpose decide.
//
// The Rails port is app/services/billie_command/intelligence/intent_router.rb; both are pinned by
// fixtures/nl-intelligence-cases.json. No model call happens here; when the router cannot decide with
// confidence the caller may escalate to System 2.
import { describeAccounts, normalizeText, type DescribeOptions } from "./accountDescription";
import type { IntentKind } from "./actionLanguage";

/** The purpose of the entry point the text was typed into. */
export type Entry = "accounts" | "command_bar" | "ask_billie";

export interface RouteContext extends Partial<DescribeOptions> { entry: Entry; page?: string | null }

export type ClauseKind = "question" | "action" | "description" | "other";
export interface Clause { text: string; kind: ClauseKind }

export interface Route {
  kind: IntentKind;
  /** The operation an ACTION (or the action part of a HYBRID) maps to, when the router knows it. */
  operation: string | null;
  confidence: number;
  reasons: string[];
  clauses: Clause[];
}

// "不知道欠多少" / "don't know how much I owe" express uncertainty, not a question.
const UNCERTAINTY = /(?:不知道|不清楚|不确定|不確定|说不清|說不清|搞不清)[^，,。.;；!?？！]{0,12}|(?:don'?t|do\s+not|not\s+sure|no\s+idea)\s+(?:know\s+)?[^,.;!?]{0,30}/gi;
const QUESTION = /[?？]|吗|嗎|多少|几[个張张笔次天月年]?|幾|什么|什麼|哪些|哪个|哪個|哪里|如何|怎么样|怎麼樣|是否|有没有|有沒有|是不是|会不会|會不會|\b(?:how\s+(?:much|many)|what|which|when|where|why|show(?:\s+me)?|list|do\s+i|did\s+i|am\s+i|are\s+there|is\s+there|is\s+my|are\s+my|can\s+i\s+afford)\b|查询|查詢|查看|查一下|看看|显示|顯示|列出|统计|統計|对比|對比|比较|比較/i;
const ACTION = /添加|新增|新建|创建|創建|建立|开设|開設|加一个|加一個|加个|帮我[加建记設设改删]|幫我[加建記設改刪]|记一笔|記一筆|记账|記帳|设为|設為|设置|設置|调整|調整|减少|減少|降低|增加|提高|删除|刪除|删掉|刪掉|改成|改为|改為|归类|歸類|重命名|归档|歸檔|\b(?:add|create|open\s+a|set\s+up|record|log|reduce|increase|lower|raise|cut|set|change|update|delete|remove|rename|archive|move|categori[sz]e)\b/i;
const POSSESSION = /(?:我|我们|我們)?(?:还|還)?有\s*(?:[一两二三四五六七八九几兩幾\d]\s*[个張张個只份])?[^，,。.;；]{0,10}(?:卡|账户|帳戶|帐户|存折|贷款|貸款|房贷|房貸)|\b(?:i|we)\s+(?:also\s+)?(?:have|hold|own|got)\s+(?:a|an|one|two|three|\d+|my)?\b[^,.;]{0,40}\b(?:account|card|loan|mortgage)s?\b|\bmy\b[^,.;]{0,30}\b(?:account|card)\b[^,.;]{0,20}\b(?:balance|limit)\b|(?:余额|餘額|额度|額度|balance|credit\s+limit)\s*(?:是|为|為|有|:|：|is|of)\s*[$¥￥]?\s*\d/i;

const SPLIT = /(?<=[。？?！!；;\n])|(?<=[.])\s+/;

function classify(clause: string): ClauseKind {
  const text = clause.replace(UNCERTAINTY, " ");
  if (ACTION.test(text) && !/^\s*(?:how|what|which|多少|什么)/i.test(text)) return "action";
  if (QUESTION.test(text)) return "question";
  if (POSSESSION.test(text)) return "description";
  return "other";
}

/** Splits the text into sentences; a sentence keeps its own question mark. */
export function clausesOf(input: string): Clause[] {
  return normalizeText(input).split(SPLIT).map((t) => t.trim()).filter(Boolean).map((text) => ({ text, kind: classify(text) }));
}

const ACCOUNT_WORD = /信用卡|储蓄卡|儲蓄卡|借记卡|借記卡|账户|帳戶|存折|贷款|貸款|credit\s*card|savings|checking|account|loan/i;

export function routeIntent(input: string, context: RouteContext): Route {
  const clauses = clausesOf(input);
  const kinds = new Set(clauses.map((c) => c.kind));
  const description = describeAccounts(input, { bookCurrency: context.bookCurrency ?? "USD", locale: context.locale ?? "en", today: context.today ?? "1970-01-01", typeNames: context.typeNames });
  const describes = description.describes && (kinds.has("description") || (context.entry === "accounts" && !kinds.has("question")));
  const reasons: string[] = [];
  const wantsAnswer = kinds.has("question");
  const wantsChange = kinds.has("action") || describes;
  if (describes) reasons.push("account_description");
  if (kinds.has("action")) reasons.push("imperative");
  if (wantsAnswer) reasons.push("explicit_question");

  if (wantsAnswer && wantsChange) {
    // A question and a change in SEPARATE sentences: answer, then propose. In one sentence the explicit
    // question wins ("我有哪些信用卡？" inside the creation interface is a question).
    const separate = clauses.some((c) => c.kind === "question") && clauses.some((c) => c.kind === "action" || c.kind === "description");
    if (separate) return { kind: "HYBRID", operation: describes ? "account.create_batch" : null, confidence: 0.85, reasons: [...reasons, "separate_clauses"], clauses };
    return { kind: "ANSWER", operation: null, confidence: 0.8, reasons, clauses };
  }
  if (wantsAnswer) return { kind: "ANSWER", operation: null, confidence: 0.9, reasons, clauses };
  if (describes) {
    // Outside the account interface a bare description without any amount could also be a question about existing accounts.
    const confident = context.entry === "accounts" || description.operations.some((op) => Object.values(op.fields).some((f) => f.state === "stated" && /^\d/.test(f.value ?? ""))) || description.operations.length > 1;
    if (!confident) return { kind: "CLARIFICATION", operation: "account.create_batch", confidence: 0.5, reasons: [...reasons, "bare_description"], clauses };
    return { kind: "ACTION", operation: "account.create_batch", confidence: context.entry === "accounts" ? 0.95 : 0.85, reasons: [...reasons, `entry:${context.entry}`], clauses };
  }
  if (kinds.has("action")) return { kind: "ACTION", operation: null, confidence: 0.7, reasons, clauses };
  // No explicit signal. Inside the account interface an account word alone is ambiguous: ask, don't guess.
  if (context.entry === "accounts" && ACCOUNT_WORD.test(input)) return { kind: "CLARIFICATION", operation: null, confidence: 0.4, reasons: ["no_signal", "account_word"], clauses };
  return { kind: "ANSWER", operation: null, confidence: 0.3, reasons: ["no_signal"], clauses };
}
