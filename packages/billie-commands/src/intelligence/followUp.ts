// Follow-ups on a preview that is still open, for clients that keep the conversation locally (the Accounts assistant
// on desktop and web). Same rules as the server's Conversation::Resolver rule 1 "pending edit"
// (app/services/billie_command/conversation/resolver.rb) for the command bar.
//
//   "可用额度改成10万" / "available credit is actually 100000"   → edit one field of the one operation it can mean
//   "不要美元卡" / "remove the USD card"                          → deselect it (its dependents follow)
//   "再加一张工商银行储蓄卡" / "also add a Chase savings account"  → append the described accounts
//
// Deterministic (BAIE System 1). Nothing is saved here: the edited plan goes back to the same editable preview.
import { editField, fromMinor, setSelected, toMinor, validatePlan, type ActionPlan, type Operation } from "./actionLanguage";
import { describeAccounts, normalizeText, type DescribeOptions } from "./accountDescription";

export const FOLLOW_UP_ADD = /再|还有|還有|另外|也有|也加|加一|多一|\b(?:add|also|another|plus)\b/i;
export const FOLLOW_UP_REMOVE = /不要|去掉|删掉|刪掉|删除|移除|拿掉|\b(?:remove|drop|without|exclude|delete)\b/i;
export const FOLLOW_UP_CHANGE = /改成|改为|改為|设为|設為|应该是|應該是|变成|變成|更正为|其实是|其實是|\b(?:change|set|update|make|should\s+be|is\s+actually|actually)\b/i;

const FIELD_WORDS: Array<[RegExp, string]> = [
  [/可用额度|可用額度|可用|available/i, "available_credit"], [/总额度|總額度|信用额度|额度|額度|credit\s+limit|limit/i, "credit_limit"],
  [/欠款|欠|owed?|outstanding/i, "outstanding_balance"], [/余额|餘額|balance/i, "balance"],
];
const CURRENCY_WORDS: Array<[RegExp, string]> = [
  [/人民币|人民幣|rmb|cny/i, "CNY"], [/美元|美金|usd|dollar/i, "USD"], [/港币|港幣|港元|hkd/i, "HKD"], [/欧元|歐元|eur|euro/i, "EUR"],
  [/英镑|英鎊|gbp|pound/i, "GBP"], [/日元|日圓|jpy|yen/i, "JPY"],
];

export type FollowUpRule = "add" | "remove" | "change";

/** The edit the sentence asks for would make the plan invalid (e.g. available credit above the limit). */
export class FollowUpRejected extends Error {
  constructor(readonly codes: string[]) { super(`follow-up rejected: ${codes.join(", ")}`); }
}

export interface FollowUp { plan: ActionPlan; rule: FollowUpRule }

const SAVINGS = /储蓄|儲蓄|savings/i;
const CREDIT = /信用卡|credit/i;

function amountIn(text: string): string | null {
  const match = normalizeText(text).match(/(\d+(?:\.\d{1,2})?)\s*(万|萬|k|K)?/);
  if (!match) return null;
  let minor = toMinor(match[1]);
  if (minor === null) return null;
  if (match[2] === "万" || match[2] === "萬") minor *= 10_000n;
  if (match[2] === "k" || match[2] === "K") minor *= 1000n;
  return fromMinor(minor);
}

const refNumber = (ref: string) => Number(ref.replace(/\D/g, "")) || 0;

/** New operations get refs after the existing ones; their own references move with them. */
function append(plan: ActionPlan, added: Operation[]): ActionPlan {
  const offset = Math.max(0, ...plan.operations.map((op) => refNumber(op.ref)));
  const remap = new Map(added.map((op) => [op.ref, `op${refNumber(op.ref) + offset}`]));
  const moved = added.map((op) => ({
    ...op, ref: remap.get(op.ref)!, dependsOn: op.dependsOn.map((r) => remap.get(r) ?? r),
    relationships: op.relationships.map((rel) => ({ ...rel, target: remap.get(rel.target) ?? rel.target })),
  }));
  return { ...plan, operations: [...plan.operations, ...moved] };
}

/** The one operation a sentence can mean: the only candidate, or the one its account words name. */
function only(candidates: Operation[], text: string): Operation | null {
  if (candidates.length === 1) return candidates[0];
  const named = candidates.filter((op) => (SAVINGS.test(text) && op.fields.account_type?.value === "savings") || (CREDIT.test(text) && op.entity === "credit_facility"));
  return named.length === 1 ? named[0] : null;
}

function remove(plan: ActionPlan, text: string): ActionPlan | null {
  const currency = CURRENCY_WORDS.find(([re]) => re.test(text))?.[1] ?? null;
  const targets = plan.operations.filter((op) => {
    if (!op.selected) return false;
    if (currency && op.entity === "payment_instrument") return op.fields.currency?.value === currency;
    if (SAVINGS.test(text)) return op.entity === "account" && op.fields.account_type?.value === "savings";
    if (CREDIT.test(text) && !currency) return op.entity === "credit_facility";
    return false;
  });
  return targets.length === 1 ? setSelected(plan, targets[0].ref, false) : null;
}

function change(plan: ActionPlan, text: string): ActionPlan | null {
  const name = FIELD_WORDS.find(([re]) => re.test(text))?.[1];
  const amount = amountIn(text);
  if (!name || !amount) return null;
  const target = only(plan.operations.filter((op) => op.selected && op.fields[name] && op.fields[name].editable !== false), text);
  if (!target) return null;
  const edited = editField(plan, target.ref, name, amount);
  const issues = validatePlan(edited).filter((issue) => issue.ref === target.ref);
  if (issues.length) throw new FollowUpRejected(issues.map((issue) => issue.code));
  return edited;
}

/** The edited plan for a follow-up on an open account preview, or null when the sentence is not one. An edit the
 * plan rejects (e.g. available credit above the limit) throws, so the caller tells the person instead of guessing. */
export function followUp(text: string, plan: ActionPlan, options: DescribeOptions): FollowUp | null {
  if (FOLLOW_UP_ADD.test(text)) {
    const added = describeAccounts(text, options).operations;
    if (added.length) return { plan: append(plan, added), rule: "add" };
  }
  if (FOLLOW_UP_REMOVE.test(text)) {
    const edited = remove(plan, text);
    return edited ? { plan: edited, rule: "remove" } : null;
  }
  if (FOLLOW_UP_CHANGE.test(text) || /(?:是|is)\s*[$¥￥]?\s*\d/.test(text)) {
    const edited = change(plan, text);
    return edited ? { plan: edited, rule: "change" } : null;
  }
  return null;
}
