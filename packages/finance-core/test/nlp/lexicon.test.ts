// The lexicon files must be internally consistent: a conflicting or malformed entry fails here instead of
// silently changing classifications (schema/nlp/manifest.json).
import { lexiconStats, validateLexicon } from "../../src/nlp";

describe("financial lexicon", () => {
  it("has no validation problems", () => {
    expect(validateLexicon()).toEqual([]);
  });

  it("is loaded", () => {
    const stats = lexiconStats();
    expect(stats.entities).toBeGreaterThan(200);
    expect(stats.entityNames).toBeGreaterThan(2000);
    expect(stats.rules).toBeGreaterThan(20);
    expect(stats.terms).toBeGreaterThan(800);
  });
});
