// Turns corpus/*.src.txt (the compact authoring format, see the header of dev.src.txt) into corpus/*.jsonl
// and validates every case against the taxonomy. Usage: node tools/nlp-bench/build-corpus.mjs
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const taxonomy = JSON.parse(readFileSync(join(here, "../../packages/finance-core/schema/default-categories.json"), "utf8"));
export const KEYS = new Set(taxonomy.categories.flatMap((root) => [root.key, ...(root.children ?? []).map((child) => child.key)]));
export const KINDS = new Set(["expense", "income", "refund", "transfer", "card_payment"]);
export const ACCOUNT_TYPES = new Set(["checking", "savings", "credit_card", "cash", "investment", "loan", null]);
export const SOURCES = new Set(["bank", "card", "ocr", "manual", "processor"]);
export const TAGS = new Set(("common unseen ambiguous processor intl zh mixed ocr abbrev refund transfer card_payment income fee interest loan tax " +
  "investment cash subscription p2p conflict adversarial manual").split(" "));

// Optional finer `language` label on a hand-written case (ADR-007). `lang` stays en | zh | mixed.
export const LANGUAGES = new Set(["en", "latin", "zh", "zh-Hans", "zh-Hant", "ja", "ko", "de", "fr", "es", "it", "pt", "nl", "ru", "cyrillic", "arabic", "other", "und"]);

const cjk = /[㐀-鿿぀-ヿ가-힯]/;
const latin = /[A-Za-z]{2,}/;
export const language = (text) => (cjk.test(text) ? (latin.test(text) ? "mixed" : "zh") : "en");

/** Problems with one case, as strings (empty when valid). */
export function problems(item) {
  const found = [];
  const say = (message) => found.push(`${item.id}: ${message}`);
  if (typeof item.description !== "string") say("description missing");
  if (!Number.isInteger(item.amountMinor)) say("amountMinor is not an integer");
  if (!ACCOUNT_TYPES.has(item.accountType)) say(`accountType ${item.accountType}`);
  if (!SOURCES.has(item.source)) say(`source ${item.source}`);
  const expect = item.expect ?? {};
  if (expect.key !== null && !KEYS.has(expect.key)) say(`key ${expect.key}`);
  for (const key of expect.accept ?? []) if (!KEYS.has(key)) say(`accept ${key}`);
  if (!KINDS.has(expect.kind)) say(`kind ${expect.kind}`);
  if ((expect.kind === "refund" || expect.kind === "income") && !(item.amountMinor > 0)) say("refund/income must be money in");
  if (expect.kind === "expense" && !(item.amountMinor < 0)) say("expense must be money out");
  if (item.language !== undefined && !LANGUAGES.has(item.language)) say(`language ${item.language}`);
  if (!Array.isArray(item.tags) || item.tags.length === 0) say("no tags");
  for (const tag of item.tags ?? []) if (!TAGS.has(tag)) say(`tag ${tag}`);
  return found;
}

const blank = (value) => (value === "-" || value === "" ? null : value);
const list = (value) => (blank(value) === null ? [] : value.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "-" && entry !== ""));

function build(name, prefix) {
  const lines = readFileSync(join(here, "corpus", `${name}.src.txt`), "utf8").split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
  const cases = lines.map((line, index) => {
    const parts = line.split(" | ").map((part) => part.trim());
    if (parts.length !== 9) throw new Error(`${name} line ${index + 1}: expected 9 fields, got ${parts.length}: ${line}`);
    const [description, amount, accountType, source, key, accept, kind, merchant, tags] = parts;
    return {
      id: `${prefix}${String(index + 1).padStart(4, "0")}`, description, amountMinor: Number(amount), accountType: blank(accountType), source,
      lang: language(description), expect: { key: blank(key), accept: list(accept), kind, merchant: blank(merchant) }, tags: list(tags),
    };
  });
  const found = cases.flatMap(problems);
  if (found.length) throw new Error(found.join("\n"));
  writeFileSync(join(here, "corpus", `${name}.jsonl`), cases.map((item) => JSON.stringify(item)).join("\n") + "\n");
  console.log(`${name}: ${cases.length} cases`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of readdirSync(join(here, "corpus")).filter((entry) => entry.endsWith(".src.txt"))) {
    const name = file.replace(/\.src\.txt$/, "");
    build(name, name[0]);
  }
}
