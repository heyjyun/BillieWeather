// Port of app/services/finance/categorizer.rb. Keep the lists and their ORDER in sync:
// the first matching category wins. Parity is checked against Ruby-generated
// fixtures in ../fixtures (see fixtures/README.md).
import { inferKind, type AccountType } from "./ledger/domain";
import type { Category, MerchantRule } from "@billie/shared-types";
import { resolveDefaultKey, type CategoryTree } from "./categoryTree";
import { normalizeRegion, regionalCategoryKey, type StatementRegion } from "./regions";
import { UNCATEGORIZED } from "./taxonomy";
import { merchantIdentity } from "./receipt/merchant";
import merchantAliases from "../schema/merchant-aliases.json";
import { sharedNlp, type Classification, type FinancialNlp } from "./nlp";
import { isLoanProceedsText, LOAN_LABEL_KEY, semanticsV3Enabled, type SemanticsV3Overrides } from "./semanticsV3";
import { isLoanAccount, type AccountContext } from "./accountContext";

/** Canonical merchant -> default category key, same data and reasoning as categorizer.rb's CATEGORY_DEFAULTS. */
const CATEGORY_DEFAULTS: Readonly<Record<string, string>> = merchantAliases.category_defaults ?? {};

// Ruby's \b is Unicode-aware on UTF-8 strings ("é" is a word character); JavaScript's
// \b is ASCII-only, so word boundaries are spelled out with Unicode classes instead.
const WORD_CHAR = "[\\p{L}\\p{M}\\p{Nd}\\p{Pc}]";

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function words(...list: string[]): RegExp {
  return new RegExp(`(?<!${WORD_CHAR})(?:${list.map(escape).join("|")})(?!${WORD_CHAR})`, "iu");
}

/** Like `words`, but a phrase's words may be separated by spaces and punctuation ("PAYMENT - THANK YOU"). */
const PHRASE_GAP = "[\\s.,;:/_*#·\\-–—]+"; // same set as categorizer.rb

function phrases(...list: string[]): RegExp {
  const joined = list.map((phrase) => phrase.split(" ").map(escape).join(PHRASE_GAP));
  return new RegExp(`(?<!${WORD_CHAR})(?:${joined.join("|")})(?!${WORD_CHAR})`, "iu");
}

/** Matches when any of the patterns matches (Ruby's Regexp.union). */
function anyOf(...patterns: RegExp[]): RegExp {
  return new RegExp(patterns.map((pattern) => `(?:${pattern.source})`).join("|"), "iu");
}

/** Left out of income/spending totals; kept narrow on purpose. */
export const TRANSFERS = phrases("transfer", "payment thank you", "credit card payment", "opening balance", "balance forward");

/**
 * The keyword lists, by default-category key (schema/default-categories.json). Keys are resolved to the
 * person's own names (CategoryTree.resolveKey), so a renamed or moved default keeps receiving matches.
 * Null means "decided: Uncategorized".
 */
