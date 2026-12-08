// Invariant (OCR registry F1): no docintel code can authorize a ledger write or an automatic action.
// A source scan: every occurrence of the two flags must be the literal `false` (a value or the type), never
// `true`, `boolean`, or an expression.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../../../src/docintel", import.meta.url).pathname;
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.tsx?$/.test(name) ? [full] : [];
  });
}
const FLAG = /\b(ledgerWriteAuthorized|autoActionAuthorized)\b\s*(\??:|=(?!=))?\s*([^,;)}\s]*)/g;

describe("docintel authorization invariant", () => {
  const sources = files(root).map((path) => ({ path, text: readFileSync(path, "utf8") }));

  it("scans a non-trivial source tree", () => expect(sources.length).toBeGreaterThan(20));

  it("every occurrence of the flags is the literal false", () => {
    const bad: string[] = [];
    let seen = 0;
    for (const { path, text } of sources) {
      for (const line of text.split("\n")) {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
        for (const m of line.matchAll(FLAG)) {
          seen++;
          if (m[2] === undefined && !/[:=]\s*false\b/.test(line.slice(m.index!))) continue; // bare mention, e.g. a property read
          if (m[3] !== "false") bad.push(`${path.replace(root, "")}: ${line.trim()}`);
        }
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(bad).toEqual([]);
  });

  it("no source assigns either flag to true or reads it as a variable", () => {
    for (const { path, text } of sources) {
      expect(text, path).not.toMatch(/(ledgerWriteAuthorized|autoActionAuthorized)\s*[:=]\s*(true|boolean|(?!false\b)[a-z_]\w*\s*[,}])/i);
      expect(text, path).not.toMatch(/\[\s*["'](ledgerWriteAuthorized|autoActionAuthorized)["']\s*\]\s*=/);
    }
  });
});
