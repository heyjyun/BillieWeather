// Production account acceptance, 2026-12-05 owner instruction. ONE synthetic account at Postmark's blackhole
// domain, full lifecycle, then deletion through the app's own account deletion.
// Postmark server token arrives on stdin (from Secret Manager) and stays in memory. Links, tokens and passwords
// are never printed or written; every output line passes through sanitize().
import { createRequire } from "node:module";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const require = createRequire("/Users/jyunz/Documents/Developer/Developping/BillieWeather/billieweather/clients/universal/package.json");
const { chromium } = require("playwright-core");

const OUT = process.argv[2]; mkdirSync(join(OUT, "shots"), { recursive: true });
const TOKEN = readFileSync(0, "utf8").trim();
if (!TOKEN) { console.log("FAIL no Postmark token on stdin"); process.exit(2); }
const WEB = "https://billieweather.com", ID = "https://id.billieweather.com", API = "https://api.billieweather.com/api/client/v1";
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const EMAIL = `billie-acceptance-${stamp}@blackhole.postmarkapp.com`;
if (!/^[a-z0-9-]+@blackhole\.postmarkapp\.com$/.test(EMAIL) || !EMAIL.endsWith("@blackhole.postmarkapp.com")) {
  console.log("FAIL refusing non-blackhole address"); process.exit(2);
}
const MASKED = EMAIL.replace(/^(billie-acceptance-)\d+/, "$1************");
const pw = () => "Bw-acc-" + randomBytes(18).toString("base64url");
const PASSWORD1 = pw(), PASSWORD2 = pw();
let password = PASSWORD1;
const secrets = [TOKEN, PASSWORD1, PASSWORD2];
const sanitize = (s) => {
  let t = String(s);
  for (const x of secrets) if (x) t = t.split(x).join("[redacted]");
  t = t.split(EMAIL).join(MASKED);
  return t.replace(/#token=[A-Za-z0-9_-]+/g, "#token=[redacted]").replace(/reset_password_token=[A-Za-z0-9_%-]+/g, "reset_password_token=[redacted]")
    .replace(/bw[a-z]?_[A-Za-z0-9_-]{16,}/g, "[redacted-token]");
};
const log = (s) => console.log(sanitize(s));
const results = [], net = [];
class StepFailed extends Error {}
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail: sanitize(detail) });
  log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (!ok) throw new StepFailed(name);
};
const info = (name, detail) => { results.push({ name, ok: null, detail: sanitize(detail) }); log(`INFO ${name} — ${detail}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Postmark (read-only outbound activity) --------------------------------------------------------
const pm = async (path) => {
  const r = await fetch("https://api.postmarkapp.com" + path, { headers: { Accept: "application/json", "X-Postmark-Server-Token": TOKEN } });
  if (!r.ok) throw new Error(`Postmark HTTP ${r.status}`);
  return r.json();
};
async function findLink(since, pattern, label) {
  for (let i = 0; i < 45; i += 1) {
    const list = await pm(`/messages/outbound?recipient=${encodeURIComponent(EMAIL)}&count=10&offset=0`);
    for (const m of (list.Messages || []).filter((x) => Date.parse(x.ReceivedAt) >= since)) {
      const d = await pm(`/messages/outbound/${m.MessageID}/details`);
      const found = pattern.exec(d.TextBody || "") || pattern.exec(d.HtmlBody || "");
      if (found) {
        secrets.push(found[1]);
        const events = (d.MessageEvents || []).map((e) => e.Type).join(",");
        return { link: found[1].replace(/&amp;/g, "&"), meta: `${label}: Postmark status=${d.Status} stream=${d.MessageStream} subject="${d.Subject}" events=[${events}]` };
      }
    }
    await sleep(2000);
  }
  return { link: null, meta: `${label}: no message found in 90 s` };
}

// --- HTTP helpers ------------------------------------------------------------------------------------
const maskPath = (u) => {
  const url = new URL(u);
  return `${url.host}${url.pathname.replace(/\/[0-9a-f-]{20,}|\/[A-Za-z0-9_-]{30,}/g, "/:id")}`;
};
const watch = (page, tag) => page.on("response", (r) => {
  const req = r.request();
  const type = req.resourceType();
  if (!["document", "fetch", "xhr"].includes(type)) return;
  const host = new URL(r.url()).host;
  if (!/billieweather\.com$/.test(host)) return;
  net.push(sanitize(`${tag} ${req.method()} ${maskPath(r.url())} ${r.status()}`));
});
const lastStatus = (re) => { for (let i = net.length - 1; i >= 0; i -= 1) if (re.test(net[i])) return net[i]; return "not seen"; };
async function api(method, path, { token, body } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = {}; try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
  net.push(sanitize(`api ${method} api.billieweather.com/api/client/v1${path.split("?")[0]} ${r.status}`));
  return { status: r.status, json };
}
const idStatus = async (pending) => {
  const r = await fetch(`${ID}/v1/registrations/${encodeURIComponent(pending.id)}/status`, { method: "POST", headers: { "Content-Type": "application/json", Origin: WEB }, body: JSON.stringify({ registration_secret: pending.secret }) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, state: j.status || j.error || "" };
};

// --- Browser helpers ---------------------------------------------------------------------------------
const browser = await chromium.launch({ channel: "chrome", headless: true });
const newCtx = () => browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US" });
const shot = (page, name) => page.screenshot({ path: join(OUT, "shots", name + ".png"), fullPage: true }).catch(() => {});
async function webSignIn(ctx, pass, tag) {
  const page = await ctx.newPage(); watch(page, tag);
  await page.goto(`${WEB}/users/sign_in`, { waitUntil: "load" });
  await page.fill("#user_email", EMAIL); await page.fill("#user_password", pass);
  await page.click("form[action='/users/sign_in'] [type=submit]");
  try { await page.waitForURL((u) => !u.pathname.startsWith("/users/sign_in"), { timeout: 30000 }); } catch { /* stays: refused */ }
  await page.waitForLoadState("load");
  return page;
}
async function webSignOut(page) {
  const r = await page.evaluate(async () => {
    const token = document.querySelector("meta[name=csrf-token]")?.content;
    const body = new URLSearchParams({ _method: "delete", authenticity_token: token || "" });
    const res = await fetch("/users/sign_out", { method: "POST", body, credentials: "same-origin", redirect: "follow" });
    const s = await (await fetch("/users/session_status", { credentials: "same-origin", headers: { Accept: "application/json" }, cache: "no-store" })).json();
    return { status: res.status, destination: s.destination ?? null };
  });
  return r;
}
const sessionDestination = (page) => page.evaluate(async () => (await (await fetch("/users/session_status", { credentials: "same-origin", headers: { Accept: "application/json" }, cache: "no-store" })).json()).destination ?? null);

let pending = null, accountCreated = false, deleted = false, appToken = null;
let liveCtx = null;
try {
  log(`address ${MASKED}`);
  // 1. Registration through the public sign-up page.
  const since = Date.now() - 60_000;
  liveCtx = await newCtx();
  const page = await liveCtx.newPage(); watch(page, "signup");
  await page.goto(`${WEB}/users/sign_up`, { waitUntil: "load" });
  await page.waitForFunction(() => !document.querySelector("[data-verify-email]").disabled, null, { timeout: 30000 });
  await page.fill("#signup-email", EMAIL); await page.fill("#signup-password", PASSWORD1);
  await page.click("[data-verify-email]");
  await page.locator("[data-pending]:not([hidden])").waitFor({ timeout: 30000 });
  await shot(page, "01-check-email");
  pending = JSON.parse(await page.evaluate(() => localStorage.getItem("billieweather.signup.pending")));
  if (pending?.secret) secrets.push(pending.secret);
  check("1 register via public sign-up (Verify email)", !!pending?.id, lastStatus(/POST id\.billieweather\.com\/v1\/registrations /));
  const s1 = await idStatus(pending);
  check("1b Identity registration pending", s1.status === 200 && s1.state === "pending", `status HTTP ${s1.status} ${s1.state}`);

  // 2. Verification link from Postmark; open in the same browser (one click).
  const v = await findLink(since, /(https:\/\/billieweather\.com\/users\/verify-email#token=[A-Za-z0-9_-]{43})/, "verification email");
  check("2 verification email accepted by Postmark", !!v.link, v.meta);
  const tab = await liveCtx.newPage(); watch(tab, "verify");
  await tab.goto(v.link, { waitUntil: "load" });
  await tab.locator('[data-state="done"]:not([hidden])').waitFor({ timeout: 30000 });
  await shot(tab, "02-verified");
  const s2 = await idStatus(pending);
  check("2b link verifies the address", s2.state === "verified", `${lastStatus(/POST id\.billieweather\.com\/v1\/registrations\/verify/)}; status ${s2.state}`);

  // 3. Sign up (creates the account) and the automatic sign-in.
  await page.locator("[data-email-verified]:not([hidden])").waitFor({ timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector("[data-submit]").disabled, null, { timeout: 15000 });
  await page.click("[data-submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/users/sign_up"), { timeout: 40000 });
  await page.waitForLoadState("load");
  accountCreated = true;
  await shot(page, "03-first-login");
  check("3 Sign up creates the account and signs in", !!(await sessionDestination(page)),
    `${lastStatus(/POST id\.billieweather\.com\/v1\/registrations\/:id\/complete/)}; ${lastStatus(/POST billieweather\.com\/users\/sign_in/)}; landed ${new URL(page.url()).pathname}`);

  // 4. Sign out, sign in again.
  const out1 = await webSignOut(page);
  check("4 sign out", out1.destination === null, `sign_out HTTP ${out1.status} (after redirect); ${lastStatus(/POST billieweather\.com\/users\/sign_out/)}; session_status destination null`);
  const p2 = await webSignIn(liveCtx, password, "signin2");
  check("4b sign in again (password)", !new URL(p2.url()).pathname.startsWith("/users/sign_in"), `${lastStatus(/signin2 POST billieweather\.com\/users\/sign_in/)}; landed ${new URL(p2.url()).pathname}`);
  const out2 = await webSignOut(p2);
  check("4c sign out before reset", out2.destination === null, `HTTP ${out2.status}`);

  // 5. Password reset by email.
  const since2 = Date.now() - 30_000;
  const rp = await liveCtx.newPage(); watch(rp, "reset");
  await rp.goto(`${WEB}/users/password/new`, { waitUntil: "load" });
  await rp.fill("form[action='/users/password'] #user_email", EMAIL);
  await rp.click("form[action='/users/password'] [type=submit]");
  await rp.waitForLoadState("load");
  await shot(rp, "05-reset-requested");
  check("5 request password reset", !new URL(rp.url()).pathname.startsWith("/users/password/new") || (await rp.locator(".bw-flash-error").count()) === 0,
    `${lastStatus(/reset POST billieweather\.com\/users\/password /)}; now ${new URL(rp.url()).pathname}`);
  const r = await findLink(since2, /(https:\/\/billieweather\.com\/users\/password\/edit\?reset_password_token=[A-Za-z0-9_-]+)/, "reset email");
  check("5b reset email accepted by Postmark", !!r.link, r.meta);
  const ep = await liveCtx.newPage(); watch(ep, "reset-edit");
  await ep.goto(r.link, { waitUntil: "load" });
  await ep.fill("#user_password", PASSWORD2); await ep.fill("#user_password_confirmation", PASSWORD2);
  await ep.click("form[action='/users/password'] [type=submit]");
  await ep.waitForLoadState("load");
  await shot(ep, "05-reset-done");
  const resetOk = !new URL(ep.url()).pathname.startsWith("/users/password");
  if (resetOk) password = PASSWORD2;
  check("5c reset to a new random password", resetOk, `${lastStatus(/reset-edit GET billieweather\.com\/users\/password\/edit/)}; ${lastStatus(/reset-edit POST billieweather\.com\/users\/password /)}; now ${new URL(ep.url()).pathname}`);
  if (await sessionDestination(ep)) { const o = await webSignOut(ep); info("5d signed out after reset auto sign-in", `HTTP ${o.status}`); }
  const old = await api("POST", "/session", { body: { email: EMAIL, password: PASSWORD1 } });
  check("5e old password refused", old.status === 401, `POST /session (old) HTTP ${old.status} ${old.json.error || ""}`);
  const p3 = await webSignIn(liveCtx, PASSWORD2, "signin3");
  check("5f sign in with the new password (web)", !new URL(p3.url()).pathname.startsWith("/users/sign_in"), `${lastStatus(/signin3 POST billieweather\.com\/users\/sign_in/)}; landed ${new URL(p3.url()).pathname}`);

  // 6. Client API: session, module preference sync round-trip, statement sync, receipt upload.
  const sess = await api("POST", "/session", { body: { email: EMAIL, password: PASSWORD2 } });
  appToken = sess.json.token; if (appToken) secrets.push(appToken);
  check("6 app sign-in (client API)", sess.status === 201 && !!appToken, `POST /session HTTP ${sess.status}`);
  const acct = await api("GET", "/account", { token: appToken });
  check("6a account", acct.status === 200, `GET /account HTTP ${acct.status}`);
  const m0 = await api("GET", "/module_preferences", { token: appToken });
  check("6b module preferences snapshot", m0.status === 200 && m0.json.format === 2, `GET HTTP ${m0.status} server_revision ${m0.json.server_revision}`);
  const current = m0.json.modules?.budgets;
  const want = !(current ? current.sidebar_visible : false);
  const device = randomUUID();
  const put = await api("PUT", "/module_preferences", { token: appToken, body: { format: 2, device_id: device, mutation_id: randomUUID(), base_server_revision: m0.json.server_revision,
    changes: [{ module_key: "budgets", sidebar_visible: want, expected_revision: current?.revision || 0 }] } });
  check("6c module preference write", put.status === 200 && (put.json.applied || []).includes("budgets"), `PUT HTTP ${put.status} applied ${JSON.stringify(put.json.applied)} conflicts ${(put.json.conflicts || []).length}`);
  const m1 = await api("GET", "/module_preferences", { token: appToken });
  check("6d module preference read back", m1.status === 200 && m1.json.modules?.budgets?.sidebar_visible === want && m1.json.server_revision > m0.json.server_revision,
    `GET HTTP ${m1.status} budgets.sidebar_visible=${m1.json.modules?.budgets?.sidebar_visible} revision ${m0.json.server_revision}->${m1.json.server_revision} device match ${m1.json.modules?.budgets?.updated_by_device_id === device}`);
  const today = new Date().toISOString().slice(0, 10);
  const rows = [{ booked_on: today, description: "ACCEPTANCE SYNTHETIC GROCER", amount: "-12.34", category: "Groceries" },
    { booked_on: today, description: "ACCEPTANCE SYNTHETIC PAYROLL", amount: "1000.00", category: "Income" }];
  const sha = createHash("sha256").update(`billie-acceptance-${stamp}`).digest("hex");
  const up = await api("POST", "/finance/statements", { token: appToken, body: { statement: { sha256: sha, filename: "acceptance-synthetic.csv", currency: "USD", transactions: rows } } });
  check("6e statement upload (app -> cloud)", up.status === 201 && up.json.created === true, `POST /finance/statements HTTP ${up.status} created ${up.json.created} skipped ${up.json.skipped_duplicates}`);
  const fin = await api("GET", "/finance", { token: appToken });
  const tx = await api("GET", "/finance/transactions", { token: appToken });
  const descs = (tx.json.transactions || []).map((t) => t.original_description || t.description);
  check("6f download round-trip (cloud -> app)", fin.status === 200 && fin.json.transaction_count === 2 && tx.status === 200 && descs.includes("ACCEPTANCE SYNTHETIC GROCER"),
    `GET /finance HTTP ${fin.status} transaction_count ${fin.json.transaction_count}; GET /finance/transactions HTTP ${tx.status} rows ${descs.length}`);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const rc = await api("POST", "/finance/receipts", { token: appToken, body: { receipt: { file_base64: png, filename: "acceptance-receipt.png", content_type: "image/png", source: "upload",
    client_request_id: randomUUID(), lines: [{ text: "ACCEPTANCE SYNTHETIC GROCER", confidence: 0.99 }, { text: `DATE ${today}`, confidence: 0.99 }, { text: "TOTAL 12.34", confidence: 0.99 }] } } });
  check("6g receipt file upload (68-byte PNG)", rc.status === 201 && !!rc.json.receipt?.id, `POST /finance/receipts HTTP ${rc.status} status ${rc.json.receipt?.status} total ${rc.json.receipt?.total} match ${rc.json.receipt?.match?.level || "none"} ${rc.json.error || ""}`);
  const rg = await api("GET", `/finance/receipts/${rc.json.receipt.id}`, { token: appToken });
  check("6h receipt read back", rg.status === 200 && rg.json.receipt?.id === rc.json.receipt.id, `GET /finance/receipts/:id HTTP ${rg.status}`);

  // 7. Web pages signed in: /app and /app/insights, basic analysis, one server-side AI Insight.
  const app = await liveCtx.newPage(); watch(app, "app");
  const ra = await app.goto(`${WEB}/app`, { waitUntil: "load" });
  await shot(app, "07-app");
  const h1 = (await app.locator("h1").first().innerText().catch(() => "")).trim();
  check("7 /app loads signed in", ra.status() === 200 && !new URL(app.url()).pathname.startsWith("/users"), `GET /app HTTP ${ra.status()} -> ${new URL(app.url()).pathname} h1 "${h1}"`);
  const ri = await app.goto(`${WEB}/app/insights`, { waitUntil: "load" });
  await shot(app, "07-insights");
  check("7b /app/insights loads signed in", ri.status() === 200 && new URL(app.url()).pathname === "/app/insights", `GET /app/insights HTTP ${ri.status()}`);
  const basic = app.locator("form[action='/app/insights/generate']:not(.bw-ai-form) [type=submit]");
  await basic.click(); await app.waitForLoadState("load");
  await shot(app, "07-basic-analysis");
  const badge1 = (await app.locator(".bw-badge").first().innerText().catch(() => "")).trim();
  check("7c basic (rules) analysis generated", /basic/i.test(badge1), `${lastStatus(/app POST billieweather\.com\/app\/insights\/generate/)}; badge "${badge1}"`);
  const aiForm = app.locator("form.bw-ai-form");
  if (await aiForm.count()) {
    await aiForm.locator("input[type=checkbox][name=consent]").check();
    await aiForm.locator("[type=submit]").click();
    await app.waitForLoadState("load", { timeout: 120000 });
    await shot(app, "07-ai-insight");
    const badge2 = (await app.locator(".bw-badge").first().innerText().catch(() => "")).trim();
    const alert = (await app.locator(".bw-flash-error, .bw-flash-alert, [role=alert]").first().innerText().catch(() => "")).trim().slice(0, 160);
    const ok = /billie insights/i.test(badge2);
    results.push({ name: "7d AI Insight (Production server-side AI, one request)", ok, detail: sanitize(`${lastStatus(/app POST billieweather\.com\/app\/insights\/generate/)}; badge "${badge2}"${ok ? "" : `; alert "${alert}"`}`) });
    log(`${ok ? "PASS" : "FAIL"} 7d AI Insight (one request) — ${lastStatus(/app POST billieweather\.com\/app\/insights\/generate/)}; badge "${badge2}"${ok ? "" : `; alert "${alert}"`}`);
  } else {
    const why = (await app.locator(".bw-ai-unavailable").first().innerText().catch(() => "")).trim();
    info("7d AI Insight", `AI form not offered to this account: "${why}"`);
  }

  // 8. App sign-out (token revoked).
  const so = await api("DELETE", "/session", { token: appToken });
  const after = await api("GET", "/account", { token: appToken });
  check("8 app sign-out revokes the token", so.status === 204 && after.status === 401, `DELETE /session HTTP ${so.status}; GET /account afterwards HTTP ${after.status}`);
} catch (error) {
  if (!(error instanceof StepFailed)) {
    results.push({ name: "script error", ok: false, detail: sanitize(String(error.message || error).slice(0, 400)) });
    log(`FAIL script error — ${String(error.message || error).slice(0, 400)}`);
  }
} finally {
  // 9. Cleanup: always.
  try {
    if (!accountCreated && pending?.id) {
      const st = await idStatus(pending);
      if (st.state === "pending" || st.state === "verified") {
        const c = await fetch(`${ID}/v1/registrations/${encodeURIComponent(pending.id)}/cancel`, { method: "POST", headers: { "Content-Type": "application/json", Origin: WEB }, body: JSON.stringify({ registration_secret: pending.secret }) });
        log(`CLEANUP registration cancelled HTTP ${c.status}`);
      }
      // A registration may still have completed (sign-up click raced a failure): try the account too.
      const probe = await api("POST", "/session", { body: { email: EMAIL, password } });
      if (probe.status === 201) { accountCreated = true; await api("DELETE", "/session", { token: probe.json.token }); }
    }
    if (accountCreated) {
      const ctx = await newCtx();
      const p = await webSignIn(ctx, password, "delete");
      await p.goto(`${WEB}/app/settings/privacy`, { waitUntil: "load" });
      const del = await p.evaluate(async ({ email, pass }) => {
        const token = document.querySelector("meta[name=csrf-token]").content;
        const body = new URLSearchParams({ _method: "delete", authenticity_token: token, "user[current_password]": pass, "user[confirm_email]": email });
        const res = await fetch("/users", { method: "POST", body, credentials: "same-origin", redirect: "follow" });
        return { status: res.status, path: new URL(res.url).pathname };
      }, { email: EMAIL, pass: password });
      const relog = await api("POST", "/session", { body: { email: EMAIL, password } });
      const p4 = await webSignIn(await newCtx(), password, "after-delete");
      const webRefused = new URL(p4.url()).pathname.startsWith("/users/sign_in");
      deleted = relog.status === 401 && webRefused;
      results.push({ name: "9 account deleted via DELETE /users (typed email + password)", ok: del.path === "/", detail: sanitize(`${lastStatus(/delete POST billieweather\.com\/users /)}; followed to ${del.path} HTTP ${del.status}`) });
      results.push({ name: "9b sign-in refused after deletion", ok: deleted, detail: `client API POST /session HTTP ${relog.status} ${relog.json.error || ""}; web sign-in stays on /users/sign_in: ${webRefused} (${lastStatus(/after-delete POST billieweather\.com\/users\/sign_in/)})` });
      log(`${del.path === "/" ? "PASS" : "FAIL"} 9 account deletion — ${lastStatus(/delete POST billieweather\.com\/users /)}; followed to ${del.path}`);
      log(`${deleted ? "PASS" : "FAIL"} 9b sign-in refused after deletion — API ${relog.status}; web refused ${webRefused}`);
    }
    if (pending?.id) {
      const st = await idStatus(pending);
      info("9c Identity registration right after deletion", `status HTTP ${st.status} ${st.state}`);
      // Wait (bounded) for the hourly billie-prod-identity-retention run (:23 UTC) to purge the Identity rows.
      const deadline = Date.now() + 75 * 60_000;
      let gone = st.status === 404;
      while (!gone && Date.now() < deadline) {
        await sleep(60_000);
        const s = await idStatus(pending);
        gone = s.status === 404;
        if (gone) info("9d Identity rows purged by retention", `status endpoint now HTTP ${s.status} ${s.state} at ${new Date().toISOString()}`);
      }
      if (!gone) info("9d Identity rows purged by retention", "still present at the deadline");
    }
  } catch (error) {
    log(`FAIL cleanup error — ${String(error.message || error).slice(0, 400)}`);
    results.push({ name: "cleanup error", ok: false, detail: sanitize(String(error.message || error).slice(0, 400)) });
  }
  await browser.close();
  writeFileSync(join(OUT, "results.json"), JSON.stringify({ address: MASKED, results, net }, null, 2));
  log(`NETWORK\n${net.join("\n")}`);
  log(`SUMMARY ${results.filter((x) => x.ok === true).length} pass, ${results.filter((x) => x.ok === false).length} fail, account deleted: ${deleted}`);
}
