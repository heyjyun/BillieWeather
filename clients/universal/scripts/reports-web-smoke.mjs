// Real-browser (not jsdom) responsive layout verification for Reports Studio (docs/progress/REPORTS_2.md
// item 5). Headless Chromium against a disposable Rails `test`-env server (own database, set up by the
// caller; or run it end to end with scripts/reports-web-smoke.sh). Checks what jsdom cannot:
// real computed CSS, real viewport resizing, and that the narrow-width grid collapse in reports.css
// (`@media (max-width: 760px)`) actually fires and never causes horizontal page scroll; axe-core in the real
// browser (rendered colours, so colour contrast is checked too, which jsdom cannot) on every tab; and the
// Ask Billie deep link (#builder?request=…) opening the Builder with a deterministic Level 0/1 result.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const axeSource = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
/** axe-core over the Studio (not the surrounding Rails chrome, which is not Reports' to fix); serious and
 * critical violations fail the smoke. */
async function axeCheck(page, label) {
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ path: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document.querySelector(".rs-studio"), { resultTypes: ["violations"] });
    return result.violations.filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
  });
  assert.deepEqual(violations, [], `axe-core on ${label}`);
}

const origin = process.env.REPORTS_SMOKE_ORIGIN ?? "http://127.0.0.1:18485";
assert.equal(new URL(origin).hostname, "127.0.0.1");
assert(process.env.REPORTS_SMOKE_PASSWORD, "Set the synthetic preview password");

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1024 }, locale: "en-US" });
  const errors = [];
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(origin + "/users/sign_in");
  await page.locator("#user_email").fill("reportssmoke@example.invalid");
  await page.locator("#user_password").fill(process.env.REPORTS_SMOKE_PASSWORD);
  await page.locator("form#new_user").getByRole("button", { name: "Log in" }).click();
  await page.waitForURL(/\/app/);

  await page.goto(origin + "/app/reports");
  await page.locator(".rs-studio").waitFor();
  await page.waitForLoadState("networkidle");

  // Wide desktop: the General Report renders real blocks (not an empty/error state) and the grid is not
  // forced to one column.
  await page.locator(".rs-blocks > *").first().waitFor();
  const wideColumns = await page.locator(".rs-blocks").evaluate((el) => getComputedStyle(el).gridTemplateColumns);
  assert(wideColumns.split(" ").length > 1, "wide viewport should not be single-column: " + wideColumns);
  assert.match(await page.locator(".rs-title").innerText(), /Report/);

  // Narrow (mobile) widths: the real browser layout must collapse to one column and never cause the page
  // to scroll sideways, across the whole phone range, not just the single breakpoint boundary.
  for (const width of [900, 760, 480, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
    if (width <= 760) {
      const columns = await page.locator(".rs-blocks").evaluate((el) => getComputedStyle(el).gridTemplateColumns);
      assert.equal(columns.split(" ").length, 1, width + "px should be single-column: " + columns);
    }
  }

  // Library and Builder tabs: real navigation, not structural-only.
  await page.setViewportSize({ width: 1440, height: 1024 });
  await axeCheck(page, "General Report");
  await page.getByRole("tab", { name: "Library" }).click();
  await page.locator(".rs-card").first().waitFor();
  await axeCheck(page, "Report Library");
  await page.getByRole("tab", { name: "Builder" }).click();
  await page.locator(".rb-segment").first().waitFor();
  await axeCheck(page, "Report Builder");

  // Ask Billie → Report Builder: the deep link navigation.open produces for "make a spending report …"
  // opens the Builder and runs the request at once; this one resolves deterministically (Level 0/1, no AI).
  // Loaded fresh (from a blank page, not a same-document hash change), as following the link would. The
  // Studio consumes the request and rewrites the hash to "#builder", so a reload would no longer carry it.
  await page.goto("about:blank");
  await page.goto(origin + "/app/reports#builder?request=" + encodeURIComponent("spending by category"));
  const outcome = page.locator(".rb-ai-outcome");
  await outcome.waitFor();
  assert.match(String(await outcome.getAttribute("data-level")), /^[01]$/, "deep-linked request should resolve at Level 0/1");
  await page.locator(".rb-segment").first().waitFor();
  await axeCheck(page, "Report Builder with a Build-with-AI result");

  assert.deepEqual(errors, []);
  await context.close();
  console.log("Reports Studio real-browser responsive smoke passed");
} finally {
  await browser.close();
}
