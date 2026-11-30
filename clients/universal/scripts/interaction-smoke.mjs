// Run against local test Rails and the Universal Vite preview. Every credential request is intercepted.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium, webkit} from "playwright-core";

const contract = JSON.parse(await readFile(new URL("../../../packages/design-tokens/src/interaction.json", import.meta.url)));
const web = process.env.INTERACTION_WEB_ORIGIN;
const app = process.env.INTERACTION_APP_ORIGIN;
for (const origin of [web, app]) assert.equal(new URL(origin).hostname, "127.0.0.1");
const engine = process.env.INTERACTION_WEBKIT ? webkit : chromium;
const browser = await engine.launch({headless: true, executablePath: engine === chromium ? process.env.CHROMIUM_EXECUTABLE : undefined});
try {
  for (const surface of ["web", "app"]) {
    for (const [locale, copy] of Object.entries(contract.messages)) {
      const mobile = ["es", "zh-CN", "ko"].includes(locale);
      const width = mobile ? 360 : locale === "ja" ? 768 : 1100;
      const origin = surface === "web" ? web : app;
      const ctx = await browser.newContext({locale, hasTouch: width < 1000, viewport: {width, height: 820},
        colorScheme: mobile ? "dark" : "light", reducedMotion: mobile ? "reduce" : "no-preference"});
      try {
        const page = await ctx.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        let posts = 0;
        let pending, probe = 0, recovery = false;
        let received;
        const nextPost = () => new Promise(resolve => { received = resolve; });
        await ctx.route("**/*", async route => {
          const req = route.request();
          const url = new URL(req.url());
          if (req.method() === "POST") {
            if (!["/users/sign_in", "/api/client/v1/session"].includes(url.pathname)) return route.abort();
            posts++;
            await new Promise(resolve => { pending = resolve; received(); });
            if (recovery) return route.abort("failed");
            if (surface === "app") return route.fulfill({status: 401, json: {error: "invalid_credentials"}});
            return route.fulfill({status: 422, contentType: "text/html", body: '<div id="login-feedback">' + copy.invalid + '</div>'});
          }
          if (url.pathname === "/users/session_status") {
            probe++;
            return route.fulfill({json: {destination: "/verified-fixture"}});
          }
          if (url.pathname === "/verified-fixture") return route.fulfill({contentType: "text/html", body: "<main>fixture</main>"});
          return url.origin === origin ? route.continue() : route.abort();
        });
        await page.goto(origin + (surface === "web" ? "/users/sign_in?locale=" + locale : "/"));
        const password = page.locator('input[autocomplete="current-password"]');
        const form = page.locator("form").filter({has: password});
        await page.locator('input[type="email"]').fill("feedback@example.invalid");
        await password.fill("synthetic-only");
        const button = form.locator('button[type="submit"]');
        const layout = () => button.evaluate(el => {
          const {left, top, width, height} = el.getBoundingClientRect();
          const parent = el.form.getBoundingClientRect();
          return {left: left - parent.left, top: top - parent.top, width, height};
        });
        const before = await layout();
        const first = nextPost();
        if (mobile) await button.tap();
        else await password.press("Enter");
        await first;
        await form.evaluate(f => { f.requestSubmit(); f.requestSubmit(); });
        await page.waitForFunction(() => document.querySelector('button[data-pending="true"]'));
        assert.equal((await button.innerText()).trim(), copy.signIn);
        const after = await layout();
        assert.equal(after.width, before.width);
        assert.equal(after.height, before.height);
        assert.ok(Math.abs(after.left - before.left) <= 1 && Math.abs(after.top - before.top) <= 1, "button moved within its form");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        const dot = button.locator(".bw-dots i").first();
        assert.equal(await dot.evaluate(el => getComputedStyle(el).animationName), mobile ? "none" : "bw-dot-wave");
        if (locale === "en") await page.getByText(copy.slow, {exact: true}).waitFor({timeout: 7000});
        await page.waitForFunction(() => document.documentElement.lang !== "");
        assert.equal(posts, 1);
        pending();
        await page.getByRole("alert").filter({hasText: copy.invalid}).waitFor();
        assert.equal(await button.isEnabled(), surface === "web");
        if (surface === "web" && locale === "en") {
          recovery = true;
          await password.fill("synthetic-only");
          const second = nextPost();
          await button.click();
          await second;
          assert.equal(posts, 2);
          pending();
          await page.waitForURL("**/verified-fixture");
          assert.equal(probe, 1);
          assert.equal(posts, 2);
          await page.route("**/export-fixture", route => route.fulfill({contentType: "text/html", body:
            '<link rel="stylesheet" href="/billie-interaction.css"><form method="get" action="/fixture.csv" data-export-label="Exporting" data-connection-error="Failed">' +
            '<button type="submit" data-feedback-label="Generating">Download</button><div data-export-status></div></form>' +
            '<script type="module" src="/billie-interaction.js"></script>'}));
          await page.route("**/fixture.csv*", route => route.fulfill({body: "a,b", headers: {
            "Content-Type": "text/csv", "Content-Length": "3", "Content-Disposition": 'attachment; filename="fixture.csv"'}}));
          await page.goto(web + "/export-fixture");
          const [download] = await Promise.all([
            page.waitForEvent("download"),
            page.getByRole("button", {name: "Download", exact: true}).click(),
          ]);
          assert.equal(download.suggestedFilename(), "fixture.csv");
          assert.equal(await download.failure(), null);
          const stream = await download.createReadStream();
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          assert.equal(Buffer.concat(chunks).toString(), "a,b");
          assert.equal(await page.locator("[data-pending=true]").count(), 0);
        }
        assert.deepEqual(errors, []);
        console.log(surface, locale, width + "px", mobile ? "dark reduced motion" : "light motion", "passed");
      } finally { await ctx.close(); }
    }
  }
} finally { await browser.close(); }
