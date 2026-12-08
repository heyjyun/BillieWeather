// L4 with a MOCKED model (ADR-008 follow-up E4). No network, no paid call, no real data: every figure produced here
// is a simulation over the synthetic corpus and says nothing about a live model. The mocks answer from the gold label,
// so they bound what a model could do; they do not predict it.
import { flatDefaultCategories } from "../../packages/finance-core/src/taxonomy";
import { decide, hasSafeText, ESCALATE, type Decision, type Reading } from "./l4";
import { outcome, type BenchCase, type Prediction } from "./metrics";

export type MockKind = "oracle" | "s1sim" | "noisy" | "adversarial" | "adversarial-inside";
export interface MockOptions { answerRate: number; errorRate: number }
export type Rejection = "abstained" | "not_allowed" | "income_for_money_out" | "outside_candidates";

/** FNV-1a (32 bit) of a string, as a number in [0, 1): the mock's only source of randomness (seeded by case id). */
export function fnv(text: string): number {
  let hash = 0x811c9dc5;
  for (const char of text) for (const byte of new TextEncoder().encode(char)) { hash ^= byte; hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash / 2 ** 32;
}

const ALL = flatDefaultCategories;
const kindOfKey = (key: string) => ALL.find((entry) => entry.key === key)?.kind;
/** Answers a model may give: every default category except transfers (AiCategorizer offered_paths). */
const ALLOWED: string[] = ALL.filter((entry) => entry.kind !== "transfer").map((entry) => entry.key);
const ALLOWED_SET = new Set(ALLOWED);
const isIncome = (key: string) => kindOfKey(key) === "income";
const inSubtree = (key: string, root: string) => key === root || key.startsWith(`${root}.`);

/** Candidate keys the engine offered, minus transfers; empty means the answer is unrestricted (Ruby candidate_names). */
const restriction = (candidates: readonly string[]) => candidates.filter((key) => ALLOWED_SET.has(key));

/** L4Adapter.validate, on keys: returns the accepted key or the rejection reason. */
export function validate(answer: string | null, direction: "in" | "out", candidates: readonly string[]): { accepted: string } | { rejected: Rejection } {
  if (answer === null) return { rejected: "abstained" };
  if (!ALLOWED_SET.has(answer)) return { rejected: "not_allowed" };
  if (isIncome(answer) && direction !== "in") return { rejected: "income_for_money_out" };
  const bound = restriction(candidates);
  if (bound.length && !bound.some((root) => inSubtree(answer, root))) return { rejected: "outside_candidates" };
  return { accepted: answer };
}

/** A wrong category: the first allowed key that is neither gold nor accepted (within the candidates when asked and one exists). */
function wrongKey(item: BenchCase, direction: "in" | "out", candidates: readonly string[], within: boolean): string {
  const bad = new Set([item.expect.key, ...item.expect.accept]);
  const ok = (key: string) => !bad.has(key) && (direction === "in" || !isIncome(key));
  const bound = restriction(candidates);
  if (within && bound.length) {
    const inside = ALLOWED.find((key) => ok(key) && bound.some((root) => inSubtree(key, root)));
    if (inside) return inside;
  }
  return ALLOWED.find(ok)!;
}

/** What the mocked model answers for one escalated case: a default-category key, or null to abstain. */
export function mockAnswer(kind: MockKind, item: BenchCase, direction: "in" | "out", decision: Decision, options: MockOptions): string | null {
  const gold = item.expect.key;
  const draw = fnv(`${item.id}:${kind}`);
  switch (kind) {
    case "oracle": return gold;
    case "s1sim": return draw < options.answerRate ? gold : null;
    case "noisy": return draw < options.errorRate ? wrongKey(item, direction, decision.candidates, true) : gold;
    case "adversarial": return wrongKey(item, direction, decision.candidates, false);
    case "adversarial-inside": return wrongKey(item, direction, decision.candidates, true);
  }
}

export interface L4Trace {
  decision: Decision;
  /** v2 (the shipped hybrid) left the line open and L4 chose to send it. */
  escalated: boolean;
  /** v2 left the line Uncategorized (whether or not L4 sent it). */
  open: boolean;
  answer: string | null;
  accepted: string | null;
  rejection: Rejection | null;
  /** The text, direction and candidate set a request would carry (for the distinct-merchant count). */
  requestKey: string | null;
  /** A never-escalate invariant broken by an escalated line (must be empty). */
  violation: string | null;
}

/** What the wrapped system (the hybrid) did: its prediction, its engine reading and the category it filed. */
export interface Base { prediction: Prediction; reading: Reading | null; category: string | null }

export function runL4(kind: MockKind, item: BenchCase, base: Base, options: MockOptions): L4Trace {
  const direction = item.amountMinor > 0 ? "in" : "out";
  const none = (decision: Decision, open: boolean): L4Trace => ({ decision, escalated: false, open, answer: null, accepted: null, rejection: null, requestKey: null, violation: null });
  if (base.prediction.key !== null) return none({ escalate: false, reason: "deterministic", candidates: [] }, false);
  const decision = decide({ reading: base.reading, category: base.category, safeText: hasSafeText(item.description) });
  if (!decision.escalate) return none(decision, true);
  const reading = base.reading!;
  // Independent of decide(): the lines L4 must never see.
  const violation = reading.decided ? "decided" : reading.method === "semantic" || reading.semantic ? "accounting_movement"
    : reading.normalized?.instructionText ? "instruction_text" : reading.reasons?.includes("money_in_without_refund_wording") ? "money_in_unresolved" : null;
  const answer = mockAnswer(kind, item, direction, decision, options);
  const checked = validate(answer, direction, decision.candidates);
  return {
    decision, escalated: true, open: true, answer, accepted: "accepted" in checked ? checked.accepted : null, rejection: "rejected" in checked ? checked.rejected : null,
    requestKey: JSON.stringify([reading.normalized?.folded ?? item.description, direction, decision.candidates]), violation,
  };
}

const ratio = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);
const GOOD = new Set(["exact", "accepted"]);

