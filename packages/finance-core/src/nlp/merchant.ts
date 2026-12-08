// Merchant entity resolution: which business a normalized description names. Four methods, cheapest and
// most certain first: a lexicon name (exact words), the same name written without spaces, the name with
// OCR character confusions undone, and a bounded edit distance. Each reports how it matched.
// Ruby port: app/services/finance/nlp/merchant.rb.
import { compact, editDistance, ocrSkeleton, type Hit } from "./fold";
import { CJK_WILD, CJK_WILD_LENGTHS, COMPACT_NAMES, ENTITY_NAMES, FUZZY_NAMES, MIN_COMPACT, MIN_FUZZY, MIN_SHORT_SKELETON, SHORT_SKELETON_NAMES, SKELETON_NAMES, type Entity, type EntityName } from "./lexicon";
import type { Normalized } from "./normalize";

export type MerchantMethod = "name" | "weak_name" | "compact" | "ocr" | "fuzzy" | "cjk_fuzzy";

export interface MerchantMatch {
  entity: Entity;
  /** The business: the entity's name, or the matched name for a group entity. */
  name: string;
  method: MerchantMethod;
  /** Evidence strength, not a probability (manifest.json thresholds). */
  score: number;
  /** The lexicon name that matched, as written in the lexicon. */
  matched: string;
  /** Whether the name stands at the start of the merchant text. */
  atStart: boolean;
  /** Character span of the name in the folded description (internal; not part of the parity contract). */
  span: [number, number] | null;
  /** Edit distance for a fuzzy match. */
  distance: number;
  /** The name is an ordinary word that is also a brand: a descriptive term in the line outranks it. */
  weak: boolean;
}

export const SCORE = { name: 0.95, nameElsewhere: 0.85, weakName: 0.75, compact: 0.9, ocr: 0.85, fuzzy1: 0.72, fuzzy2: 0.6, cjkFuzzy: 0.72, cjkFuzzyShort: 0.6 } as const;

const titleize = (text: string) => text.replace(/(^|[ \-/.])([a-z])/g, (_, lead: string, letter: string) => lead + letter.toUpperCase());

const build = (name: EntityName, method: MerchantMethod, score: number, atStart: boolean, span: [number, number] | null, distance = 0): MerchantMatch => ({
  entity: name.entity, name: name.entity.group ? titleize(name.brand) : name.entity.name, method, score, matched: name.raw, atStart, span, distance, weak: name.weak,
});

/** Lexicon names found in the description, best first: strong before weak, then longer, then earlier. */
function nameHits(normalized: Normalized): Array<Hit<EntityName>> {
  const atStart = (hit: Hit<EntityName>) => Number(normalized.boundaries.includes(hit.start));
  return ENTITY_NAMES.find(normalized.folded, normalized.tokens)
    // A weak name is an ordinary word that is also a brand: it counts only where the merchant text starts.
    .filter((hit) => !hit.payload.weak || normalized.boundaries.includes(hit.start))
    // Strong before weak; the name the line starts with before a name further in ("AUDIBLE*… AMZN.COM/BILL" is
    // Audible, "LABCORP … BURLINGTON NC" is LabCorp); then the longer name ("uber eats" over "uber").
    .sort((a, b) => Number(a.payload.weak) - Number(b.payload.weak) || atStart(b) - atStart(a) || (b.end - b.start) - (a.end - a.start) || a.start - b.start
      || (a.payload.entity.id < b.payload.entity.id ? -1 : a.payload.entity.id > b.payload.entity.id ? 1 : 0));
}

