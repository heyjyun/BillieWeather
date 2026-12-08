// ADR-010 section 2: the precedence resolver and kind-class guard (PCI-1), a pure function in SHADOW mode: nothing in the
// categorizer calls it. Port of app/services/finance/personal_precedence.rb; both run fixtures/precedence-guard-cases.json.

export type KindClass = "expense" | "income" | "transfer";
export type SkipReason = "guard" | "invariant" | "locked" | "conflict" | "hidden_category";

export interface PrecedenceCandidate {
  /** 2 explicit rule, 3 learned preference, 4 semantics, 5 lexicon, 6 regional, 7 AI proposal. */
  layer: number;
  source?: string;
  sourceId?: string | null;
  categoryKey: string;
  kindClass?: KindClass | null;
  hidden?: boolean;
}
export interface FixedDecision { categoryKey: string; kindClass?: KindClass | null; invariant?: string }
export interface PrecedenceInvariants {
  /** Layer 0: a confirmed link, a loan record. */
  fixed?: FixedDecision;
  /** Layer 1: the person's own confirmed row. */
  locked?: FixedDecision;
  fixedKindClass?: KindClass;
}
export interface Skipped { layer: number; reason: SkipReason }
export interface PrecedenceDecision {
  categoryKey: string | null;
  layer: number | null;
  source: string | null;
  sourceId: string | null;
  kindClass: KindClass | null;
  invariant: string | null;
  skipped: Skipped[];
  proposals: string[];
}

const IMPLICIT = 3, PROPOSAL = 7;

function skipReason(c: PrecedenceCandidate, direction: "in" | "out", fixedClass: KindClass | undefined, floor: KindClass | null): SkipReason | null {
  if (c.hidden) return "hidden_category";
  const klass = c.kindClass ?? null;
  if (fixedClass && klass && klass !== fixedClass) return "invariant";
  // No automatic decision puts money out into an income category (audit X-3).
  if (direction === "out" && klass === "income") return "guard";
  // An implicit preference stays inside the kind class the lower layers produce; an explicit rule may cross it.
  if (c.layer === IMPLICIT && floor && klass && klass !== floor) return "guard";
  return null;
}

export function resolvePrecedence(candidates: readonly PrecedenceCandidate[], invariants: PrecedenceInvariants = {}, direction: "in" | "out" = "out"): PrecedenceDecision {
  const sorted = candidates.map((c, i) => ({ c, i })).sort((a, b) => a.c.layer - b.c.layer || a.i - b.i).map((x) => x.c);
  const proposals = [...new Set(sorted.filter((c) => c.layer === PROPOSAL).map((c) => c.categoryKey))];
  const list = sorted.filter((c) => c.layer !== PROPOSAL);
  const skipped: Skipped[] = [];

  const decided = invariants.fixed ?? invariants.locked;
  if (decided) {
    const reason: SkipReason = invariants.fixed ? "invariant" : "locked";
    for (const c of list) if (c.categoryKey !== decided.categoryKey) skipped.push({ layer: c.layer, reason });
    return {
      categoryKey: decided.categoryKey, layer: invariants.fixed ? 0 : 1, source: invariants.fixed ? "invariant" : "locked", sourceId: null,
      kindClass: decided.kindClass ?? null, invariant: invariants.fixed ? decided.invariant ?? "" : null, skipped, proposals,
    };
  }

  const fixedClass = invariants.fixedKindClass;
  const floor = list.find((c) => c.layer >= 4 && c.layer <= 6 && c.kindClass)?.kindClass ?? null;
  let winner: PrecedenceCandidate | null = null;
  for (const c of list) {
    if (winner) {
      if (c.layer === winner.layer && c.categoryKey !== winner.categoryKey) skipped.push({ layer: c.layer, reason: "conflict" });
      continue;
    }
    const reason = skipReason(c, direction, fixedClass, floor);
    if (reason) skipped.push({ layer: c.layer, reason });
    else winner = c;
  }
  return {
    categoryKey: winner?.categoryKey ?? null, layer: winner?.layer ?? null, source: winner?.source ?? null, sourceId: winner?.sourceId ?? null,
    kindClass: winner?.kindClass ?? null, invariant: fixedClass ? "kind_class" : null, skipped, proposals,
  };
}

/** The wording behind "Why this category?" (PCI-2): a stable, plain sentence per layer; no personal text beyond the category. */
export function explainDecision(d: PrecedenceDecision): string {
  const layers: Record<number, string> = {
    0: "an accounting fact (confirmed link or loan record)", 1: "your own confirmed choice", 2: "one of your rules", 3: "what you taught it",
    4: "the financial meaning of the wording", 5: "the built-in merchant knowledge", 6: "regional terminology",
  };
  if (d.categoryKey === null || d.layer === null) return "No category was decided.";
  const skips = d.skipped.map((s) => `layer ${s.layer} skipped (${s.reason})`);
  return `${d.categoryKey}: decided by ${layers[d.layer] ?? `layer ${d.layer}`}${skips.length ? `; ${skips.join(", ")}` : ""}.`;
}
