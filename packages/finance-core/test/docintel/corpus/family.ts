import type { Prng } from "./prng";
import type { Draft } from "./render";
import type { H1DocType } from "./types";

/**
 * A layout family. `build` returns the clean document for one seed; `ordinal` is the seed's index within the family (0, 1, 2, ...)
 * so a family can walk through its languages deterministically instead of hoping the PRNG visits every one.
 */
export interface Family {
  name: string;
  docType: H1DocType;
  build(prng: Prng, ordinal: number): Draft;
}

/** Disjoint seed ranges: a held-out family can never reproduce a dev document. Seed = base + familyIndex * 1000 + ordinal. */
export const SEED_BASE = { dev: 10_000, heldout: 900_000, blind: 5_000_000, blind2: 7_000_000 } as const;