const PARENT_RULES: ReadonlyArray<readonly [string | null, RegExp]> = [
  ["housing", words("rent", "mortgage", "property management", "hoa", "landlord", "apartment", "lease", "home insurance", "renters insurance", "homeowners")],
  // "uber eats" as a phrase: card statements print "UBER *EATS" / "UBER   *EATS" (same as categorizer.rb).
  ["food", anyOf(phrases("uber eats"), words("grocery", "groceries", "supermarket", "restaurant", "coffee", "cafe", "dining", "whole foods", "trader joe", "starbucks",
    "kroger", "safeway", "aldi", "publix", "wegmans", "costco wholesale", "mcdonald", "burger king", "wendy", "taco bell", "chipotle", "domino", "pizza",
    "kfc", "dunkin", "panera", "doordash", "grubhub", "ubereats", "instacart", "bakery", "bistro", "diner", "sushi", "deli", "boba", "bar & grill",
    "7-eleven", "food", "kitchen", "tea house", "noodle", "ramen", "taqueria"))],
  ["transport", words("uber", "lyft", "transit", "metro", "parking", "fuel", "gas station", "shell", "exxon", "chevron", "bp", "mobil", "ventra", "cta", "mta",
    "amtrak", "airlines", "airways", "airline", "southwest", "jetblue", "toll", "ezpass", "e-zpass", "zipcar", "car wash", "auto repair", "dmv", "greyhound", "bus")],
  ["utilities", words("electric", "electricity", "water bill", "internet", "utility", "utilities", "comcast", "verizon", "at&t", "phone bill",
    "xfinity", "spectrum", "t-mobile", "tmobile", "sewer", "waste management", "trash", "natural gas", "gas bill", "comed", "pg&e", "wireless", "cable")],
  ["health", words("pharmacy", "medical", "doctor", "hospital", "dental", "cvs", "walgreens", "rite aid", "clinic", "urgent care", "optical", "vision",
    "therapy", "labcorp", "quest diagnostics", "health insurance", "gym", "fitness", "yoga", "planet fitness", "dentist", "physician")],
  ["business", words("office supplies", "software", "adobe", "notion", "github", "hosting", "business insurance")],
  // Matched before Shopping so an AWS bill is not filed as Amazon shopping.
  [null, words("aws", "amazon web services")],
  ["shopping", words("amazon", "target", "walmart", "shopping", "clothing", "apparel", "ebay", "etsy", "best buy", "home depot", "lowe's", "ikea", "nike",
    "adidas", "zara", "h&m", "uniqlo", "macy", "nordstrom", "costco", "apple store", "apple.com", "store", "mart", "outlet", "boutique")],
];

/** A word-start pattern (`\b` before it in Ruby). */
const startsWord = (source: string) => new RegExp(`(?<!${WORD_CHAR})${source}`, "iu");

/**
 * Subcategory rules (default-category child keys), as LEAF_RULES in categorizer.rb: each list is checked just
 * before its parent's list, so the order between parents is unchanged; a subcategory rolls up to its parent.
 */
export const LEAF_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  // Wholesalers that sell only to businesses (their names would otherwise read as food or shopping).
  ["business.office", words("office supplies", "office depot", "officemax", "staples", "restaurant depot", "webstaurantstore",
    "costco business", "coworking", "packaging supply")],
  ["housing.rent", anyOf(words("rent", "landlord", "apartments"), phrases("resident pmt", "resident payment", "rent payment"))],
  ["food.takeout", anyOf(phrases("uber eats"), words("ubereats", "doordash", "grubhub", "postmates", "seamless", "deliveroo", "just eat"))],
  // Coffee shops and tea/boba houses: checked before "food.restaurants" and the "food" parent (same as categorizer.rb).
  ["food.coffee", words("starbucks", "coffee", "cafe", "café", "dunkin", "dunkin donuts", "peet's coffee", "peets coffee", "costa coffee",
    "tim hortons", "caribou coffee", "philz coffee", "blue bottle coffee", "la colombe", "dutch bros", "tea house", "boba", "bubble tea")],
  ["food.groceries", words("grocery", "groceries", "supermarket", "whole foods", "trader joe", "kroger", "safeway", "aldi", "publix", "wegmans",
    "instacart", "costco wholesale", "costco whse", "fred meyer", "h-e-b", "jewel-osco", "winco foods", "new seasons market", "key food", "d agostino",
    "sprouts farmers", "food lion", "meijer", "albertsons", "familymart", "ファミリーマート")],
  // "TST*" is Toast, a point-of-sale system restaurants use.
  ["food.restaurants", anyOf(startsWord("tst\\s*\\*"), words("restaurant", "bistro", "diner", "sushi", "pizza", "pizzeria", "trattoria", "steakhouse",
    "taqueria", "taco", "ramen", "mcdonald", "burger king", "wendy", "taco bell", "chipotle", "panera", "olive garden", "chick-fil-a",
    "potbelly", "kfc", "bar & grill"))],
  ["transport.rideshare", words("uber", "lyft", "taxi", "rideshare")],
  // Checked before the "transport" parent (same as categorizer.rb). Smaller regional chains stay
  // region-gated (regions.ts), not matched everywhere.
  ["transport.fuel", words("fuel", "gas station", "shell", "exxon", "chevron", "bp", "mobil")],
  ["utilities.electricity", anyOf(words("electric", "electricity", "comed", "coned", "pg&e", "edison", "power & light", "power company",
    "austin energy", "duke energy", "xcel energy", "dominion energy"), phrases("con ed"))],
  ["business.software", words("software", "adobe", "notion", "github", "hosting")],
  // Ad platforms bill as "FACEBK *<code>" and "GOOGLE *ADS<code>".
  ["business.advertising", anyOf(words("advertising", "facebk", "facebook ads", "meta ads", "linkedin ads", "bing ads"), startsWord("google[\\s*]+ads"))],
  ["entertainment.streaming", words("netflix", "spotify", "hulu", "disney plus", "disneyplus", "hbo max", "youtube premium", "youtube tv",
    "apple.com/bill", "amazon prime", "prime video", "peacock", "paramount plus", "siriusxm")],
  ["shopping.clothing", words("clothing", "apparel", "shoes", "nike", "adidas", "zara", "h&m", "uniqlo", "nordstrom", "macy", "old navy", "foot locker")],
  // Hardware/home-goods retailers: checked before the bare "shopping" parent (same as categorizer.rb).
  ["shopping.household", words("home depot", "lowe's", "lowes", "ikea", "bed bath", "hardware store", "ace hardware", "container store")],
  // Checked before the "health" parent (same as categorizer.rb). "Duane Reade" stays region-gated
  // (regions.ts), not matched everywhere.
  ["health.pharmacy", words("pharmacy", "cvs", "walgreens", "walgreen", "rite aid")],
];

