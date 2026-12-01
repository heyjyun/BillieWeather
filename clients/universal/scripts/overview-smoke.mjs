// Run against an isolated Vite preview. The SQLite database and account below belong to
// the fresh browser context. Requests outside its loopback origin are intercepted.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright-core";
const origin = process.env.OVERVIEW_ORIGIN ?? "http://127.0.0.1:18480";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const populated = process.env.OVERVIEW_EMPTY !== "1";
const engine = process.env.OVERVIEW_WEBKIT ? webkit : chromium;
const browser = await engine.launch({
  headless: true,
  executablePath: engine === chromium ? process.env.CHROMIUM_EXECUTABLE : undefined,
});
try {
  const ctx = await browser.newContext({
    locale: "en-US",
    reducedMotion: "reduce",
    timezoneId: "America/Chicago",
    viewport: { width: 1280, height: 900 },
  });
  const errors = [];
  const feedback = {};
  let fxRequests = 0;
  const sheet = {base: "USD", rates: {USD: "1", EUR: "0.8"}, observed_on: {},
    effective_on: "2026-11-20", fetched_at: "2026-11-20T18:00:00Z", published_at: null,
    provider: "Browser fixture", rate_type: "daily_reference"};
  const id = createHash("sha256").update(JSON.stringify([sheet.provider, sheet.base, sheet.effective_on,
    Object.entries(sheet.rates).sort(), []])).digest("hex");
  await ctx.addInitScript((restore) => {
    if (restore) sessionStorage.setItem("billie.token", "overview-synthetic");
    localStorage.setItem("billie.locale", "en");
  }, populated);
  await ctx.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    const headers = {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET,PUT,POST,OPTIONS",
      "access-control-allow-headers": "authorization,content-type",
    };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const account = {
      email: "overview@example.invalid",
      nickname: "Alex",
      locale: "en",
      time_zone: "America/Chicago",
      usage_region: "US",
      registered_at: null,
      owner_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    };
    if (url.pathname === "/api/client/v1/session" && req.method() === "POST") {
      return route.fulfill({status: 201, headers, contentType: "application/json",
        body: JSON.stringify({token: "overview-synthetic", account})});
    }
    if (url.pathname === "/api/client/v1/fx") fxRequests++;
    const items = populated
      ? [
          ["Payroll", "2026-11-01", "1800.00", "Income", "income"],
          ["Cafe", "2026-11-12", "-24.00", "Food & dining", "expense"],
          ["Refund", "2026-11-13", "4.00", "Food & dining", "refund"],
          ["Card payment", "2026-11-18", "-320.00", "Transfers", "card_payment"],
        ]
      : [];
    const records = items.map(([description, booked_on, amount, category, kind], i) => ({
      id: i + 1,
      statement_id: 1,
      description,
      booked_on,
      amount,
      category,
      kind,
      excluded: false,
      tax_review: false,
    }));
    const replies = {
      account: { account },
      fx: {preferences: {base_currency: "EUR", fx_auto_refresh: true, fx_show_original: true, fx_show_change: false},
        snapshot: {...sheet, id}, synchronized_at: sheet.fetched_at, last_success: sheet.fetched_at},
      ai: {features: {ai_connections: {id: "ai_connections", enabled: true, explicit: true, revision: 1}}, conversation: {provider: "Synthetic local provider", route_key: "a".repeat(64)}, managed: {configured: false, plan_name: "Free"}, providers: [],
        connections: [{id: 7, name: "Synthetic local model", model: "synthetic", status: "active"}],
        preferences: {local_only: true}, usage: {requests: 3, tokens: 20}},
      assistant_preferences: {},
      module_preferences: { format: 2, modules: {}, sidebar_order: null },
      finance: {
        currency: "USD",
        version: "overview-synthetic",
        statement_count: populated ? 1 : 0,
        transaction_count: records.length,
      },
      statements: {
        statements: populated
          ? [
              {
                id: 1,
                filename: "Demo.csv",
                currency: "USD",
                sha256: "e".repeat(64),
                transaction_count: records.length,
                closing_balance: null,
                closing_balance_on: null,
                imported_at: "2026-11-20T10:00:00Z",
              },
            ]
          : [],
      },
      transactions: { transactions: records, next_after_id: null },
      rules: { rules: [] },
      categories: { categories: [] },
    };
    if (url.pathname === "/api/client/v1/ai/ask") {
      assert.equal(req.method(), "POST");
      assert.equal(req.headers().authorization, "Bearer overview-synthetic");
      assert.deepEqual(req.postDataJSON(), {consent: true, route_key: "a".repeat(64), messages: [{role: "user", content: "How many drafts?"}]});
      return route.fulfill({status: 200, contentType: "application/json", headers, body: JSON.stringify({
        answer: "One synthetic draft.", provider: "Synthetic local provider", sources: [], usage: {tokens: 12}})});
    }
    if (url.pathname.endsWith("/assistant_preferences")) {
      if (req.method() === "PUT") {
        const body = req.postDataJSON();
        assert.ok(["enabled","planning","organization","account","import"].includes(body.key));
        feedback[body.key] = body.value;
      }
      return route.fulfill({status:200,contentType:"application/json",headers,body:JSON.stringify(feedback)});
    }
    const result = replies[url.pathname.split("/").at(-1)];
    if (!result || req.method() !== "GET") {
      errors.push(req.method() + " " + url.pathname);
      return route.abort();
    }
    return route.fulfill({ status: 200, contentType: "application/json", headers, body: JSON.stringify(result) });
  });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(origin);
  if (!populated) {
    await p.getByLabel("Email", {exact: true}).fill("overview@example.invalid");
    await p.getByLabel("Password", {exact: true}).fill("synthetic-fixture");
    await p.locator('button[type="submit"]').click();
    const toast = p.locator(".bw-login-toast");
    await toast.waitFor();
    assert.equal(await toast.innerText(), "Signed in successfully.");
    await toast.waitFor({state: "detached", timeout: 10000});
  }
  await p.getByRole("heading", { name: "Financial Overview", exact: true }).waitFor();
  assert.equal(await p.getByText(/Consolidated account balances/).count(), 0);
  assert.equal(await p.locator(".bw-login-toast").count(), 0, "restoring a session is silent");
  assert.deepEqual(await p.locator(".fo-metric").evaluateAll(cards => cards.map(el => el.id)),
    ["dashboard-worth", "dashboard-available", "dashboard-income", "dashboard-expenses"]);
  assert.equal(await p.locator("[data-widget]").first().getAttribute("data-widget"), "trend");
  const amount = p.locator("#dashboard-expenses strong");
  if (populated)
    await p.waitForFunction(() => document.querySelector("#dashboard-expenses strong")?.textContent === "$20.00");
  else {
    await p.getByText("No spending recorded for this period.").waitFor();
    assert.equal(await amount.innerText(), "—");
  }
  assert.equal(await p.locator("[data-widget]").count(), 7);
  assert.equal(fxRequests, 0, "the overview does not fetch the removed consolidated balance panel");
  if (process.env.OVERVIEW_SCREENSHOT) {
    await p.getByRole("heading", { name: "Financial Overview", exact: true }).click();
    await p.screenshot({ path: process.env.OVERVIEW_SCREENSHOT, fullPage: true });
  }
  for (const [width, colorScheme] of [[390, "dark"], [1280, "light"]]) {
    await p.emulateMedia({ colorScheme });
    await p.setViewportSize({width, height: 900});
    await p.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth &&
      document.querySelector(".fo-dashboard").getBoundingClientRect().right <= innerWidth + 1);
  }
  assert.equal(await p.locator("#transactions-tabs").count(), 0);
  await p.getByRole("button", { name: "Customize", exact: true }).click();
  await p.getByRole("checkbox", { name: "Net worth", exact: true }).uncheck();
  await p.getByRole("button", { name: "Move up · Recent transactions" }).click();
  await p.getByLabel("Width · Recent transactions").selectOption("full");
  await p.reload();
  await p.locator('[data-widget="recent"]').waitFor();
  assert.equal(await p.locator("#dashboard-worth").count(), 0);
  assert.equal(await p.locator('[data-widget="recent"]').evaluate((el) => el.parentElement.className), "fo-wide");
  await p.getByRole("button", { name: "Customize", exact: true }).click();
  await p.getByRole("button", { name: "Restore default layout" }).click();
  await p.getByRole("button", { name: "Done", exact: true }).click();
  await p.getByLabel("Date range").selectOption("last_month");
  assert.equal(await p.getByLabel("Start date").count(), 0);
  await p.getByLabel("Date range").selectOption("custom");
  await p.getByLabel("Start date").fill("2026-11-12");
  await p.getByLabel("End date").fill("2026-11-13");
  await p.getByRole("button", { name: "Apply dates" }).click();
  if (populated) {
    await p.getByText("Cafe", { exact: true }).waitFor();
    assert.equal(await p.getByText("Payroll", { exact: true }).count(), 0);
    await p
      .locator('[data-widget="spending"]')
      .getByRole("button", { name: "Food & dining", exact: true })
      .click();
    await p.getByRole("heading", { name: "Transactions", exact: true }).waitFor();
    assert.equal(await p.getByText("Payroll", { exact: true }).count(), 0);
  }
  if (process.env.ASSISTANT_SMOKE === "1") {
    assert.equal(populated,false);
    await p.getByText("Let's organize your finances.").waitFor();
    await p.getByRole("button",{name:"Add account",exact:true}).and(p.locator(".bw-assist-primary")).click();
    if (process.env.ASSISTANT_OCR === "1") {
      const bank = await ctx.newPage();
      await bank.setContent('<body style="background:white;color:black;font:32px Arial;padding:30px"><p>Chase credit card</p><p>Current balance $50.00</p><p>Credit limit $900.00</p></body>');
      const pixels = await bank.screenshot({clip:{x:0,y:0,width:680,height:340}});
      await bank.close();
      await p.locator('input[type="file"][accept*="image/png"]').setInputFiles({name:"synthetic-card.png",mimeType:"image/png",buffer:pixels});
      const card = p.locator("fieldset").first();
      await card.waitFor({timeout:90000});
      assert.equal(await card.getByLabel("How much do you currently owe?").inputValue(),"50.00");
      assert.equal(await card.getByLabel("Institution",{exact:true}).inputValue(),"Chase");
      assert.equal(await card.getByLabel("Balance date").inputValue(),"");
    }
    await p.getByLabel(/Describe your accounts/).fill("A Chase credit card with $500 outstanding, a WeChat wallet, and a PayPal wallet");
    await p.getByRole("button",{name:"Review proposed accounts"}).click();
    const proposals = p.locator("fieldset").filter({has:p.getByLabel("Include account")});
    assert.equal(await proposals.count(),3);
    await proposals.last().getByRole("button",{name:"Remove proposal"}).click();
    assert.equal(await proposals.count(),2);
    await p.setViewportSize({width:390,height:844});
    assert.ok(await proposals.first().evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1),"Preview must fit a narrow screen");
    if (process.env.ASSISTANT_SCREENSHOT) await p.screenshot({path:process.env.ASSISTANT_SCREENSHOT,fullPage:true});
    await p.setViewportSize({width:1280,height:900});
    await proposals.first().getByLabel("Account name").fill("Synthetic QA card");
    await proposals.first().getByLabel("Balance date").fill("2026-11-01");
    await p.getByRole("button",{name:"Confirm selected accounts"}).click();
    await p.getByText("Synthetic QA card",{exact:true}).waitFor();
    await p.getByRole("row").filter({hasText: /WeChat/i}).getByText("Balance not entered", {exact:true}).waitFor();
    await p.getByText(/Your accounts are ready/).waitFor();
    const assistantBar = p.locator(".bw-assist").filter({hasText: "Your accounts are ready"});
    await assistantBar.getByRole("button",{name:"More options",exact:true}).click();
    await assistantBar.getByRole("menuitem",{name:"Dismiss",exact:true}).click();
    await p.getByText(/Your accounts are ready/).waitFor({state:"detached"});
    await p.reload();
    await p.getByRole("navigation").waitFor();
    assert.equal(await p.getByText(/Your accounts are ready/).count(),0);
  }
  await p.getByRole("navigation").getByRole("button", {name: "Settings", exact: true}).click();
  await p.getByRole("tab", {name: "Transactions & Classification Rules"}).click();
  const fx = p.locator("#settings-currency");
  await fx.getByText(/Browser fixture/).waitFor();
  assert.equal(await fx.getByLabel("Reporting currency").inputValue(), "EUR");
  await p.getByRole("navigation").getByRole("button", {name: "AI Connections", exact: true}).click();
  const ai = p.getByRole("region", {name: "Connected AI Accounts"});
  await ai.waitFor();
  await ai.getByText("Synthetic local model", {exact: true}).waitFor();
  assert.match(await ai.locator("[data-ai-connections]").innerText(), /Connected/);
  assert.equal(await ai.locator("input").count(), 0);
  await p.evaluate(() => { window.open = (url) => { window.__openedWebsite = String(url); return null; }; });
  await ai.getByRole("button", {name: "Manage connections on the website"}).click();
  const target = new URL(await p.evaluate(() => window.__openedWebsite));
  assert.equal(target.pathname, "/app/ai-connections");
  assert.equal(target.searchParams.get("locale"), "en");
  assert.equal(target.hash, "#settings-ai-accounts");
  await p.getByRole("navigation").getByRole("button", {name: "AI Insight", exact: true}).click();
  const chat = p.getByRole("region", {name: "Ask Billie about website records"});
  await chat.getByRole("button", {name: "Start conversation"}).click();
  await chat.getByRole("textbox", {name: "Your question"}).fill("How many drafts?");
  const send = chat.getByRole("button", {name: "Send", exact: true});
  assert.equal(await send.isDisabled(), true);
  await chat.getByRole("checkbox", {name: /Synthetic local provider/}).check();
  await send.click();
  await chat.getByText("One synthetic draft.", {exact:true}).waitFor();
  await chat.getByText(/12 tokens/).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    engine.name(),
    populated ? "populated" : "empty",
    "SQLite, filters, widget order/size, reload and navigation passed",
  );
} finally {
  await browser.close();
}
