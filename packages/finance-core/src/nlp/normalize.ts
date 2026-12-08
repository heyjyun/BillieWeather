// Transaction description normalization: what a bank, card issuer, payment app, OCR pass or a person
// wrote, taken apart into the channel, the payment processor, the merchant text, the store number, the
// region and the reference codes. The original is never changed and every step is recorded.
// Ruby port: app/services/finance/nlp/normalize.rb (fixtures/nlp/engine-cases.json).
import { fold, tokenize, type Token } from "./fold";
import { PREFIXES, type Prefix } from "./lexicon";

export const MAX_DESCRIPTION = 512;

export interface Normalized {
  /** Exactly what was given. */
  original: string;
  /** Control and format characters removed, spaces collapsed, at most MAX_DESCRIPTION characters. */
  clean: string;
  /** Folded form of `clean` (fold.ts) that every lexicon lookup runs on. */
  folded: string;
  tokens: Token[];
  /** Character offset in `folded` where the merchant text starts (after channel and processor prefixes). */
  merchantStart: number;
  /** Offsets that count as "the start of the merchant text": 0 and the end of every prefix removed. */
  boundaries: number[];
  channel: string | null;
  processor: Prefix | null;
  /** Folded merchant text without numbers and reference codes: what an unknown merchant is called. */
  merchantText: string;
  storeNumber: string | null;
  /** US state or country code printed at the end of the line, upper case. */
  region: string | null;
  /** Numbers and codes that identify the transaction, not the merchant. */
  references: string[];
  truncated: boolean;
  /** What was done, in order, for explanations and audits. */
  steps: string[];
}

const STATES = new Set(("al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc " +
  "on qc bc ab mb sk ns nb nl pe").split(" "));
const COUNTRIES = new Set("us usa gb uk jp cn hk tw sg au nz ca mx de fr es it nl ie kr in br my th ph id".split(" "));
// Words that never name a merchant on their own.
const FILLER = new Set("www com net org inc llc ltd co corp the of and at in on to from for online web id ppd card ref help http https".split(" "));

const isNumber = (text: string) => /^\d+$/.test(text);
/** A reference code: letters and digits mixed ("2k4tt91a0", "f12544", "q35"), not a word. */
const isCode = (text: string) => /\d/.test(text) && /[a-z]/.test(text) && (text.length >= 5 || /^[a-z]{1,2}\d{2,}$/.test(text) || /^\d{2,}[a-z]{1,2}$/.test(text));

/** Removes characters that are never part of a description and bounds its length. */
export function cleanDescription(original: string): { clean: string; truncated: boolean } {
  const collapsed = original.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]+/gu, " ").replace(/\s+/gu, " ").trim();
  const chars = [...collapsed];
  return chars.length > MAX_DESCRIPTION ? { clean: chars.slice(0, MAX_DESCRIPTION).join("").trim(), truncated: true } : { clean: collapsed, truncated: false };
}

export function normalizeDescription(original: string): Normalized {
  const steps: string[] = [];
  const { clean, truncated } = cleanDescription(typeof original === "string" ? original : "");
  if (clean !== original) steps.push(truncated ? "cleaned and truncated" : "cleaned");
  // Fold each part between "*" separately so the position of every star survives folding.
  let folded = "";
  const stars: number[] = [];
  for (const [index, part] of clean.split("*").entries()) {
    const piece = fold(part);
    if (index > 0) stars.push(folded.length);
    if (piece !== "") folded += (folded === "" ? "" : " ") + piece;
  }
  const tokens = tokenize(folded);

  let merchantStart = 0;
  const boundaries = [0];
  let channel: string | null = null;
  let processor: Prefix | null = null;
  for (let round = 0; round < 4; round++) {
    const rest = folded.slice(merchantStart);
    const star = stars.find((offset) => offset > merchantStart);
    const beforeStar = star === undefined ? null : folded.slice(merchantStart, star).trim();
    const match = PREFIXES.find(({ form, cjk, star: needsStar, prefix }) => {
      if (prefix.type === "processor" && processor !== null) return false; // one processor; channels may repeat
      if (needsStar) return beforeStar === form;
      if (cjk) return rest.startsWith(form) && rest.length > form.length;
      return rest.startsWith(`${form} `) && rest.length > form.length + 1;
    });
    if (!match) break;
    const consumed = match.star ? star! : merchantStart + match.form.length;
    merchantStart = consumed;
    while (folded[merchantStart] === " ") merchantStart++;
    boundaries.push(merchantStart);
    if (match.prefix.type === "channel") {
      channel ??= match.prefix.id;
      steps.push(`channel ${match.prefix.id}: "${match.form}"`);
    } else {
      processor = match.prefix;
      steps.push(`processor ${match.prefix.id}: "${match.form}"`);
    }
  }

  const merchantTokens = tokens.filter((token) => token.start >= merchantStart);
  const references = tokens.filter((token) => (isNumber(token.text) && token.text.length >= 4) || isCode(token.text)).map((token) => token.text);
  const storeMatch = clean.match(/#\s?(\d{2,})/);
  const storeNumber = storeMatch ? storeMatch[1] : null;
  let region: string | null = null;
  const words = merchantTokens.filter((token) => !isNumber(token.text) && !isCode(token.text)).map((token) => token.text);
  if (words.length >= 3) {
    const last = words[words.length - 1];
    if (STATES.has(last) || COUNTRIES.has(last)) {
      region = last.toUpperCase();
      words.pop();
      steps.push(`region ${region}`);
    }
  }
  if (storeNumber) steps.push(`store number ${storeNumber}`);
  if (references.length) steps.push(`references ${references.length}`);
  const merchantText = words.filter((word) => !FILLER.has(word)).join(" ");
  return { original, clean, folded, tokens, merchantStart, boundaries, channel, processor, merchantText, storeNumber, region, references, truncated, steps };
}
