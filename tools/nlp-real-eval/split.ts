// Deterministic dev / validation / held-out split by merchant key, so one merchant never straddles splits.
// The key is deliberately independent of the engine (a lexicon change must not move rows between splits) and
// of the exact text (store numbers, cities, processors do not matter).
import { createHash } from "node:crypto";

export type Split = "dev" | "validation" | "held-out";
export const SPLIT_SALT = "billie-real-eval-v1";
/** Share of merchant keys per split, in percent: 60 dev, 20 validation, 20 held-out. */
export const SPLIT_CUTS = { dev: 60, validation: 80 } as const;

const PROCESSOR_PREFIX = /^(?:sq\s*\*|tst\s*\*|sp\s*\*|pp\s*\*|paypal\s*\*|pos\s+(?:purchase|debit)?|purchase\s+authorized\s+on\s+\d+\/\d+|debit card purchase|card purchase|recurring payment|checkcard|visa purchase|ach\s+(?:debit|credit)|支付宝\s*[-－—]|微信支付\s*[-－—]|财付通\s*[-－—]|云闪付\s*[-－—]|支付宝|微信支付|财付通)\s*/i;
const STOP = new Set(["the", "and", "of", "inc", "llc", "ltd", "co", "corp", "store", "shop", "online", "www", "com", "us", "usa", "pos", "debit", "credit", "card", "purchase", "payment"]);

/** The grouping key of a description: first informative word (Latin; coarse on purpose, so that "uber eats" and "uber trip" share a split and a city after the name cannot split a merchant), or the first four characters (CJK). */
export function merchantKey(description: string): string {
  let text = description.normalize("NFKC").toLowerCase().trim();
  for (let i = 0; i < 3; i++) { const next = text.replace(PROCESSOR_PREFIX, ""); if (next === text) break; text = next; }
  const han = text.match(/[㐀-鿿぀-ヿ가-힯]{2,}/u);
  if (han && !/[a-z]{3,}/.test(text.slice(0, han.index))) return Array.from(han[0]).slice(0, 4).join("");
  const words = (text.match(/[\p{L}][\p{L}'&]*/gu) ?? []).filter((word) => word.length > 1 && !STOP.has(word) && !/^(?:xx+|0+)$/.test(word));
  return words[0] || "(none)";
}

export function bucketOf(key: string, salt = SPLIT_SALT): number {
  const digest = createHash("sha256").update(`${salt}\u0000${key}`).digest();
  return digest.readUInt32BE(0) % 100;
}

export function splitOf(description: string, salt = SPLIT_SALT): Split {
  const bucket = bucketOf(merchantKey(description), salt);
  return bucket < SPLIT_CUTS.dev ? "dev" : bucket < SPLIT_CUTS.validation ? "validation" : "held-out";
}
