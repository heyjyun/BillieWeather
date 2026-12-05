// Real-browser (not jsdom) responsive layout verification for Reports Studio (docs/progress/REPORTS_2.md
// item 5). Headless Chromium against a disposable Rails `test`-env server (own database, set up by the
// caller; see docs/progress/REPORTS_2.md "Browser smoke" for the exact commands). Checks what jsdom cannot:
// real computed CSS, real viewport resizing, and that the narrow-width grid collapse in reports.css
// (`@media (max-width: 760px)`) actually fires and never causes horizontal page scroll.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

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
  await page.getByRole("tab", { name: "Library" }).click();
  await page.locator(".rs-card").first().waitFor();
  await page.getByRole("tab", { name: "Builder" }).click();
  await page.locator(".rb-segment").first().waitFor();

  assert.deepEqual(errors, []);
  await context.close();
  console.log("Reports Studio real-browser responsive smoke passed");
} finally {
  await browser.close();
}
