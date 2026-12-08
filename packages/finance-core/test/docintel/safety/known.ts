// The data H2 may look at while it is being built. The blind split is deliberately not reachable from here:
// this file imports the dev and held-out families directly instead of going through corpus/index.ts.
//
//   regression   H1's dev and held-out splits, byte-identical to buildCorpus("dev" | "heldout"). Known, tuned on.
//   calibration  the same 30 families with fresh seeds (documents never generated before): same layouts and wording,
//                new content and new corruption draws. Used to observe error frequencies per evidence tier.
//                It shares layouts with the regression data, so it says nothing about unseen layouts.
import { CORRUPTORS } from "../corpus/corrupt";
import { DEV_FAMILIES } from "../corpus/families-dev";
import { HELDOUT_FAMILIES } from "../corpus/families-heldout";
import { BLIND_FAMILIES } from "../corpus/families-blind";
import type { Family } from "../corpus/family";
import { hashString, makePrng } from "../corpus/prng";
import { finish as finishDraft, type Draft } from "../corpus/render";
import type { H1Case, H1Corruption } from "../corpus/types";

const CLEAN_SEEDS = 6;
const EFFECTIVE_PER_FAMILY = 8;
const ALL = Object.keys(CORRUPTORS) as H1Corruption[];
// blind-1 was run blind once for H2 (h2-blind-d3c6954b.json) and is known regression data from H3 on.
export const KNOWN_SEED_BASE = { dev: 10_000, heldout: 900_000, blind: 5_000_000, "calib-dev": 3_000_000, "calib-heldout": 3_500_000, "calib-blind": 5_500_000 } as const;
export type KnownSet = keyof typeof KNOWN_SEED_BASE;

const corrupted = (base: Draft, name: H1Corruption, severity: 1 | 2, tag: string): Draft => CORRUPTORS[name](base, makePrng(hashString(`${tag}/${name}-${severity}`)), { severity });

// Same construction as corpus/index.ts buildFamily (checked by known.test.ts against buildCorpus for dev and heldout).
function buildFamily(label: string, seedBase: number, family: Family, familyIndex: number): H1Case[] {
  const split = (label.startsWith("calib") ? "dev" : label) as Draft["split"];
  // As in corpus/index.ts: a page that is ambiguous by construction never has better support than "ambiguous".
  const finish = (draft: Draft): H1Case => finishDraft(draft.truth.inherentlyAmbiguous && draft.truth.support !== "ambiguous" && draft.truth.support !== "unrecoverable" ? { ...draft, truth: { ...draft.truth, support: "ambiguous" } } : draft);
  const clean: Draft[] = Array.from({ length: CLEAN_SEEDS }, (_, k) => ({ ...family.build(makePrng(seedBase + familyIndex * 1000 + k), k), split, id: `${label}/${family.name}/s${k}` }));
  const out: H1Case[] = clean.map(finish);
  const withId = (base: Draft, suffix: string, result: Draft): H1Case => finish({ ...result, id: `${base.id}/${suffix}` });
  const effective: Array<{ name: H1Corruption; seed: number }> = [];
  for (let step = 0; step < ALL.length && effective.length < EFFECTIVE_PER_FAMILY; step++) {
    const name = ALL[(familyIndex * 3 + step) % ALL.length];
    for (let attempt = 0; attempt < 3; attempt++) {
      const seed = (effective.length + attempt) % CLEAN_SEEDS;
      const base = clean[seed];
      const [one, two] = [corrupted(base, name, 1, base.id), corrupted(base, name, 2, base.id)];
      if (one === base) continue;
      out.push(withId(base, `${name}-1`, one));
      if (two !== base) out.push(withId(base, `${name}-2`, two));
      effective.push({ name, seed });
      break;
    }
  }
  for (let c = 0; c + 1 < effective.length && c < 4; c += 2) {
    const [a, b] = [effective[c], effective[c + 1]];
    const base = clean[a.seed];
    const first = corrupted(base, a.name, 1, base.id);
    const second = corrupted(first, b.name, c === 0 ? 1 : 2, `${base.id}+`);
    if (first !== base && second !== first) out.push(withId(base, `${a.name}-1+${b.name}-${c === 0 ? 1 : 2}`, second));
  }
  return out;
}

export function buildKnown(set: KnownSet): H1Case[] {
  const families = set === "dev" || set === "calib-dev" ? DEV_FAMILIES : set === "blind" || set === "calib-blind" ? BLIND_FAMILIES : HELDOUT_FAMILIES;
  return families.flatMap((family, index) => buildFamily(set, KNOWN_SEED_BASE[set], family, index));
}
