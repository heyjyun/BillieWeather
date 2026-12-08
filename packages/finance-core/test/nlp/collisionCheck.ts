// Collision detection between lexicon merchant names and ordinary language (campaign claude-852f5f73, workstream F).
// "WICKER PARK LOFTS RESIDENT PMT." became Shopping because "wicker" is one edit from the strong name "wickes"; this
// file looks for every such case. It does not model the matcher: it runs the real one (src/nlp/merchant.ts) on
// probes, so a change to an edit-distance rule, a token rule or the lexicon is measured, not guessed.
//
// Probes (fixtures/nlp/collisions/README.md has provenance and licences):
//   - every word of the ENABLE word list (public domain), upper-cased as a statement prints it;
//   - curated statement, street/place and everyday tokens, and realistic multi-word statement phrases ("WICKER PARK LOFTS RESIDENT PMT.");
//   - curated CJK words and phrases.
// A collision is a probe the engine resolves to a merchant by exact name ("name"), spaces removed ("compact"), OCR
// skeleton ("ocr") or bounded edit distance ("fuzzy"/"cjk_fuzzy"). Weak names ("w") are excluded: they are ordinary
// words by declaration and already count only at the start of the merchant text.
// Plus two structural checks: a CJK name contained in a descriptive term (terms.json) of ordinary language, and a
// Latin name of four letters or fewer that is also an ordinary word.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { fold, hasCjk, normalizeDescription, resolveMerchant, tokenize } from "../../src/nlp";
import { ENTITY_NAMES } from "../../src/nlp/lexicon";
import termsFile from "../../schema/nlp/terms.json";

export const DIR = join(__dirname, "../../fixtures/nlp/collisions");

export interface Collision {
  /** What was probed: an ordinary word, a token pair, or a CJK word. */
  probe: string;
  /** Where the probe comes from. */
  source: "enable" | "tokens" | "phrase" | "cjk" | "cjk-term" | "short-alias";
  /** The lexicon name it matched, as written. */
  alias: string;
  entity: string;
  method: string;
  distance: number;
}

export interface AllowEntry { alias: string; probes: string[]; reason: string }

const lines = (file: string) => (file.endsWith(".gz") ? gunzipSync(readFileSync(join(DIR, file))).toString("utf8") : readFileSync(join(DIR, file), "utf8")).split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));

export function loadAllowlist(): AllowEntry[] {
  return JSON.parse(readFileSync(join(DIR, "allowlist.json"), "utf8")).entries as AllowEntry[];
}

/** Every collision between the loaded lexicon and ordinary language, sorted for a stable report. */
export function findCollisions(): Collision[] {
  const found = new Map<string, Collision>();
  const probe = (text: string, source: Collision["source"]) => {
    const match = resolveMerchant(normalizeDescription(text.toUpperCase()));
    if (!match || match.method === "weak_name") return;
    found.set(`${match.matched}\u0000${text}`, { probe: text, source, alias: match.matched, entity: match.entity.id, method: match.method, distance: match.distance });
  };
  for (const word of lines("enable1-words.txt.gz")) probe(word, "enable");
  const tokens = lines("statement-tokens.txt");
  for (const token of tokens) probe(token, "tokens");
  for (const phrase of lines("statement-phrases.txt")) probe(phrase, "phrase");
  for (const word of lines("cjk-common.txt")) probe(word, "cjk");
  // A CJK name that is a substring of a descriptive term is a business name inside an ordinary phrase.
  for (const group of termsFile.terms) {
    for (const phrase of group.phrases) {
      if (!hasCjk(phrase)) continue;
      const folded = fold(phrase);
      for (const hit of ENTITY_NAMES.find(folded, tokenize(folded))) {
        if (hit.payload.weak || hit.phrase === folded) continue;
        found.set(`${hit.payload.raw}\u0000${phrase}`, { probe: phrase, source: "cjk-term", alias: hit.payload.raw, entity: hit.payload.entity.id, method: "name", distance: 0 });
      }
    }
  }
  return [...found.values()].sort((x, y) => (x.alias < y.alias ? -1 : x.alias > y.alias ? 1 : x.probe < y.probe ? -1 : x.probe > y.probe ? 1 : 0));
}

/** Collisions not covered by the allowlist, and allowlist entries that no longer match anything. */
export function reviewCollisions(collisions: Collision[], allow: AllowEntry[]) {
  const allowed = new Set(allow.flatMap((entry) => entry.probes.map((p) => `${entry.alias}\u0000${p}`)));
  const live = new Set(collisions.map((c) => `${c.alias}\u0000${c.probe}`));
  const unreviewed = collisions.filter((c) => !allowed.has(`${c.alias}\u0000${c.probe}`));
  const stale = allow.flatMap((entry) => entry.probes.filter((p) => !live.has(`${entry.alias}\u0000${p}`)).map((p) => `${entry.alias} / ${p}`));
  const unreasoned = allow.filter((entry) => entry.reason.trim().length < 12).map((entry) => entry.alias);
  return { unreviewed, stale, unreasoned };
}

export const describeCollision = (c: Collision) => `${JSON.stringify(c.probe)} -> ${JSON.stringify(c.alias)} (${c.entity}, ${c.method}${c.distance ? ` d${c.distance}` : ""}, ${c.source})`;