const leaf = (key: string) => LEAF_RULES.find(([leafKey]) => leafKey === key)!;

/**
 * Every keyword rule in the order it is checked (ORDERED_RULES in categorizer.rb): a parent's subcategories, then
 * the parent. Entertainment has only subcategory rules and is checked before Shopping.
 */
export const KEYWORD_RULES: ReadonlyArray<readonly [string | null, RegExp]> = [
  leaf("business.office"),
  ...PARENT_RULES.flatMap(([key, pattern]) => {
    const leaves: Array<readonly [string | null, RegExp]> = LEAF_RULES.filter(([leafKey]) => leafKey !== "business.office" && key !== null && leafKey.startsWith(`${key}.`));
    if (key === "shopping") leaves.unshift(leaf("entertainment.streaming"));
    return [...leaves, [key, pattern] as const];
  }),
];

/** The keyword lists with the default names (older callers and the Ruby fixtures). */
export const RULES: ReadonlyArray<readonly [Category, RegExp]> = KEYWORD_RULES.map(([key, pattern]) => [key ? resolveDefaultKey(key) : UNCATEGORIZED, pattern] as const);

const NOISE_WORDS = new Set(("pos purchase debit credit card checkcard visa mastercard ach web online payment pmt recurring withdrawal deposit sq tst pp " +
  "www com inc llc ltd co the and of at in on").split(" "));

// Ruby's \s and String#split use ASCII whitespace only.
const ASCII_SPACE = "[ \\t\\r\\n\\f\\v]";
const NON_MERCHANT = new RegExp(`[^\\p{L}&${ASCII_SPACE.slice(1, -1)}]`, "gu");
const SPLIT = new RegExp(`${ASCII_SPACE}+`);

const charLength = (text: string) => [...text].length;

/**
 * A short, stable name for a merchant: letters only, noise removed, first two words.
 * "STARBUCKS STORE #1234 SEATTLE WA" and "Starbucks Store 99 Portland OR" share "starbucks store".
 */
export function merchantKey(description: string): string | null {
  const tokens = description.toLowerCase().replace(NON_MERCHANT, " ").split(SPLIT)
    .filter((token) => token !== "" && !NOISE_WORDS.has(token) && charLength(token) >= 2);
  const key = tokens.slice(0, 2).join(" ");
  return key !== "" && (charLength(key) >= 3 || /[^\x00-\x7F]/.test(key)) ? key : null;
}

