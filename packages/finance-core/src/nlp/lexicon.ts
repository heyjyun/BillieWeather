// The financial lexicon (schema/nlp/*.json) loaded into searchable indexes, and its validation.
// Ruby port: app/services/finance/nlp/lexicon.rb. See schema/nlp/manifest.json for the layers.
import manifest from "../../schema/nlp/manifest.json";
import processorsFile from "../../schema/nlp/processors.json";
import semanticsFile from "../../schema/nlp/semantics.json";
import institutionsFile from "../../schema/nlp/institutions.json";
import merchantsGlobal from "../../schema/nlp/merchants.global.json";
import merchantsUs from "../../schema/nlp/merchants.us.json";
import merchantsCn from "../../schema/nlp/merchants.cn.json";
import merchantsIntl from "../../schema/nlp/merchants.intl.json";
import merchantsHktw from "../../schema/nlp/merchants.hktw.json";
import merchantsJp from "../../schema/nlp/merchants.jp.json";
import merchantsKr from "../../schema/nlp/merchants.kr.json";
import termsFile from "../../schema/nlp/terms.json";
import defaultCategories from "../../schema/default-categories.json";
import { PhraseSet, compact, fold, hasCjk, ocrSkeleton } from "./fold";

export const LEXICON_VERSION: string = manifest.version;
export const APPLY_THRESHOLD: number = manifest.thresholds.apply;
export const SUGGEST_THRESHOLD: number = manifest.thresholds.suggest;

export interface Entity {
  id: string;
  name: string;
  layer: string;
  /** Default-category key, or null when the business alone does not decide it. */
  cat: string | null;
  alt: string[];
  parent: string | null;
  /** Several brands of one kind share the entry; the matched name is the merchant. */
  group: boolean;
  /** A retailer across categories: a descriptive term in the line decides instead. */
  yields: boolean;
}

export interface EntityName {
  entity: Entity;
  weak: boolean;
  raw: string;
  /** For a group entity: the shortest name of the group contained in this one ("tesco" for "tesco stores"). */
  brand: string;
}

export interface SemanticRule {
  id: string;
  layer: string;
  semantic: string;
  key: string | null;
  candidates: string[];
  dir: "in" | "out" | "any";
  account: "asset" | "liability" | "any";
  score: number;
  soft: boolean;
  whole: boolean;
  yieldsToEntity: boolean;
  institution: string | null;
  any: string[];
  not: string[];
}

export interface Term { key: string; strong: boolean }

export interface Prefix { id: string; name: string; kind: string; type: "channel" | "processor"; implies: string | null }

interface RawEntity { id: string; name: string; cat: string | null; alt?: string[]; parent?: string; group?: boolean; yields?: boolean; a: string[]; w?: string[]; x?: string[] }
interface RawRule { id: string; semantic: string; key: string | null; candidates?: string[]; dir: string; account?: string; score: number; soft?: boolean; whole?: boolean; yields_to_entity?: boolean; institution?: string; any: string[]; not?: string[] }

const MERCHANT_FILES: Array<{ layer: string; entities: RawEntity[] }> = [merchantsGlobal, merchantsUs, merchantsCn, merchantsHktw, merchantsJp, merchantsKr, merchantsIntl] as never;
const RULE_FILES: Array<{ layer: string; rules: RawRule[] }> = [
  { layer: "institutions", rules: institutionsFile.rules as RawRule[] },
  { layer: "semantics", rules: semanticsFile.rules as RawRule[] },
];

export const CATEGORY_KEYS: ReadonlySet<string> = new Set(defaultCategories.categories.flatMap((root) => [root.key, ...(root.children ?? []).map((child) => child.key)]));
export const rootOf = (key: string) => key.split(".")[0];