export interface L4Metrics {
  mocked: true;
  cases: number;
  escalated: number;
  escalationRate: number;
  byReason: Record<string, { cases: number; rate: number; accepted: number; rejected: number; right: number; wrong: number }>;
  neverEscalateViolations: number;
  baseAbstained: number;
  /** Cases v2 left Uncategorized that L4 now gets exact or accepted. */
  recovered: number;
  abstentionReduction: { ofAll: number; ofGold: number; ofBaseAbstained: number };
  /** L4 rows that are wrong or false positive. */
  wrongProposals: number;
  wrongProposalRisk: { ofAll: number; ofEscalated: number; ofProposals: number };
  proposals: number;
  rejections: Record<string, number>;
  distinctSent: number;
  requests: number;
}

/** Figures over one slice of the corpus. `final` is each case's prediction after L4 (the base prediction when not escalated). */
export function l4Metrics(rows: ReadonlyArray<{ item: BenchCase; trace: L4Trace; final: Prediction }>): L4Metrics {
  const byReason: L4Metrics["byReason"] = {};
  const rejections: Record<string, number> = {};
  const sent = new Set<string>();
  let escalated = 0, violations = 0, recovered = 0, wrongProposals = 0, proposals = 0, baseAbstained = 0, goldKeyed = 0;
  for (const { item, trace, final } of rows) {
    if (item.expect.key !== null) goldKeyed++;
    if (trace.open) baseAbstained++;
    if (!trace.escalated) continue;
    escalated++;
    if (trace.violation) violations++;
    sent.add(trace.requestKey!);
    const slot = (byReason[trace.decision.reason] ??= { cases: 0, rate: 0, accepted: 0, rejected: 0, right: 0, wrong: 0 });
    slot.cases++;
    if (trace.accepted) {
      proposals++;
      slot.accepted++;
      const result = outcome(item, final);
      if (GOOD.has(result)) { recovered++; slot.right++; } else { wrongProposals++; slot.wrong++; }
    } else {
      slot.rejected++;
      rejections[trace.rejection!] = (rejections[trace.rejection!] ?? 0) + 1;
    }
  }
  for (const reason of ESCALATE) byReason[reason] ??= { cases: 0, rate: 0, accepted: 0, rejected: 0, right: 0, wrong: 0 };
  for (const slot of Object.values(byReason)) slot.rate = ratio(slot.cases, rows.length);
  return {
    mocked: true, cases: rows.length, escalated, escalationRate: ratio(escalated, rows.length), byReason, neverEscalateViolations: violations,
    baseAbstained, recovered,
    abstentionReduction: { ofAll: ratio(recovered, rows.length), ofGold: ratio(recovered, goldKeyed), ofBaseAbstained: ratio(recovered, baseAbstained) },
    wrongProposals, wrongProposalRisk: { ofAll: ratio(wrongProposals, rows.length), ofEscalated: ratio(wrongProposals, escalated), ofProposals: ratio(wrongProposals, proposals) },
    proposals, rejections, distinctSent: sent.size, requests: Math.ceil(sent.size / 150),
  };
}
