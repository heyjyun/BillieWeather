// Entry point: `buildCorpus("dev")` returns the deterministic dev split. Held-out families register in families-heldout.ts, blind ones in families-blind.ts.
import { CORRUPTORS } from "./corrupt";
import { DEV_FAMILIES } from "./families-dev";
import { BLIND_FAMILIES } from "./families-blind";
import { BLIND2_FAMILIES } from "./families-blind2";
import { HELDOUT_FAMILIES } from "./families-heldout";
import { SEED_BASE, type Family } from "./family";
import { hashString, makePrng } from "./prng";
import { finish, type Draft } from "./render";
import type { H1Case, H1Corruption, H1Split } from "./types";

export type { Family } from "./family";
export type { H1Case } from "./types";

export const CLEAN_SEEDS = 6;
const EFFECTIVE_PER_FAMILY = 8;
const ALL_CORRUPTIONS = Object.keys(CORRUPTORS) as H1Corruption[];

function corrupted(base: Draft, name: H1Corruption, severity: 1 | 2, tag: string): Draft {
  return CORRUPTORS[name](base, makePrng(hashString(`${tag}/${name}-${severity}`)), { severity });
}

/** Blind split: a page that is ambiguous by construction never gets a better support level than "ambiguous", whatever the corruptions did. */
function floorSupport(d: Draft): Draft {
  if (!d.truth.inherentlyAmbiguous || d.truth.support === "ambiguous" || d.truth.support === "unrecoverable") return d;
  return { ...d, truth: { ...d.truth, support: "ambiguous" } };
}
const fin = (d: Draft): H1Case => finish(floorSupport(d));

function buildFamily(split: H1Split, family: Family, familyIndex: number): H1Case[] {
  const clean: Draft[] = Array.from({ length: CLEAN_SEEDS }, (_, k) => {
    const draft = family.build(makePrng(SEED_BASE[split] + familyIndex * 1000 + k), k);
    return { ...draft, split, id: `${split}/${family.name}/s${k}` };
  });
  const out: H1Case[] = clean.map(fin);
  const withId = (base: Draft, suffix: string, result: Draft): H1Case => fin({ ...result, id: `${base.id}/${suffix}` });

  // Each family gets EFFECTIVE_PER_FAMILY corruptions, starting at a family-specific place in the ring so every corruption is used somewhere.
  const effective: Array<{ name: H1Corruption; seed: number }> = [];
  for (let step = 0; step < ALL_CORRUPTIONS.length && effective.length < EFFECTIVE_PER_FAMILY; step++) {
    const name = ALL_CORRUPTIONS[(familyIndex * 3 + step) % ALL_CORRUPTIONS.length];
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
  // Two-corruption combinations on seeds that already took the first one.
  for (let c = 0; c + 1 < effective.length && c < 4; c += 2) {
    const [a, b] = [effective[c], effective[c + 1]];
    const base = clean[a.seed];
    const first = corrupted(base, a.name, 1, base.id);
    const second = corrupted(first, b.name, c === 0 ? 1 : 2, `${base.id}+`);
    if (first !== base && second !== first) out.push(withId(base, `${a.name}-1+${b.name}-${c === 0 ? 1 : 2}`, second));
  }
  return out;
}

export function buildCorpus(split: H1Split): H1Case[] {
  const families = split === "dev" ? DEV_FAMILIES : split === "heldout" ? HELDOUT_FAMILIES : split === "blind" ? BLIND_FAMILIES : BLIND2_FAMILIES;
  return families.flatMap((family, index) => buildFamily(split, family, index));
}

export { DEV_FAMILIES, HELDOUT_FAMILIES, BLIND_FAMILIES, BLIND2_FAMILIES };