export const ENTITIES = new Map<string, Entity>();
export const ENTITY_NAMES = new PhraseSet<EntityName>();
/** Entity id -> its lexicon names as written. */
export const NAMES_OF = new Map<string, string[]>();
/** Compact form of a strong Latin name ("traderjoes") -> the name. Ambiguous forms are left out. */
export const COMPACT_NAMES = new Map<string, EntityName>();
/** OCR skeleton of a strong Latin name -> the name. Ambiguous skeletons are left out. */
export const SKELETON_NAMES = new Map<string, EntityName>();
/** Strong single-string Latin names for fuzzy matching, bucketed by first skeleton character. */
export const FUZZY_NAMES = new Map<string, Array<{ text: string; words: number; name: EntityName }>>();
const FUZZY_SOURCE: Array<{ text: string; words: number; name: EntityName }> = [];
/**
 * Strong CJK names of three to six characters with one character left open ("肯德?", "肯?基", "?德基") -> the
 * name: one misread character in a scanned line. Forms shared by two businesses are left out.
 */
export const CJK_WILD = new Map<string, EntityName>();
export const CJK_WILD_LENGTHS = [6, 5, 4, 3] as const;
export const RULES: SemanticRule[] = [];
export const RULE_PHRASES = new PhraseSet<{ rule: number; veto: boolean }>();
export const REFUND_MARKERS = new PhraseSet<true>();
export const TERMS = new PhraseSet<Term>();
/** Leading forms, longest first. `star`: only directly before a "*". */
export const PREFIXES: Array<{ form: string; cjk: boolean; star: boolean; prefix: Prefix }> = [];

/** OCR skeleton of a strong Latin name of four or five letters: used only for a first word with a digit inside it ("L0WES"). */
export const SHORT_SKELETON_NAMES = new Map<string, EntityName>();
export const MIN_SHORT_SKELETON = 4;
export const MIN_COMPACT = 6;
export const MIN_FUZZY = 6;

function ambiguous<K, V>(map: Map<K, V>, dropped: Set<K>, key: K, value: V, same: (a: V, b: V) => boolean) {
  if (dropped.has(key)) return;
  const existing = map.get(key);
  if (existing === undefined) map.set(key, value);
  else if (!same(existing, value)) { map.delete(key); dropped.add(key); }
}

