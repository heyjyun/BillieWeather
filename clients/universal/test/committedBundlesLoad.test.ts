// Every committed Web bundle (the BUNDLES release gate in ops/check_bundle_freshness.py) must load in a page
// and must not carry a development server address (spec §23; docs/progress/BUDGET_PLATFORM_PARITY.md).
// Read-only: this checks the committed bytes, it never rebuilds them. A bundle that reaches the native
// client's services/account.ts throws at load (import.meta.env is empty under esbuild) and embeds
// http://localhost:3000; 2ca6dc5a briefly committed such a public/budgets.js.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../..");
const gate = readFileSync(join(ROOT, "ops/check_bundle_freshness.py"), "utf8");
const BUNDLES = [...(/BUNDLES = \[([\s\S]*?)\]/.exec(gate)?.[1] ?? "").matchAll(/"(public\/[^"]+\.js)"/g)].map((match) => match[1]);

/** Runs a bundle against a minimal browser-shaped global with no host element (nothing mounts). */
function loadBundle(js: string) {
  const noop = () => undefined;
  const element = () => ({ style: {}, dataset: {}, setAttribute: noop, appendChild: noop, addEventListener: noop, querySelector: () => null });
  const sandbox: Record<string, unknown> = {
    console: { ...console, log: noop, warn: noop, error: noop }, setTimeout, clearTimeout, queueMicrotask, URL, TextEncoder, TextDecoder,
    navigator: { language: "en" }, location: { href: "https://web.invalid/app", origin: "https://web.invalid" },
    addEventListener: noop, removeEventListener: noop,
    document: { readyState: "complete", querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener: noop, createElement: element },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(js, sandbox);
}

describe("committed Web bundles", () => {
  it("reads the release gate's bundle list", () => {
    expect(BUNDLES).toEqual(expect.arrayContaining(["public/financial-overview.js", "public/budgets.js"]));
  });

  for (const bundle of BUNDLES) {
    it(`${bundle} loads and names no local server`, () => {
      const path = join(ROOT, bundle);
      // A listed bundle that is not in the checkout used to pass here without being read.
      expect(existsSync(path), `${bundle} is listed in ops/check_bundle_freshness.py but is not committed`).toBe(true);
      const js = readFileSync(path, "utf8");
      expect(js).not.toMatch(/localhost:|127\.0\.0\.1:|VITE_BILLIE_API_URL/);
      expect(() => loadBundle(js)).not.toThrow();
    });
  }
});
