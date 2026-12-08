// Layer L4 selection policy, ported from app/services/finance/nlp/escalation.rb (ADR-008). Pure. The shared fixture
// packages/finance-core/fixtures/nlp-l4/l4-escalation-cases.json is replayed here and by
// test/services/finance/nlp/escalation_parity_test.rb, so the two stay equal.
import { detectLanguage } from "../../packages/finance-core/src/nlp/language";

/** The engine's reading: a `Classification` (or the Hash Ruby's Categorizer#nlp_reading returns), the fields used here. */
export interface Reading {
  key?: string | null;
  suggestion?: string | null;
  candidates?: string[];
  band?: string | null;
  method?: string | null;
  semantic?: string | null;
  decided?: boolean;
  reasons?: string[];
  normalized?: { instructionText?: boolean; folded?: string };
}

export const ESCALATE = ["conflicting_evidence", "ambiguous_merchant", "approximate_merchant", "low_confidence", "unknown_international_merchant", "unknown_merchant", "unrecognized"] as const;
export const NEVER = ["engine_unavailable", "deterministic", "decided", "accounting_movement", "user_locked", "instruction_text", "money_in_unresolved", "no_safe_text"] as const;
export const RESTRICTING: readonly string[] = ["conflicting_evidence", "ambiguous_merchant", "approximate_merchant", "low_confidence"];
export type Reason = (typeof ESCALATE)[number] | (typeof NEVER)[number];
export interface Decision { escalate: boolean; reason: Reason; candidates: readonly string[] }

const UNCATEGORIZED = "Uncategorized";
const never = (reason: Reason): Decision => ({ escalate: false, reason, candidates: [] });

/** Same as Escalation.international?: unknown business written in a script other than Latin. */
function international(reading: Reading): boolean {
  const text = reading.normalized?.folded ?? "";
  if (!text) return false;
  const script = detectLanguage(text).script;
  return script !== "latin" && script !== "none";
}

/** category: what the deterministic categorizer returned (null or "Uncategorized" when it left the line open). */
export function decide(input: { reading: Reading | null; category: string | null; locked?: boolean; safeText?: boolean }): Decision {
  const { reading, category, locked = false, safeText = true } = input;
  if (locked) return never("user_locked");
  if (!reading || typeof reading !== "object") return never("engine_unavailable");
  if (category && category !== UNCATEGORIZED) return never("deterministic");
  if (reading.key) return never("deterministic");
  if (reading.decided) return never("decided");
  if (reading.method === "semantic" || reading.semantic) return never("accounting_movement");
  const reasons = reading.reasons ?? [];
  if (reading.normalized?.instructionText || reasons.includes("instruction_text_ignored")) return never("instruction_text");
  if (reasons.includes("money_in_without_refund_wording")) return never("money_in_unresolved");
  if (!safeText || reasons.includes("empty_description")) return never("no_safe_text");

  const candidates = [...new Set([reading.suggestion, ...(reading.candidates ?? [])].filter((key): key is string => !!key).map(String))];
  let reason: Reason;
  if (reasons.includes("conflicting_terms")) reason = "conflicting_evidence";
  else if (reasons.includes("ambiguous_merchant")) reason = "ambiguous_merchant";
  else if (reasons.includes("approximate_merchant_name")) reason = "approximate_merchant";
  else if (reading.suggestion || reasons.includes("weak_term_only") || reading.band === "low") reason = "low_confidence";
  else if (reasons.includes("unknown_merchant")) reason = international(reading) ? "unknown_international_merchant" : "unknown_merchant";
  else reason = "unrecognized";
  return { escalate: true, reason, candidates: RESTRICTING.includes(reason) ? candidates : [] };
}

/** Port of AiCategorizer.clean_text's "is anything left" test (credential check omitted: synthetic corpus). */
export function hasSafeText(description: string): boolean {
  const text = description.replace(/\S*@\S+/g, " ").replace(/[#*]?\d[\d\-/.:]*/g, " ").replace(/[^\p{L}\p{N}&'.\- ]/gu, " ").replace(/ +/g, " ").trim().slice(0, 80).trim();
  return /\p{L}{2,}/u.test(text);
}