function load() {
  const droppedCompact = new Set<string>(), droppedSkeleton = new Set<string>(), droppedWild = new Set<string>(), droppedShort = new Set<string>();
  const sameEntity = (a: EntityName, b: EntityName) => a.entity.id === b.entity.id;
  for (const file of MERCHANT_FILES) {
    for (const raw of file.entities) {
      const entity: Entity = { id: raw.id, name: raw.name, layer: file.layer, cat: raw.cat, alt: raw.alt ?? [], parent: raw.parent ?? null, group: raw.group === true, yields: raw.yields === true };
      ENTITIES.set(entity.id, entity);
      NAMES_OF.set(entity.id, [...raw.a, ...(raw.w ?? []), ...(raw.x ?? [])]);
      const all = [...raw.a, ...(raw.w ?? []), ...(raw.x ?? [])].map((name) => ({ name, phrase: fold(name) })).filter((item) => item.phrase !== "");
      const brandOf = (name: string): string => {
        const phrase = fold(name);
        const inside = all.filter((item) => item.phrase.length < phrase.length && (hasCjk(item.phrase) ? phrase.includes(item.phrase) : ` ${phrase} `.includes(` ${item.phrase} `)));
        inside.sort((a, b) => a.phrase.length - b.phrase.length || (a.phrase < b.phrase ? -1 : 1));
        return inside[0]?.name ?? name;
      };
      for (const [list, weak, exact] of [[raw.a, false, false], [raw.w ?? [], true, false], [raw.x ?? [], false, true]] as const) {
        for (const name of list) {
          const entry: EntityName = { entity, weak, raw: name, brand: entity.group ? brandOf(name) : name };
          const phrase = ENTITY_NAMES.add(name, entry);
          // An exact-only name ("x") is a strong name matched as whole words and nothing else: no spaces removed,
          // no OCR skeleton, no edit distance, no missing Chinese character. For a brand one edit from an ordinary
          // word ("publix"/"public", "doutor"/"doctor"); found by test/nlp/collisions.test.ts.
          if (exact) continue;
          if (phrase !== "" && !weak && /^\p{Script=Han}{3,6}$/u.test(phrase)) {
            const chars = [...phrase];
            for (let index = 0; index < chars.length; index++) ambiguous(CJK_WILD, droppedWild, [...chars.slice(0, index), "?", ...chars.slice(index + 1)].join(""), entry, sameEntity);
          }
          if (phrase === "" || hasCjk(phrase)) continue;
          const squeezed = compact(phrase);
          if (!weak && squeezed.length >= MIN_SHORT_SKELETON && squeezed.length < MIN_COMPACT && !/\d/.test(squeezed)) ambiguous(SHORT_SKELETON_NAMES, droppedShort, ocrSkeleton(squeezed), entry, sameEntity);
          if (squeezed.length < MIN_COMPACT) continue;
          // A weak name may also be written without spaces ("TARG ET"), still only at the start (merchant.ts).
          ambiguous(COMPACT_NAMES, droppedCompact, squeezed, entry, sameEntity);
          if (weak) continue;
          ambiguous(SKELETON_NAMES, droppedSkeleton, ocrSkeleton(squeezed), entry, sameEntity);
          if (squeezed.length >= MIN_FUZZY && !/\d/.test(squeezed)) FUZZY_SOURCE.push({ text: squeezed, words: phrase.split(" ").length, name: entry });
        }
      }
    }
  }
  for (const item of FUZZY_SOURCE) {
    // Only names that are unambiguous when written without spaces.
    if (COMPACT_NAMES.get(item.text) !== item.name) continue;
    const bucket = ocrSkeleton(item.text)[0];
    (FUZZY_NAMES.get(bucket) ?? FUZZY_NAMES.set(bucket, []).get(bucket)!).push(item);
  }
  for (const file of RULE_FILES) {
    for (const raw of file.rules) {
      const index = RULES.length;
      RULES.push({
        id: raw.id, layer: file.layer, semantic: raw.semantic, key: raw.key, candidates: raw.candidates ?? [], dir: raw.dir as SemanticRule["dir"],
        account: (raw.account ?? "any") as SemanticRule["account"], score: raw.score, soft: raw.soft === true, whole: raw.whole === true,
        yieldsToEntity: raw.yields_to_entity === true, institution: raw.institution ?? null, any: raw.any, not: raw.not ?? [],
      });
      for (const phrase of raw.any) RULE_PHRASES.add(phrase, { rule: index, veto: false });
      for (const phrase of raw.not ?? []) RULE_PHRASES.add(phrase, { rule: index, veto: true });
    }
  }
  for (const marker of semanticsFile.refund_markers) REFUND_MARKERS.add(marker, true);
  for (const group of termsFile.terms) for (const phrase of group.phrases) TERMS.add(phrase, { key: group.key, strong: group.strength === "strong" });
  const forms = (list: string[] | undefined, star: boolean, prefix: Prefix) => {
    for (const raw of list ?? []) {
      const form = fold(raw);
      if (form !== "") PREFIXES.push({ form, cjk: hasCjk(form), star, prefix });
    }
  };
  for (const channel of processorsFile.channels) forms(channel.lead, false, { id: channel.id, name: channel.id, kind: "channel", type: "channel", implies: null });
  for (const processor of processorsFile.processors as Array<{ id: string; name: string; kind: string; star?: string[]; lead?: string[]; cjk?: string[]; implies?: string }>) {
    const prefix: Prefix = { id: processor.id, name: processor.name, kind: processor.kind, type: "processor", implies: processor.implies ?? null };
    forms(processor.star, true, prefix);
    forms(processor.lead, false, prefix);
    forms(processor.cjk, false, prefix);
  }
  // Longest form first; at equal length a star form first, then by text, so both platforms try them in one order.
  PREFIXES.sort((a, b) => b.form.length - a.form.length || Number(b.star) - Number(a.star) || (a.form < b.form ? -1 : a.form > b.form ? 1 : 0));
}
load();