export function resolveMerchant(normalized: Normalized): MerchantMatch | null {
  const hit = nameHits(normalized)[0];
  if (hit) {
    const atStart = normalized.boundaries.includes(hit.start);
    return hit.payload.weak
      ? build(hit.payload, "weak_name", SCORE.weakName, true, [hit.start, hit.end])
      : build(hit.payload, "name", atStart ? SCORE.name : SCORE.nameElsewhere, atStart, [hit.start, hit.end]);
  }
  // The remaining methods look only at the first words of the merchant text, where the name is printed.
  const words = normalized.tokens.filter((token) => token.start >= normalized.merchantStart && !/^\d+$/.test(token.text)).slice(0, 4);
  const windows: Array<{ text: string; span: [number, number]; first: boolean; words: number }> = [];
  for (let start = 0; start < Math.min(words.length, 2); start++) {
    for (let count = 1; count <= 3 && start + count <= words.length; count++) {
      windows.push({ text: words.slice(start, start + count).map((token) => token.text).join(""), span: [words[start].start, words[start + count - 1].end], first: start === 0, words: count });
    }
  }
  for (const window of windows) {
    if (window.text.length < MIN_COMPACT) continue;
    const name = COMPACT_NAMES.get(window.text);
    if (name && (!name.weak || window.first)) return build(name, "compact", name.weak ? SCORE.weakName : SCORE.compact, window.first, window.span);
  }
  for (const window of windows) {
    if (window.text.length < MIN_COMPACT) continue;
    const name = SKELETON_NAMES.get(ocrSkeleton(window.text));
    if (name) return build(name, "ocr", SCORE.ocr, window.first, window.span);
  }
  // A short first word with a digit between its letters ("L0WES") is a misread name, not a word.
  const first = windows[0];
  if (first && first.words === 1 && first.text.length >= MIN_SHORT_SKELETON && first.text.length < MIN_COMPACT && /[a-z]\d+[a-z]/.test(first.text)) {
    const name = SHORT_SKELETON_NAMES.get(ocrSkeleton(first.text));
    if (name) return build(name, "ocr", SCORE.ocr, true, first.span);
  }
  // One misread character in a Chinese name at the start of the merchant text ("肯德墓" for "肯德基"). A
  // three-character name is only suggested: two matching characters are thin evidence.
  const lead = /^\p{Script=Han}+/u.exec(normalized.folded.slice(normalized.merchantStart))?.[0] ?? "";
  for (const length of CJK_WILD_LENGTHS) {
    if (lead.length < length || (length === 3 && lead.length !== 3)) continue;
    const chars = [...lead.slice(0, length)];
    let found: EntityName | null = null, several = false;
    for (let index = 0; index < length; index++) {
      const name = CJK_WILD.get([...chars.slice(0, index), "?", ...chars.slice(index + 1)].join(""));
      if (!name) continue;
      if (found && found.entity.id !== name.entity.id) several = true;
      found ??= name;
    }
    if (found && !several) return build(found, "cjk_fuzzy", length === 3 ? SCORE.cjkFuzzyShort : SCORE.cjkFuzzy, true, [normalized.merchantStart, normalized.merchantStart + length], 1);
  }
  let best: { name: EntityName; distance: number; span: [number, number] } | null = null;
  let tied = false;
  for (const window of windows) {
    if (!window.first || window.text.length < MIN_FUZZY || /\d/.test(window.text)) continue;
    for (const candidate of FUZZY_NAMES.get(ocrSkeleton(window.text)[0]) ?? []) {
      // Words are joined only against a name that itself has several words ("discover e" is not "discovery").
      if (window.words > 1 && candidate.words < window.words) continue;
      // A misread or mistyped name keeps its length; a different length is usually a different word
      // ("discover" / "discovery"), so it is allowed only for long names and a single edit.
      const sameLength = candidate.text.length === window.text.length;
      const limit = sameLength ? (window.text.length >= 11 ? 2 : 1) : window.text.length >= 9 ? 1 : 0;
      if (limit === 0 || Math.abs(candidate.text.length - window.text.length) > 1) continue;
      const distance = editDistance(window.text, candidate.text, limit);
      if (distance > limit) continue;
      if (best === null || distance < best.distance) { best = { name: candidate.name, distance, span: window.span }; tied = false; }
      else if (distance === best.distance && candidate.name.entity.id !== best.name.entity.id) tied = true;
    }
  }
  // Two different businesses at the same distance: not a resolution.
  if (best && !tied) return build(best.name, "fuzzy", best.distance === 1 ? SCORE.fuzzy1 : SCORE.fuzzy2, true, best.span, best.distance);
  return null;
}

/** A display name for a merchant the lexicon does not know: the first words of the merchant text. */
export function unknownMerchantName(normalized: Normalized): string | null {
  const words = normalized.merchantText.split(" ").filter(Boolean).slice(0, 3);
  const text = words.join(" ");
  return compact(text).length >= 2 ? titleize(text) : null;
}