const ruleKey = (merchant: string, income: boolean) => `${income ? "in" : "out"}:${merchant}`;

/** Which step decided a category. "nlp" is the financial NLP engine (src/nlp); "region" means only the statement's optional region matched. */
export type CategoryReason = "learned" | "transfer" | "income" | "nlp" | "rule" | "region" | "none";

/** What `explain` answers. `nlp` is the engine's full reading of the line (evidence, score, merchant), whichever step decided. */
export interface Explanation {
  category: Category; reason: CategoryReason; key: string | null; nlp: Classification | null;
  /** Shadow observations (ADR-009 SEM-8): what the semantic rules recognized without acting on it. Present only when a V3 flag that observes is on and something was seen. */
  observations?: Array<{ semantic: string; reason: string }>;
  /** ADR-010 PCI-2 (additive; present only with `personalExplanations`): which layer (0-7) decided, the rule or knowledge that did, what was skipped, and the invariant that fixed the kind. */
  layer?: number | null;
  sourceId?: string | null;
  skipped?: Array<{ layer: number; reason: string }>;
  invariant?: string | null;
}

/** A server-approved knowledge rule (Finance::Knowledge.snapshot). `source` "personal" = the person's approved learning;
 * "public" (or absent, e.g. an older cache) = reviewed public knowledge, which outranks System 0 only with `override`. */
export interface KnowledgeRule { merchant: string; key: string; expires: number; source?: "personal" | "public"; override?: boolean }

export interface CategorizerOptions {
  knowledge?: ReadonlyArray<KnowledgeRule>;
  /** The statement's optional country/region (regions.ts). */
  region?: string | null;
  /** The person's categories: keys resolve to their current names (else the defaults' names). */
  tree?: CategoryTree | null;
  /**
   * The financial NLP engine. Default: the shared engine. Pass an engine built with a person's own entries, or
   * `false` for the keyword lists alone (the behaviour before the engine; the benchmark's baseline).
   */
  nlp?: FinancialNlp | false;
  /** Overrides of the accounting-semantics V3 flags (semanticsV3.ts; ADR-009), for tests and previews. All off by default. */
  semanticsV3?: SemanticsV3Overrides;
  /** ADR-010 PCI-2 (default off): add layer, sourceId, skipped and invariant to `explain`. Never changes the category. */
  personalExplanations?: boolean;
}

export class Categorizer {
  private visibleKeys: Set<string | null>;
  private knowledge: Map<string, KnowledgeRule>;
  private learned: Map<string, Category>;
  /** The statement's optional country/region (regions.ts), or null when not specified. */
  readonly region: StatementRegion | null;
  private tree: CategoryTree | null;
  private nlp: FinancialNlp | null;
  private semanticsV3: SemanticsV3Overrides | undefined;
  private personalExplanations: boolean;

  constructor(rules: readonly MerchantRule[] = [], options: CategorizerOptions = {}) {
    this.knowledge = new Map(options.knowledge?.map((rule) => [rule.merchant, rule]));
    this.learned = new Map(rules.map((rule) => [ruleKey(rule.merchantKey, rule.income), rule.category]));
    this.region = normalizeRegion(options.region);
    this.tree = options.tree ?? null;
    this.semanticsV3 = options.semanticsV3;
    this.personalExplanations = options.personalExplanations === true;
    this.nlp = options.nlp === false ? null : options.nlp ?? sharedNlp();
    this.visibleKeys = new Set(this.knowledge.size ? this.tree?.flatten().map(node => node.key) : []);
  }

  /** A default's key as the person's category name (parent key, then Uncategorized, when it was deleted). */
  resolve(key: string | null): Category {
    if (!key) return UNCATEGORIZED;
    return this.tree ? this.tree.resolveKey(key) : resolveDefaultKey(key);
  }

  categorize(description: string, amountCents: number, accountType: AccountType | null = null, accountContext: AccountContext | null = null): Category {
    return this.explain(description, amountCents, accountType, accountContext).category;
  }

