// Replays fixtures/nlp/language-cases.json (hand-written; the Ruby port replays the same file). ADR-007.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { detectLanguage } from "../../src/nlp";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, "../../fixtures/nlp/language-cases.json"), "utf8")) as { cases: Array<{ text: string; lang: string; script: string; language: string }> };

describe("detectLanguage", () => {
  for (const item of fixture.cases) {
    it(`${JSON.stringify(item.text)} -> ${item.language}`, () => {
      expect(detectLanguage(item.text)).toEqual({ lang: item.lang, script: item.script, language: item.language });
    });
  }

  it("keeps the original en/zh/mixed class for the dev and validation descriptions", () => {
    for (const name of ["dev", "validation"]) {
      const lines = readFileSync(join(here, "../../../../tools/nlp-bench/corpus", `${name}.jsonl`), "utf8").split("\n").filter(Boolean);
      for (const row of lines.map((line) => JSON.parse(line))) expect(detectLanguage(row.description).lang).toBe(row.lang);
    }
  });

  // The held-out set is frozen and its `lang` labels were written by hand, not derived. These five are labelled
  // differently from the rule (Korean and Japanese text labelled "en", Chinese with Latin letters labelled "zh").
  it("differs from the frozen held-out labels only on the five known hand-labelled lines", () => {
    const lines = readFileSync(join(here, "../../../../tools/nlp-bench/corpus/heldout.jsonl"), "utf8").split("\n").filter(Boolean);
    const different = lines.map((line) => JSON.parse(line)).filter((row) => detectLanguage(row.description).lang !== row.lang).map((row) => row.id);
    expect(different).toEqual(["h0061", "h0101", "h0233", "h0235", "h0238"]);
  });
});
