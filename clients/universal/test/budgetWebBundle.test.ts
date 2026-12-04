// The Web Budgets bundle (public/budgets.js, built by scripts/build-overview.mjs) must load on every Web
// environment and must not carry the Tauri apps' server selection (spec §23; docs/progress/BUDGET_PLATFORM_PARITY.md).
// services/account.ts is the native client's only network module: it reads import.meta.env.VITE_BILLIE_API_URL,
// which esbuild leaves as an empty object, so a Web bundle that reaches it throws at load (and embeds
// http://localhost:3000). Web Budgets talk only to the relative endpoints in their host page's data-page JSON.
import { join } from "node:path";
import vm from "node:vm";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../..");
const ENTRY = "clients/universal/web/budgets.tsx";

/** The same esbuild options as scripts/build-overview.mjs, in memory. */
async function bundle() {
  const result = await build({
    absWorkingDir: ROOT, entryPoints: [ENTRY], bundle: true, minify: true, write: false, metafile: true, outdir: "out",
    jsx: "automatic", target: ["safari15", "chrome105"], logLevel: "silent",
    alias: {
      "@billie/finance-core": "./packages/finance-core/src/index.ts",
      "@billie/shared-types": "./packages/shared-types/src/index.ts",
      "@billie/design-tokens": "./packages/design-tokens/src/tokens.ts",
      "@billie/commands": "./packages/billie-commands/src/index.ts",
      "@nlae/core": "./packages/nl-action-engine/src/index.ts",
      react: "./clients/universal/node_modules/react",
      "react-dom": "./clients/universal/node_modules/react-dom",
    },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const js = result.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  return { js, inputs: Object.keys(result.metafile!.inputs) };
}

function load(js: string) {
  const noop = () => undefined;
  const element = () => ({ style: {}, dataset: {}, setAttribute: noop, appendChild: noop, addEventListener: noop, querySelector: () => null });
  const sandbox: Record<string, unknown> = {
    console: { ...console, log: noop, warn: noop, error: noop }, setTimeout, clearTimeout, queueMicrotask, URL, TextEncoder, TextDecoder,
    navigator: { language: "en" }, location: { href: "https://web.invalid/app/budgets", origin: "https://web.invalid" },
    addEventListener: noop, removeEventListener: noop,
    document: { readyState: "complete", querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener: noop, createElement: element },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(js, sandbox);
}

describe("Web Budgets bundle", () => {
  it("does not pull the native client's server selection into the Web page, and loads", async () => {
    const { js, inputs } = await bundle();
    expect(inputs).toContain(ENTRY);
    expect(inputs.filter((path) => /clients\/universal\/src\/services\/(account|session|commandApi)\.ts$/.test(path))).toEqual([]);
    expect(js).not.toMatch(/localhost:|127\.0\.0\.1:|VITE_BILLIE_API_URL/);
    expect(() => load(js)).not.toThrow();
  }, 120_000);

});