  /**
   * The category and the step that chose it. The order is the Rails order; the region is a last,
   * supplementary step, so without a region (or with one that has no rules) results are unchanged.
   * `key` is the default's key the keyword step matched (null for learned rules and Uncategorized).
   */
  explain(description: string, amountCents: number, accountType: AccountType | null = null, accountContext: AccountContext | null = null): Explanation {
    const result = this.explainCore(description, amountCents, accountType, accountContext);
    if (!this.personalExplanations) return result;
    const key = merchantKey(description);
    const personalRule = result.reason === "learned" && result.key === null && key !== null;
    const knowledge = result.reason === "learned" && result.key !== null ? this.knowledge.get(description.trim().toLowerCase().replace(/\s+/g, " ")) : undefined;
    const sourceId = personalRule ? `merchant_rule:${amountCents > 0 ? "in" : "out"}:${key}` : knowledge ? `knowledge:${knowledge.merchant}` : null;
    return { ...result, ...personalLayer(result, sourceId, knowledge?.source === "public" ? 5 : null) };
  }

  private explainCore(description: string, amountCents: number, accountType: AccountType | null, accountContext: AccountContext | null): Explanation {
    accountType ??= (accountContext?.accountType as AccountType | null | undefined) ?? null;
    // Context-aware precedence, identical to Finance::Categorizer#categorize (docs/architecture/learning-cycle.md and
    // docs/architecture/nlp-v2/): explicit person rules > accounting movements the NLP engine recognizes (fees,
    // interest, payroll, card payments, transfers; "decided: no category" for person-to-person payments and checks) >
    // structural recognition (transfers, income, card payments; never re-filed as spending) > approved personal
    // learning > public reviewed overrides > the NLP engine's business or descriptive term > built-in keyword lists >
    // public gap-filling knowledge > regional rules > Uncategorized (model predictions are only proposals, elsewhere).
    const key = merchantKey(description);
    const learned = key ? this.learned.get(ruleKey(key, amountCents > 0)) : undefined;
    const nlp = this.nlp ? this.nlp.classify({ description, amountMinor: amountCents, accountType }) : null;
    if (learned) return { category: learned, reason: "learned", key: null, nlp };
    const observations = this.observe(nlp, amountCents);
    const decided = (systemKey: string | null, reason: CategoryReason): Explanation => ({ category: this.resolve(systemKey), reason, key: systemKey, nlp, ...(observations.length ? { observations } : {}) });
    // "Deliberately none" (a payment to a person, a check) holds for money going out; money coming in is left to the
    // structural step below, which calls it income as before.
    if (nlp && nlp.method === "semantic" && (nlp.key !== null || (nlp.decided && amountCents <= 0))) return decided(this.movementKey(nlp, amountCents, accountContext), "nlp");
    if (TRANSFERS.test(description)) return decided("transfers", "transfer");
    if (amountCents > 0) {
      // Money in is Income only when it is income: a refund keeps an expense category (it reduces
      // spending there) and a card repayment is a transfer (financial-schema.json kind_inference).
      const kind = inferKind({ amountMinor: amountCents, accountType, description });
      if (kind === "income") {
        // SEM-4 (semv3_p2p_inflow_review): a person-to-person payment received is not filed as income until someone says what it is.
        if (nlp?.semantic === "p2p" && semanticsV3Enabled("semv3_p2p_inflow_review", this.semanticsV3)) return { category: UNCATEGORIZED, reason: "none", key: null, nlp, ...(observations.length ? { observations } : {}) };
        return decided("income", "income");
      }
      if (kind === "card_payment" || kind === "transfer") return decided("transfers", "transfer");
    }
    const knowledge = this.knowledgeFor(description, amountCents, nlp);
    if (knowledge && (knowledge.rule.source === "personal" || knowledge.rule.override === true)) return knowledge.result;
    if (nlp && nlp.key !== null) return decided(nlp.key, "nlp");
    // A line that carries text addressed to a classifier is not handed to the keyword lists, which would read
    // that text as a description of the purchase.
    if (nlp?.normalized.instructionText) return { category: UNCATEGORIZED, reason: "none", key: null, nlp };
    const identity = merchantIdentity(description);
    const categoryDefault = identity.known && identity.key ? CATEGORY_DEFAULTS[identity.key] : undefined;
    if (categoryDefault) return decided(categoryDefault, "rule");
    const rule = KEYWORD_RULES.find(([, pattern]) => pattern.test(description));
    // "Uncategorized" is itself a rule (AWS): a deliberate decision the region must not override.
    if (rule) return decided(rule[0], "rule");
    if (knowledge) return knowledge.result;
    const regional = regionalCategoryKey(this.region, description);
    return regional ? decided(regional, "region") : { category: UNCATEGORIZED, reason: "none", key: null, nlp };
  }

