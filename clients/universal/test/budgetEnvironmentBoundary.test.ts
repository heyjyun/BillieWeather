// Budgets never choose a server themselves (spec §23 "Keep Development and Production environments strictly
// isolated"; docs/progress/BUDGET_PLATFORM_PARITY.md). The Tauri apps reach the website only through
// API_ORIGIN, which scripts/tauri.mjs bakes in per variant (Dev app → local Development servers only; Stable →
// the pinned Production origins only, see test/variantIsolation.test.ts), and the Web pages use the relative
// endpoints their Rails host page hands them, so every Web environment talks only to itself.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { API_ORIGIN, websiteUrl } from "../src/services/account";
// @ts-expect-error plain JS build script
import { assertStableBuild, assertVariantOrigins } from "../scripts/tauri.mjs";

const ROOT = join(__dirname, "..");
const BUDGET_FILE = /^(budget|plan ?with ?billie)/i;
function budgetSources() {
  const dirs = ["src/pages", "src/services", "src/components", "src/i18n", "web"];
  return dirs.flatMap((dir) => readdirSync(join(ROOT, dir))
    .filter((name) => /\.(tsx?|json)$/.test(name) && (BUDGET_FILE.test(name) || /^PlanWithBillie/.test(name)))
    .map((name) => join(dir, name)));
}

describe("Budget environment boundary", () => {
  it("finds the Budget sources of both the Tauri page and the Web page", () => {
    const files = budgetSources();
    expect(files).toEqual(expect.arrayContaining(["src/pages/Budgets.tsx", "src/services/budgetPlanning.ts", "src/services/budgetTemplates.ts"]));
  });

  it("never names a server, a build variable or a database host in Budget code", () => {
    for (const file of budgetSources()) {
      const source = readFileSync(join(ROOT, file), "utf8")
        // Comments may cite documentation; only code and strings are checked.
        .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
      expect(source, file).not.toMatch(/\bhttps?:\/\/(?!schema\.)/);
      expect(source, file).not.toMatch(/import\.meta\.env|process\.env/);
      expect(source, file).not.toMatch(/localhost|127\.0\.0\.1|onrender\.com|run\.app|neon\.tech|billieweather\.(com|app)/i);
    }
  });

  it("opens the website's budgets on the same server this build signs in to", () => {
    const url = new URL(websiteUrl("/app/budgets", "ja"));
    expect(url.origin).toBe(API_ORIGIN);
    expect(url.pathname).toBe("/app/budgets");
  });

  it("refuses a Dev app aimed at Production and a Stable app aimed at Development", () => {
    const production = { BILLIE_API_URL: "https://web-68wd.onrender.com", BILLIE_IDENTITY_URL: "https://billieweather-identity-api.onrender.com" };
    const development = { BILLIE_API_URL: "http://localhost:3000", BILLIE_IDENTITY_URL: "http://localhost:8100" };
    expect(() => assertVariantOrigins("dev", production)).toThrow(/non-local/);
    expect(() => assertVariantOrigins("dev", development)).not.toThrow();
    expect(() => assertStableBuild("stable", "build", development, { BILLIE_RELEASE_BUILD: "1" })).toThrow(/Refusing to build BillieWeather Stable/);
    expect(() => assertStableBuild("stable", "build", production, { BILLIE_RELEASE_BUILD: "1" })).not.toThrow();
  });
});
