// Headless captures of /app/accounts in the isolated Rails preview (loopback only, synthetic users).
//   ACCOUNTS_ORIGIN=http://127.0.0.1:18490 ACCOUNTS_TEST_PASSWORD=… CAPTURE_PREFIX=after \
//     node docs/qa/accounts-ai-redesign/capture-web.mjs
// CAPTURE_SCENES="populated:1440:light:en,…" chooses scenes (user:width:scheme:locale[:step]).
// Optional step: "typed" fills the Billie input; "preview" runs the example sentence to the inline
// preview; "query" runs a read-only question; "update" previews a balance change and "updated" confirms it;
// "quickadd" opens Add Account (the Quick Add card) and "quicktyped" fills it; "detail" opens the first account.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(new URL("../../../clients/universal/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const origin = process.env.ACCOUNTS_ORIGIN ?? "http://127.0.0.1:18490";
assert.equal(new URL(origin).hostname, "127.0.0.1", "captures only run against a loopback preview");
const password = process.env.ACCOUNTS_TEST_PASSWORD;
assert(password, "Set ACCOUNTS_TEST_PASSWORD");
const prefix = process.env.CAPTURE_PREFIX ?? "after";
const out = process.env.CAPTURE_DIR ?? fileURLToPath(new URL(".", import.meta.url));
const scenes = (process.env.CAPTURE_SCENES ?? "populated:1440:light:en,empty:1440:light:en,populated:390:light:en")
  .split(",").map((s) => { const [user, width, scheme, locale, step] = s.split(":"); return { user, width: Number(width), scheme, locale, step }; });
const EXAMPLE = "I have a Bank of America savings account with $5,000 and a Chase credit card with an outstanding balance of $1,200.";
const browser = await chromium.launch({ headless: true, channel: process.env.CHROMIUM_CHANNEL ?? "chrome" });
const failures = [];
try {
  for (const scene of scenes) {
    const context = await browser.newContext({ viewport: { width: scene.width, height: scene.width < 600 ? 844 : 1000 }, colorScheme: scene.scheme,
      locale: scene.locale === "en" ? "en-US" : scene.locale, timezoneId: "America/Chicago", reducedMotion: "reduce" });
    await context.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
    const page = await context.newPage();
    page.on("pageerror", (e) => failures.push(`${scene.user}: ${e.message}`));
    await page.goto(origin + "/users/sign_in");
    await page.locator("#user_email").fill(`${scene.user}@example.invalid`);
    await page.locator("#user_password").fill(password);
    await Promise.all([page.waitForURL((url) => !url.pathname.startsWith("/users/sign_in"), { timeout: 20000 }), page.locator("#user_password").press("Enter")]);
    await page.goto(`${origin}/app/accounts?locale=${scene.locale}`);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(300);
    const input = page.locator(".ba-input");
    if (scene.step === "typed") await input.fill(EXAMPLE);
    if (scene.step === "preview") { await input.fill(EXAMPLE); await page.locator(".ba-run").click(); await page.locator(".ba-proposal").first().waitFor(); }
    if (scene.step === "query") { await input.fill("How much credit card debt do I have?"); await page.locator(".ba-run").click(); await page.locator(".ba-result").waitFor(); }
    if (scene.step === "update") { await input.fill(`My Rainy day savings balance is now $8,${100 + Math.floor(Math.random() * 899)}`); await page.locator(".ba-run").click(); await page.locator(".ba-change").first().waitFor(); }
    if (scene.step === "updated") {
      await input.fill(`My Rainy day savings balance is now $8,${100 + Math.floor(Math.random() * 899)}`); await page.locator(".ba-run").click(); await page.locator(".ba-change").first().waitFor();
      await page.locator(".ba-review .ba-actions .bw-button-dark").click(); await page.locator(".ba-done").waitFor();
    }
    if (scene.step === "quickadd") { await page.locator(".aa-add").click(); await page.locator(".qa-card").waitFor(); }
    if (scene.step === "quicktyped") {
      await page.locator(".aa-add").click(); await page.locator(".qa-card").waitFor();
      const fields = page.locator(".qa-form input");
      await fields.nth(0).fill("Travel card"); await fields.nth(1).fill("HSBC");
      await page.locator(".qa-form select").first().selectOption("credit_card"); await fields.nth(2).fill("420.50");
    }
    if (scene.step === "detail") { await page.locator("[data-account] .at-name").first().click(); await page.locator(".aa-drawer").waitFor(); }
    // The page's assistant shows everything inline: never a dropdown, popover or dialog of its own.
    if (scene.step) {
      const popups = await page.locator(".ba-panel :is([role=listbox], [role=menu], [role=dialog], [popover]):visible").count(); // hidden listbox markup of a currency picker is not a popup
      if (popups) failures.push(`${scene.user}:${scene.step}: the assistant opened ${popups} popup(s)`);
    }
    await page.waitForTimeout(250);
    const name = `${prefix}-${scene.user}-${scene.width}${scene.scheme === "dark" ? "-dark" : ""}${scene.locale === "en" ? "" : "-" + scene.locale}${scene.step ? "-" + scene.step : ""}.png`;
    await page.screenshot({ path: out + name, fullPage: true });
    console.log("captured", name);
    await context.close();
  }
} finally {
  await browser.close();
}
if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
