// The layered classifier of the financial NLP engine (docs/architecture/nlp-v2/). It reads one
// transaction line and says what kind of spending or accounting movement it is, how strong the evidence
// is, and what the evidence was. It files nothing and reads nothing but the lexicon and its arguments.
//
//   L0  a person's own entries (options.overrides): always first.
//   L1  accounting movements (semantics.json, institutions.json): fees, interest, tax, payroll, card
//       payments, transfers, cash, investments.
//   L1  the business (merchant.ts, exact names) and L2 the business by approximate name (compact, OCR, fuzzy).
//   L2  descriptive terms (terms.json) when the business is unknown or sells across categories.
//   L3  context: direction of the money, account type, refund wording.
// L4 (a model) and L5 (learning from corrections) live outside this file: the caller escalates what is
// left undecided, and corrections come back in through L0.
// Ruby port: app/services/finance/nlp/classify.rb (fixtures/nlp/engine-cases.json).
import { isLiability, type AccountType } from "../ledger/domain";
import { fold, hasCjk, PhraseSet, type Hit } from "./fold";
import { APPLY_THRESHOLD, CATEGORY_KEYS, LEXICON_VERSION, REFUND_MARKERS, RULES, RULE_PHRASES, SUGGEST_THRESHOLD, TERMS, rootOf, type SemanticRule, type Term } from "./lexicon";
import { resolveMerchant, unknownMerchantName, type MerchantMatch } from "./merchant";
import { normalizeDescription, type Normalized } from "./normalize";

export type Method = "user_rule" | "semantic" | "merchant" | "merchant_term" | "term" | "processor" | "none";
export type Band = "high" | "medium" | "low" | "none";
export type Reason =
  | "unknown_merchant" | "ambiguous_merchant" | "approximate_merchant_name" | "conflicting_terms" | "weak_term_only"
  | "brand_word_in_other_sense" | "instruction_text_ignored" | "money_in_without_refund_wording" | "person_to_person" | "not_categorized_by_design" | "empty_description";

export interface Evidence {
  /** Which layer produced it. */
  layer: "user" | "semantics" | "merchant" | "terms" | "processor" | "context";
  /** Lexicon entry: rule id, entity id, term key, processor id. */
  id: string;
  /** The words in the description (or the lexicon name) that matched. */
  text: string;
}

export interface Classification {
  /** Category to file automatically: a default-category key, or null. Set only at or above the apply threshold. */
  key: string | null;
  /** Best category whether or not it may be filed automatically (at or above the suggest threshold), or null. */
  suggestion: string | null;
  /** Other plausible categories, best first. Never contains `suggestion`. */
  candidates: string[];
  /** Evidence strength 0..1. An ordinal score, not a probability (ADR-003). */
  score: number;
  band: Band;
  method: Method;
  /** The accounting movement recognized, if any (semantics.json `semantic`). */
  semantic: string | null;
  /** True when the engine recognized the line and deliberately gives it no category (a person-to-person payment, a check). */
  decided: boolean;
  /** Why the result is uncertain or empty. */
  reasons: Reason[];
  merchant: { id: string | null; name: string; known: boolean; method: string | null; parent: string | null } | null;
  processor: string | null;
  channel: string | null;
  /**
   * How far a correction of this line may reach: "merchant" (remember it for the business) or "transaction"
   * (the words name no merchant: a transfer, a check, a payment to a person; ADR-004).
   */
  correctionScope: "transaction" | "merchant";
  evidence: Evidence[];
  lexicon: string;
  normalized: Normalized;
}

export interface Override {
  /** Words that must occur in the description, as the person wrote them. */
  phrase: string;
  /** Default-category key, or null for "leave this uncategorized". */
  key: string | null;
  /** Limit to money in or money out. */
  dir?: "in" | "out";
}

export interface ClassifyInput { description: string; amountMinor: number; accountType?: AccountType | null }

const band = (score: number): Band => (score >= 0.9 ? "high" : score >= APPLY_THRESHOLD ? "medium" : score >= SUGGEST_THRESHOLD ? "low" : "none");
const unique = (keys: Array<string | null | undefined>, except: string | null) => [...new Set(keys.filter((key): key is string => !!key && key !== except))];

