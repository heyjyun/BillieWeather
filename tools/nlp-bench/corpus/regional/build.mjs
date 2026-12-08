// Builds regional-dev.jsonl and regional-heldout.jsonl from their .src.txt files and validates every case against
// the taxonomy (same checks as ../../build-corpus.mjs). Usage: node tools/nlp-bench/corpus/regional/build.mjs
// Source format: region | description | amountMinor | accountType | source | key | accept | kind | merchant | tags | language(optional)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { problems, language } from "../../build-corpus.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const REGIONS = ["US", "CN", "HKMO", "TW", "JP", "KR", "UK", "EU", "PROC", "BANK"];
const PROVENANCE = "synthetic, written by claude-852f5f73-regional from public naming conventions";
const blank = (value) => (value === "-" || value === "" ? null : value);
const list = (value) => (blank(value) === null ? [] : value.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "-" && entry !== ""));

for (const [name, prefix] of [["regional-dev", "rd"], ["regional-heldout", "rh"]]) {
  const lines = readFileSync(join(here, `${name}.src.txt`), "utf8").split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
  const cases = lines.map((line, index) => {
    const parts = line.split(" | ").map((part) => part.trim());
    if (parts.length !== 10 && parts.length !== 11) throw new Error(`${name} line ${index + 1}: expected 10 or 11 fields, got ${parts.length}: ${line}`);
    const [region, description, amount, accountType, source, key, accept, kind, merchant, tags, lang] = parts;
    if (!REGIONS.includes(region)) throw new Error(`${name} line ${index + 1}: region ${region}`);
    return {
      id: `${prefix}${String(index + 1).padStart(4, "0")}`, region, description, amountMinor: Number(amount), accountType: blank(accountType), source,
      lang: language(description), ...(lang ? { language: lang } : {}),
      expect: { key: blank(key), accept: list(accept), kind, merchant: blank(merchant) }, tags: list(tags), provenance: PROVENANCE,
    };
  });
  const found = cases.flatMap(problems);
  if (new Set(cases.map((item) => item.description + item.amountMinor + item.region)).size !== cases.length) found.push("duplicate (region, description, amount)");
  if (found.length) throw new Error(found.join("\n"));
  writeFileSync(join(here, `${name}.jsonl`), cases.map((item) => JSON.stringify(item)).join("\n") + "\n");
  const counts = REGIONS.map((region) => `${region} ${cases.filter((item) => item.region === region).length}`).join(", ");
  console.log(`${name}: ${cases.length} cases (${counts})`);
}
