// Reports 2.0 — the facts digest recorded in every Result/snapshot: sha256 (lowercase hex) of the canonical
// JSON of the facts. Canonical = object keys sorted by UTF-16 code unit, no whitespace, `undefined` members
// dropped, arrays kept in order, numbers as JSON.stringify writes them. Uses WebCrypto (globalThis.crypto.subtle),
// available in browsers, the Tauri WebView and Node ≥ 19 / Vitest.

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    return text === undefined ? "null" : text;
  }
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("webcrypto_unavailable");
  const hash = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function factsDigest(facts: unknown): Promise<string> {
  return sha256Hex(canonicalJson(facts));
}