/** Accounting movements whose words name no merchant: a correction of such a line teaches nothing about other lines (ADR-004). */
const LINE_ONLY: ReadonlySet<string> = new Set(["p2p", "check", "transfer", "cash", "card_payment", "investment"]);

interface Decision { key: string | null; score: number; method: Method; candidates: string[]; decided?: boolean }

/** The semantic rule that holds for this line, if any, with the words that matched. */
function semanticRule(normalized: Normalized, direction: "in" | "out", liability: boolean): { rule: SemanticRule; text: string } | null {
  const hits = RULE_PHRASES.find(normalized.folded, normalized.tokens);
  if (!hits.length) return null;
  const words = normalized.tokens.filter((token) => !/^\d+$/.test(token.text)).map((token) => token.text).join(" ");
  const matched = new Map<number, string>();
  const vetoed = new Set<number>();
  for (const hit of hits) {
    if (hit.payload.veto) vetoed.add(hit.payload.rule);
    else if (!matched.has(hit.payload.rule) || hit.phrase.length > matched.get(hit.payload.rule)!.length) matched.set(hit.payload.rule, hit.phrase);
  }
  for (let index = 0; index < RULES.length; index++) {
    const text = matched.get(index);
    if (text === undefined || vetoed.has(index)) continue;
    const rule = RULES[index];
    if (rule.dir !== "any" && rule.dir !== direction) continue;
    if (rule.account === "liability" ? !liability : rule.account === "asset" ? liability : false) continue;
    if (rule.whole && !rule.any.some((phrase) => fold(phrase) === words)) continue;
    return { rule, text };
  }
  return null;
}

/** Descriptive terms outside the merchant's own name; a longer phrase replaces the shorter ones inside it. */
function termHits(normalized: Normalized, merchant: MerchantMatch | null): Array<Hit<Term>> {
  const span = merchant?.span ?? null;
  const hits = TERMS.find(normalized.folded, normalized.tokens)
    .filter((hit) => hit.start >= normalized.merchantStart && !(span && hit.start < span[1] && hit.end > span[0]));
  return hits
    .filter((hit) => !hits.some((other) => other !== hit && other.start <= hit.start && other.end >= hit.end && other.end - other.start > hit.end - hit.start))
    .sort((a, b) => a.start - b.start || b.end - a.end);
}

export class FinancialNlp {
  private overrides = new PhraseSet<Override>();

  /**
   * `overrides` are one person's own entries (the user layer). They belong to the instance, so two people
   * never share one: build one engine per person, or use the shared engine without overrides.
   */
  constructor(options: { overrides?: readonly Override[] } = {}) {
    for (const override of options.overrides ?? []) {
      if (override.key !== null && !CATEGORY_KEYS.has(override.key)) continue;
      this.overrides.add(override.phrase, override);
    }
  }

