// A complete server-issued replacement for the previous engine-v1 cache. Categories
// travel by stable built-in key. Books keep user-authored rules separately.
export interface KnowledgeSnapshot {
  digest?: string;
  schema: number;
  owner: string;
  version: number;
  global_version?: number;
  /** source: "personal" (approved personal learning) | "public" (reviewed); override: a reviewed decision outranking System 0. */
  rules: Array<{ merchant: string; key: string; expires: number; source?: "personal" | "public"; override?: boolean }>;
}

export function parseKnowledge(value: unknown, owner: string | null): KnowledgeSnapshot | null {
  if (!value || typeof value !== "object" || !owner) return null;
  const data = value as Partial<KnowledgeSnapshot>;
  if ("base" in data || (data.digest !== undefined && (typeof data.digest !== "string" || !/^[a-f0-9]{64}$/.test(data.digest)))) return null;
  if (data.global_version !== undefined && (!Number.isSafeInteger(data.global_version) || data.global_version < 0)) return null;
  if (data.owner !== owner || !Number.isSafeInteger(data.version) || data.version! < 0 ||
      data.schema !== 1 || !Array.isArray(data.rules) || data.rules.length > 512) return null;
  const seen = new Set<string>();
  for (const rule of data.rules) {
    if (!rule || typeof rule.merchant !== "string" || !/^[a-z][a-z &'-]{2,78}[a-z]$/.test(rule.merchant) ||
        typeof rule.key !== "string" || !/^[a-z][a-z0-9_.-]{0,79}$/.test(rule.key) ||
        !Number.isSafeInteger(rule.expires) || seen.has(rule.merchant) ||
        (rule.source !== undefined && rule.source !== "personal" && rule.source !== "public") ||
        (rule.override !== undefined && (rule.override !== true || rule.source === "personal"))) return null;
    seen.add(rule.merchant);
  }
  return data as KnowledgeSnapshot;
}

/** Resolve an authenticated delta before opening SQLite's replacement transaction. */
export function expandKnowledge(value: unknown, cached?: KnowledgeSnapshot | null): unknown {
  if (!value || typeof value !== "object" || !("base" in value)) return value;
  const delta = value as KnowledgeSnapshot & { base: number; removed: string[] };
  if (!cached || delta.base !== cached.version || delta.owner !== cached.owner || delta.schema !== 1 ||
      !Number.isSafeInteger(delta.version) || delta.version < delta.base || !Array.isArray(delta.removed) ||
      delta.removed.length > 512 || !Array.isArray(delta.rules) || delta.rules.length > 512) throw new Error("Invalid knowledge delta");
  const rules = new Map(cached.rules.map(rule => [rule.merchant, rule]));
  for (const key of delta.removed) rules.delete(key);
  for (const rule of delta.rules) rules.set(rule.merchant, rule);
  const next = parseKnowledge({ schema: delta.schema, version: delta.version, owner: delta.owner,
    digest: delta.digest, rules: [...rules.values()] }, cached.owner);
  if (!next) throw new Error("Invalid knowledge snapshot");
  return next;
}