  /** SEM-5 (semv3_loan_labels, S-14): a card payment received on one of the person's loan accounts is labelled transfers.loan_payment (kind is still transfer). */
  private movementKey(nlp: Classification, amountCents: number, context: AccountContext | null): string | null {
    if (nlp.key !== "transfers.card_payment" || nlp.semantic !== "card_payment" || amountCents <= 0) return nlp.key;
    if (!context || !isLoanAccount(context) || !semanticsV3Enabled("semv3_loan_labels", this.semanticsV3)) return nlp.key;
    return LOAN_LABEL_KEY;
  }

  /** SEM-8 (semv3_loan_proceeds_link, stage 1, shadow): record that loan proceeds were recognized. Never changes the category. */
  private observe(nlp: Classification | null, amountCents: number): Array<{ semantic: string; reason: string }> {
    if (!nlp || amountCents <= 0 || !semanticsV3Enabled("semv3_loan_proceeds_link", this.semanticsV3)) return [];
    return isLoanProceedsText(nlp.normalized.folded) ? [{ semantic: "loan_proceeds", reason: "loan_proceeds_as_income" }] : [];
  }

  /** An approved knowledge rule for an expense with an exact merchant name, if it is live and its category visible. */
  private knowledgeFor(description: string, amountCents: number, nlp: Classification | null): { rule: KnowledgeRule; result: Explanation } | null {
    if (!(amountCents < 0 && description.length <= 80 && /^[a-zA-Z &'\s-]+$/.test(description))) return null;
    const rule = this.knowledge.get(description.trim().toLowerCase().replace(/\s+/g, " "));
    const node = rule && this.tree?.byKeyNode(rule.key);
    if (!(rule && node && rule.expires > Date.now() / 1000 && node.kind === "expense" && this.visibleKeys.has(node.key))) return null;
    return { rule, result: { category: node.name, reason: "learned", key: node.key, nlp } };
  }
}

/** The layer a result came from (ADR-010 section 2). `skipped` is filled by the replay (Rails, PersonalPrecedence::Replay); here no layer is skipped silently. */
function personalLayer(result: Explanation, ruleId: string | null, learnedLayer: number | null): Pick<Explanation, "layer" | "sourceId" | "skipped" | "invariant"> {
  let layer: number | null;
  if (ruleId?.startsWith("merchant_rule:")) layer = 2;
  else if (result.reason === "learned") layer = learnedLayer ?? 3;
  else if (result.reason === "nlp") layer = result.nlp?.method === "semantic" ? 4 : 5;
  else if (result.reason === "transfer" || result.reason === "income") layer = 4;
  else if (result.reason === "rule") layer = 5;
  else if (result.reason === "region") layer = 6;
  else layer = null;
  return { layer, sourceId: ruleId, skipped: [], invariant: null };
}

/** Rails ActiveSupport#titleize for merchant keys (lowercase letters, spaces, &). */
export function titleizeMerchant(key: string | null): string | null {
  if (key === null) return null;
  // Ruby: /\b(?<!\w['’`()])[a-z]/ with a Unicode-aware \b.
  const pattern = new RegExp(`(?<!${WORD_CHAR})(?<!${WORD_CHAR}['’\`()])[a-z]`, "gu");
  const titled = key.replace(pattern, (letter) => letter.toUpperCase());
  // humanize: a leading word character is upcased too, accented ones included.
  return titled.replace(new RegExp(`^${WORD_CHAR}`, "u"), (first) => first.toUpperCase());
}
