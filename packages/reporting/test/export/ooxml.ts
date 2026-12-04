// Test helpers for OOXML packages: a strict-enough XML well-formedness check (tag balance, attribute
// syntax, entity syntax) and package checks (every part has a content type, every relationship target exists).
import { unzipStored } from "../../src/zip";

export function assertWellFormedXml(xml: string, name = "xml"): void {
  let text = xml.replace(/^﻿/, "");
  text = text.replace(/^<\?xml[^?]*\?>/, "");
  const stack: string[] = [];
  const re = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|<|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g;
  let match: RegExpExecArray | null;
  let roots = 0;
  while ((match = re.exec(text))) {
    if (match[0] === "<") throw new Error(`${name}: malformed tag near ${text.slice(match.index, match.index + 60)}`);
    if (match[0].startsWith("&")) throw new Error(`${name}: bad entity near ${text.slice(match.index, match.index + 30)}`);
    if (!match[2]) continue;
    const [, close, tag, , selfClose] = match;
    if (close) {
      const open = stack.pop();
      if (open !== tag) throw new Error(`${name}: </${tag}> closes <${open}>`);
    } else if (!selfClose) {
      if (!stack.length) roots++;
      stack.push(tag);
    } else if (!stack.length) roots++;
  }
  if (stack.length) throw new Error(`${name}: unclosed ${stack.join(" > ")}`);
  if (roots !== 1) throw new Error(`${name}: ${roots} root elements`);
}

export function openPackage(bytes: Uint8Array): { files: Map<string, Uint8Array>; text: (name: string) => string } {
  const files = unzipStored(bytes);
  const text = (name: string) => {
    const data = files.get(name);
    if (!data) throw new Error(`missing part ${name}`);
    return new TextDecoder().decode(data);
  };
  return { files, text };
}

/** Content types cover every part; every internal relationship target exists; every XML part is well-formed. */
export function assertValidPackage(bytes: Uint8Array): Map<string, Uint8Array> {
  const { files, text } = openPackage(bytes);
  const types = text("[Content_Types].xml");
  const defaults = new Set([...types.matchAll(/<Default Extension="([^"]+)"/g)].map((m) => m[1].toLowerCase()));
  const overrides = new Set([...types.matchAll(/<Override PartName="([^"]+)"/g)].map((m) => m[1]));
  for (const name of files.keys()) {
    if (name === "[Content_Types].xml") continue;
    const ext = name.split(".").pop()!.toLowerCase();
    if (!overrides.has(`/${name}`) && !defaults.has(ext)) throw new Error(`no content type for ${name}`);
    if (/\.(xml|rels)$/.test(name)) assertWellFormedXml(text(name), name);
  }
  for (const part of overrides) if (!files.has(part.slice(1))) throw new Error(`content type for missing part ${part}`);
  for (const name of files.keys()) {
    if (!name.endsWith(".rels")) continue;
    const dir = name.replace(/_rels\/[^/]*\.rels$/, "");
    for (const m of text(name).matchAll(/<Relationship [^>]*Target="([^"]+)"[^>]*\/>/g)) {
      if (/TargetMode="External"/.test(m[0])) throw new Error(`external relationship in ${name}`);
      const parts = (m[1].startsWith("/") ? m[1].slice(1) : dir + m[1]).split("/");
      const resolved: string[] = [];
      for (const p of parts) p === ".." ? resolved.pop() : p !== "." && resolved.push(p);
      if (!files.has(resolved.join("/"))) throw new Error(`${name} → missing ${resolved.join("/")}`);
    }
  }
  return files;
}