/**
 * Problems in the lexicon files, as sentences (empty when it is consistent). Run by the test suite, so a
 * conflicting or malformed entry fails the build instead of silently changing classifications.
 */
export function validateLexicon(): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const names = new Map<string, { id: string; weak: boolean }>();
  if (!/^\d{4}\.\d{1,2}\.\d+$/.test(manifest.version)) problems.push(`manifest version ${manifest.version} is not YYYY.M.N`);
  if (!(SUGGEST_THRESHOLD > 0 && SUGGEST_THRESHOLD < APPLY_THRESHOLD && APPLY_THRESHOLD <= 1)) problems.push("thresholds must satisfy 0 < suggest < apply <= 1");
  const layerIds = new Set(manifest.layers.map((layer) => layer.id));
  for (const file of MERCHANT_FILES) {
    if (!layerIds.has(file.layer)) problems.push(`merchant file layer ${file.layer} is not in the manifest`);
    for (const raw of file.entities) {
      const where = `${file.layer}/${raw.id}`;
      if (!/^[a-z0-9_]+(\.[a-z0-9_]+)*$/.test(raw.id)) problems.push(`${where}: id must be lowercase words joined by dots`);
      if (ids.has(raw.id)) problems.push(`${where}: duplicate entity id`);
      ids.add(raw.id);
      if (!raw.name) problems.push(`${where}: no display name`);
      if (raw.cat !== null && !CATEGORY_KEYS.has(raw.cat)) problems.push(`${where}: unknown category ${raw.cat}`);
      for (const key of raw.alt ?? []) if (!CATEGORY_KEYS.has(key)) problems.push(`${where}: unknown alternative ${key}`);
      if (raw.cat === null && raw.alt === undefined) problems.push(`${where}: an undecided entity must list its alternatives (alt)`);
      if (rootOf(raw.cat ?? "") === "transfers") problems.push(`${where}: merchants may not file into the transfer subtree (it removes spending from totals); use semantics.json`);
      if (rootOf(raw.cat ?? "") === "income") problems.push(`${where}: merchants may not file into income`);
      if (!raw.a.length && !(raw.w ?? []).length && !(raw.x ?? []).length) problems.push(`${where}: no names`);
      for (const [list, weak] of [[raw.a, false], [raw.w ?? [], true], [raw.x ?? [], false]] as const) {
        for (const name of list) {
          const phrase = fold(name);
          if (phrase === "") { problems.push(`${where}: name ${JSON.stringify(name)} folds to nothing`); continue; }
          if (name !== name.trim() || name !== name.toLowerCase()) problems.push(`${where}: name ${JSON.stringify(name)} must be lower case without outer spaces`);
          // Two letters ("bp", "c&a") are a brand only at the start of the merchant text: they belong in `w`.
          if (!weak && !hasCjk(phrase) && compact(phrase).length < 3) problems.push(`${where}: name ${JSON.stringify(name)} is too short for a strong name (use w)`);
          if (!weak && hasCjk(phrase) && [...compact(phrase)].length < 2) problems.push(`${where}: CJK name ${JSON.stringify(name)} is one character`);
          const taken = names.get(phrase);
          if (taken) problems.push(`${where}: name ${JSON.stringify(name)} is already a name of ${taken.id}`);
          else names.set(phrase, { id: raw.id, weak });
          if (TERMS.find(phrase, [{ text: phrase, start: 0, end: phrase.length }]).some((hit) => hit.phrase === phrase)) {
            problems.push(`${where}: name ${JSON.stringify(name)} is a descriptive term (terms.json), not a business`);
          }
        }
      }
    }
  }
  for (const file of MERCHANT_FILES) for (const raw of file.entities) if (raw.parent && !ids.has(raw.parent)) problems.push(`${file.layer}/${raw.id}: unknown parent ${raw.parent}`);
  const ruleIds = new Set<string>();
  for (const rule of RULES) {
    const where = `${rule.layer}/${rule.id}`;
    if (ruleIds.has(rule.id)) problems.push(`${where}: duplicate rule id`);
    ruleIds.add(rule.id);
    if (rule.key !== null && !CATEGORY_KEYS.has(rule.key)) problems.push(`${where}: unknown category ${rule.key}`);
    for (const key of rule.candidates) if (!CATEGORY_KEYS.has(key)) problems.push(`${where}: unknown candidate ${key}`);
    if (!["in", "out", "any"].includes(rule.dir)) problems.push(`${where}: dir ${rule.dir}`);
    if (!["asset", "liability", "any"].includes(rule.account)) problems.push(`${where}: account ${rule.account}`);
    if (!(rule.score > 0 && rule.score <= 1)) problems.push(`${where}: score ${rule.score}`);
    if (!rule.any.length) problems.push(`${where}: no phrases`);
    if (rule.key !== null && rootOf(rule.key) === "income" && rule.dir !== "in") problems.push(`${where}: an income rule must be dir "in"`);
    for (const phrase of [...rule.any, ...rule.not]) if (fold(phrase) === "") problems.push(`${where}: phrase ${JSON.stringify(phrase)} folds to nothing`);
    if (new Set(rule.any.map(fold)).size !== rule.any.length) problems.push(`${where}: repeated phrase`);
  }
  const termKeys = new Map<string, string>();
  for (const group of termsFile.terms) {
    if (!CATEGORY_KEYS.has(group.key)) problems.push(`terms: unknown category ${group.key}`);
    if (["transfers", "income"].includes(rootOf(group.key))) problems.push(`terms: ${group.key} — descriptive terms may not file into transfers or income`);
    if (!["strong", "weak"].includes(group.strength)) problems.push(`terms/${group.key}: strength ${group.strength}`);
    for (const raw of group.phrases) {
      const phrase = fold(raw);
      if (phrase === "") { problems.push(`terms/${group.key}: phrase ${JSON.stringify(raw)} folds to nothing`); continue; }
      const taken = termKeys.get(phrase);
      if (taken !== undefined && taken !== group.key) problems.push(`terms: ${JSON.stringify(raw)} is listed under ${taken} and ${group.key}`);
      if (taken === group.key) problems.push(`terms/${group.key}: ${JSON.stringify(raw)} is listed twice`);
      termKeys.set(phrase, group.key);
    }
  }
  const prefixForms = new Map<string, string>();
  for (const { form, star, prefix } of PREFIXES) {
    const slot = `${star ? "star" : "lead"}:${form}`;
    const taken = prefixForms.get(slot);
    if (taken !== undefined && taken !== prefix.id) problems.push(`processors: form ${JSON.stringify(form)} belongs to ${taken} and ${prefix.id}`);
    prefixForms.set(slot, prefix.id);
    if (prefix.implies !== null && !CATEGORY_KEYS.has(prefix.implies)) problems.push(`processors/${prefix.id}: unknown category ${prefix.implies}`);
  }
  return problems;
}

/** Counts for documentation and the benchmark report. */
export function lexiconStats() {
  return {
    version: LEXICON_VERSION, entities: ENTITIES.size, entityNames: ENTITY_NAMES.size, rules: RULES.length, rulePhrases: RULE_PHRASES.size,
    terms: TERMS.size, prefixes: PREFIXES.length, compactNames: COMPACT_NAMES.size, skeletonNames: SKELETON_NAMES.size,
  };
}
