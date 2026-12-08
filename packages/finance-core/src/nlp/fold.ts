// Text folding and phrase matching for the financial lexicon (schema/nlp). Ported line for line to
// app/services/finance/nlp/fold.rb; both replay fixtures/nlp/fold-cases.json. Keep them in step.
//
// Folding (lexicon rule F1) turns a description and a lexicon phrase into the same comparable form:
// NFKC, lower case, Latin diacritics and apostrophes removed, "&" between letters dropped ("AT&T" -> "att"),
// everything that is not a letter or digit turned into one space, a space put between CJK and Latin text
// and between letters and a run of four or more digits ("ADS4412887120" -> "ads 4412887120").

const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}";
const CJK_CHAR = new RegExp(`[${CJK}]`, "u");
const CJK_THEN_LATIN = new RegExp(`([${CJK}ー])(?=[a-z0-9])`, "gu");
const LATIN_THEN_CJK = new RegExp(`([a-z0-9])(?=[${CJK}])`, "gu");

export function fold(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .normalize("NFC")
    .replace(/['’`´]/g, "")
    .replace(/([a-z0-9])&(?=[a-z0-9])/g, "$1")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(CJK_THEN_LATIN, "$1 ")
    .replace(LATIN_THEN_CJK, "$1 ")
    .replace(/([a-z])(?=\d{4})/g, "$1 ")
    .replace(/(\d{4})(?=[a-z])/g, "$1 ")
    .replace(/ +/g, " ")
    .trim();
}

export const hasCjk = (text: string) => CJK_CHAR.test(text);

export interface Token { text: string; start: number; end: number }

/** The words of a folded string with their character offsets. */
export function tokenize(folded: string): Token[] {
  const tokens: Token[] = [];
  let offset = 0;
  for (const text of folded.split(" ")) {
    if (text !== "") tokens.push({ text, start: offset, end: offset + text.length });
    offset += text.length + 1;
  }
  return tokens;
}

export interface Hit<T> { start: number; end: number; phrase: string; payload: T }

/**
 * A set of lexicon phrases that can be searched for in a folded string. A Latin phrase matches whole words
 * in sequence; a phrase that contains CJK text matches as a substring, because CJK text has no spaces.
 */
export class PhraseSet<T> {
  private latin = new Map<string, Array<{ words: string[]; phrase: string; payload: T }>>();
  private cjk = new Map<string, Array<{ phrase: string; payload: T }>>();
  private cjkLengths: number[] = [];
  size = 0;

  /** Adds a phrase as people write it. Returns its folded form ("" when nothing is left to match). */
  add(raw: string, payload: T): string {
    const phrase = fold(raw);
    if (phrase === "") return phrase;
    this.size++;
    if (hasCjk(phrase)) {
      const list = this.cjk.get(phrase) ?? this.cjk.set(phrase, []).get(phrase)!;
      list.push({ phrase, payload });
      if (!this.cjkLengths.includes(phrase.length)) this.cjkLengths = [...this.cjkLengths, phrase.length].sort((a, b) => b - a);
    } else {
      const words = phrase.split(" ");
      const list = this.latin.get(words[0]) ?? this.latin.set(words[0], []).get(words[0])!;
      list.push({ words, phrase, payload });
    }
    return phrase;
  }

  /** Every occurrence, in the order found (by start, longer first at one start for CJK; unordered for callers). */
  find(folded: string, tokens: readonly Token[]): Array<Hit<T>> {
    const hits: Array<Hit<T>> = [];
    for (let index = 0; index < tokens.length; index++) {
      const candidates = this.latin.get(tokens[index].text);
      if (!candidates) continue;
      for (const candidate of candidates) {
        const count = candidate.words.length;
        if (index + count > tokens.length) continue;
        let same = true;
        for (let offset = 1; offset < count; offset++) {
          if (tokens[index + offset].text !== candidate.words[offset]) { same = false; break; }
        }
        if (same) hits.push({ start: tokens[index].start, end: tokens[index + count - 1].end, phrase: candidate.phrase, payload: candidate.payload });
      }
    }
    if (this.cjkLengths.length && hasCjk(folded)) {
      for (let start = 0; start < folded.length; start++) {
        if (folded[start] === " ") continue;
        for (const length of this.cjkLengths) {
          if (start + length > folded.length) continue;
          const found = this.cjk.get(folded.substr(start, length));
          if (found) for (const entry of found) hits.push({ start, end: start + length, phrase: entry.phrase, payload: entry.payload });
        }
      }
    }
    return hits;
  }
}

/** Letters and digits only: "trader joes" -> "traderjoes". */
export const compact = (folded: string) => folded.replace(/ /g, "");

const CONFUSIONS: Record<string, string> = { "0": "o", "1": "l", i: "l", "5": "s", "8": "b", "7": "t", "2": "z", "6": "g", "9": "g" };

/**
 * A compact string with the characters OCR confuses mapped to one representative, so "wh0le f00ds",
 * "chlpotle" and "pharrnacy" compare equal to the names they came from.
 */
export function ocrSkeleton(compacted: string): string {
  let result = "";
  for (const char of compacted) result += CONFUSIONS[char] ?? char;
  return result.replace(/rn/g, "m").replace(/vv/g, "w");
}

/** Optimal string alignment distance (insert, delete, substitute, swap neighbours), capped at `limit` + 1. */
export function editDistance(left: string, right: string, limit: number): number {
  const a = [...left], b = [...right];
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous2: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, previous2[j - 2] + 1);
      current.push(value);
      if (value < best) best = value;
    }
    if (best > limit) return limit + 1;
    previous2 = previous;
    previous = current;
  }
  return Math.min(previous[b.length], limit + 1);
}