  classify(input: ClassifyInput): Classification {
    const normalized = normalizeDescription(input.description);
    const direction: "in" | "out" = input.amountMinor > 0 ? "in" : "out";
    const liability = !!input.accountType && isLiability(input.accountType);
    const evidence: Evidence[] = [];
    const reasons: Reason[] = [];
    if (normalized.processor) evidence.push({ layer: "processor", id: normalized.processor.id, text: normalized.processor.name });

    const finish = (decision: Decision, semantic: string | null, merchant: MerchantMatch | null): Classification => {
      const suggestion = decision.key !== null && decision.score >= SUGGEST_THRESHOLD ? decision.key : null;
      const unknown = merchant ? null : unknownMerchantName(normalized);
      return {
        key: decision.score >= APPLY_THRESHOLD ? decision.key : null,
        suggestion,
        candidates: unique(decision.candidates, suggestion),
        score: decision.score,
        band: decision.key === null && !decision.decided ? "none" : band(decision.score),
        method: decision.method,
        semantic,
        decided: decision.decided === true,
        reasons,
        merchant: merchant
          ? { id: merchant.entity.id, name: merchant.name, known: true, method: merchant.method, parent: merchant.entity.parent }
          : unknown ? { id: null, name: unknown, known: false, method: null, parent: null } : null,
        processor: normalized.processor?.id ?? null,
        channel: normalized.channel,
        correctionScope: (semantic !== null && LINE_ONLY.has(semantic)) || normalized.instructionText || normalized.folded === "" ? "transaction" : "merchant",
        evidence,
        lexicon: LEXICON_VERSION,
        normalized,
      };
    };

    if (normalized.instructionText) reasons.push("instruction_text_ignored");
    if (normalized.folded === "") {
      if (!normalized.instructionText) reasons.push("empty_description");
      return finish({ key: null, score: 0, method: "none", candidates: [] }, null, null);
    }

    // L0: the person's own entries. The longest phrase wins; at equal length the first one given.
    const own = this.overrides.size ? this.overrides.find(normalized.folded, normalized.tokens)
      .filter((hit) => !hit.payload.dir || hit.payload.dir === direction)
      .sort((a, b) => (b.end - b.start) - (a.end - a.start))[0] : undefined;
    if (own) {
      evidence.push({ layer: "user", id: "override", text: own.phrase });
      return finish({ key: own.payload.key, score: 1, method: "user_rule", candidates: [], decided: true }, null, resolveMerchant(normalized));
    }

    const semantic = semanticRule(normalized, direction, liability);
    const merchant = resolveMerchant(normalized);
    const strongMerchant = merchant !== null && merchant.method === "name" && merchant.atStart;
    const terms = termHits(normalized, merchant);
    const strongTerms = terms.filter((hit) => hit.payload.strong);
    const refundWording = REFUND_MARKERS.find(normalized.folded, normalized.tokens).length > 0;
    // Money in is a purchase category only as a refund: on a card account, or when the line says so.
    const spending = direction === "out" || liability || refundWording;

    const semanticEvidence = () => evidence.push({ layer: "semantics", id: semantic!.rule.id, text: semantic!.text });
    const decideSemantic = (): Classification => {
      const { rule } = semantic!;
      semanticEvidence();
      if (rule.key === null) reasons.push(rule.semantic === "p2p" ? "person_to_person" : "not_categorized_by_design");
      return finish({ key: rule.key, score: rule.score, method: "semantic", candidates: rule.candidates, decided: rule.key === null }, rule.semantic, merchant);
    };

    // L1: an accounting movement decides, unless the rule gives way to a recognized business or a descriptive term.
    if (semantic && !semantic.rule.soft && !(semantic.rule.yieldsToEntity && strongMerchant && spending)) return decideSemantic();

    if (!spending) {
      // Unexplained money in: not a purchase. A soft rule (a plain "transfer") may still name it.
      if (semantic) return decideSemantic();
      reasons.push("money_in_without_refund_wording");
      if (merchant) evidence.push({ layer: "merchant", id: merchant.entity.id, text: merchant.matched });
      return finish({ key: null, score: 0, method: "none", candidates: [] }, null, merchant);
    }

    // L2 terms, resolved once: one category, or the last of several at reduced strength.
    const termKeys = unique(strongTerms.map((hit) => hit.payload.key), null);
    const termRoots = new Set(termKeys.map(rootOf));
    // Terms that disagree: the last one, at reduced strength; unless one kind of spending is named more often
    // than every other ("GYM IRON TEMPLE FITNESS"), which then decides at the apply threshold.
    const perRoot = new Map<string, number>();
    for (const hit of strongTerms) perRoot.set(rootOf(hit.payload.key), (perRoot.get(rootOf(hit.payload.key)) ?? 0) + 1);
    const ranked = [...perRoot].sort((a, b) => b[1] - a[1]);
    const majority = ranked.length > 1 && ranked[0][1] > ranked[1][1] ? ranked[0][0] : null;
    const lastTerm = majority ? strongTerms.filter((hit) => rootOf(hit.payload.key) === majority).pop() : strongTerms[strongTerms.length - 1];
    const termScore = termKeys.length <= 1 ? 0.8 : termRoots.size === 1 ? 0.75 : majority ? APPLY_THRESHOLD : 0.6;

    // A one-word brand followed by a description of some other trade is the word in its ordinary sense, or
    // a place named after the brand ("CHEVRON STREET TAVERN", "VERIZON ARENA TICKETS", "HILTON HEAD GOLF CLUB"):
    // the description decides and the brand is not reported as the merchant.
    if (merchant && merchant.method === "name" && merchant.atStart && merchant.span && !merchant.entity.yields && merchant.entity.cat !== null
      && !hasCjk(merchant.matched) && !fold(merchant.matched).includes(" ")) {
      const span = merchant.span, entity = merchant.entity;
      const after = strongTerms.filter((hit) => hit.start >= span[1]);
      const last = after[after.length - 1];
      const related = new Set([entity.cat, ...entity.alt].map((key) => rootOf(key!)));
      if (last && after.every((hit) => !related.has(rootOf(hit.payload.key)))) {
        evidence.push({ layer: "terms", id: last.payload.key, text: last.phrase });
        reasons.push("brand_word_in_other_sense");
        return finish({ key: last.payload.key, score: Math.min(termScore, 0.75), method: "term", candidates: unique([...termKeys, entity.cat], null) }, null, null);
      }
    }

    if (merchant) {
      const entity = merchant.entity;
      evidence.push({ layer: "merchant", id: entity.id, text: merchant.matched });
      if (merchant.method === "ocr" || merchant.method === "fuzzy" || merchant.method === "cjk_fuzzy") reasons.push("approximate_merchant_name");
      // The business gives way to a descriptive term when it sells across categories, when its name is an ordinary
      // word that is also a brand, when it does not decide a category at all, or when it is named after the
      // purpose ("停车费-万达广场": parking, at a mall).
      const termBefore = !merchant.atStart && merchant.span !== null && strongTerms.some((hit) => hit.start < merchant.span![0]);
      const gives = entity.yields || merchant.weak || entity.cat === null || termBefore;
      // For a retailer across categories a weak term also decides, but only towards a service the lexicon
      // lists for it ("SAMSCLUB #4412 GAS").
      const hint = entity.yields ? terms.filter((hit) => !hit.payload.strong && entity.alt.includes(hit.payload.key)).pop() : undefined;
      const deciding = gives ? lastTerm ?? hint : undefined;
      if (deciding) {
        evidence.push({ layer: "terms", id: deciding.payload.key, text: deciding.phrase });
        if (termRoots.size > 1) reasons.push("conflicting_terms");
        const agrees = entity.cat !== null && rootOf(entity.cat) === rootOf(deciding.payload.key);
        const score = merchant.weak && !agrees ? termScore : Math.min(0.85, Math.max(termScore, merchant.score - 0.1));
        return finish({ key: deciding.payload.key, score, method: "merchant_term", candidates: unique([entity.cat, ...entity.alt, ...termKeys], null) }, null, merchant);
      }
      if (entity.cat === null) {
        reasons.push("ambiguous_merchant");
        return finish({ key: null, score: 0, method: "merchant", candidates: entity.alt }, null, merchant);
      }
      return finish({ key: entity.cat, score: merchant.score, method: "merchant", candidates: entity.alt }, null, merchant);
    }

    if (lastTerm) {
      evidence.push({ layer: "terms", id: lastTerm.payload.key, text: lastTerm.phrase });
      if (termRoots.size > 1) reasons.push("conflicting_terms");
      reasons.push("unknown_merchant");
      return finish({ key: lastTerm.payload.key, score: termScore, method: "term", candidates: termKeys }, null, null);
    }
    if (semantic) return decideSemantic();
    if (normalized.processor?.implies) {
      reasons.push("unknown_merchant");
      return finish({ key: normalized.processor.implies, score: 0.75, method: "processor", candidates: [] }, null, null);
    }
    const weak = terms[terms.length - 1];
    reasons.push("unknown_merchant");
    if (weak) {
      evidence.push({ layer: "terms", id: weak.payload.key, text: weak.phrase });
      reasons.push("weak_term_only");
      return finish({ key: weak.payload.key, score: 0.5, method: "term", candidates: unique(terms.map((hit) => hit.payload.key), null) }, null, null);
    }
    return finish({ key: null, score: 0, method: "none", candidates: [] }, null, null);
  }
}

let shared: FinancialNlp | null = null;
/** The engine without personal entries, for callers that have none. */
export const sharedNlp = () => (shared ??= new FinancialNlp());
