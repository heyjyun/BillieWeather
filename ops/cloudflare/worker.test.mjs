// node --test ops/cloudflare/worker.test.mjs   (no network: global fetch is replaced)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker, {
  writeFrozen, originFor, isCacheableAsset, CLIENT_IP_HEADER, ORIGIN_AUTH_HEADER, validOrigin, validPrimaryOrigin, failoverConfig, accessConfigOk, accessHeaders,
} from "./worker.mjs";

const SECRET = "s".repeat(48);
const env = {
  WEBSITE_HOST: "billieweather.com", RAILS_HOST: "api.billieweather.com", IDENTITY_HOST: "id.billieweather.com",
  RAILS_ORIGIN: "https://billie-prod-rails-1.us-east5.run.app",
  IDENTITY_ORIGIN: "https://billie-prod-identity-1.us-east5.run.app",
  ORIGIN_AUTH_SECRET: SECRET,
};

let calls;
let reply;
beforeEach(() => {
  calls = [];
  reply = () => new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return reply(url, init); };
});

const req = (url, init = {}) => new Request(url, init);

test("routes by host and refuses unknown hosts", async () => {
  assert.equal(originFor("API.billieweather.com", env).service, "rails");
  assert.equal(originFor("id.billieweather.com:443", env).service, "identity");
  assert.equal(originFor("billieweather.com", env).origin, env.RAILS_ORIGIN);
  assert.equal(originFor("evil.example", env), null);
  const res = await worker.fetch(req("https://www.billieweather.com/"), env);
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0);
});

test("fails closed without a strong secret or with a non-run.app origin", async () => {
  for (const bad of [{ ORIGIN_AUTH_SECRET: "" }, { ORIGIN_AUTH_SECRET: "short" }, { RAILS_ORIGIN: "https://evil.example" },
    { RAILS_ORIGIN: "http://billie-prod-rails-1.us-east5.run.app" }]) {
    const res = await worker.fetch(req("https://api.billieweather.com/up"), { ...env, ...bad });
    assert.equal(res.status, 503);
  }
  assert.equal(calls.length, 0);
});

test("forwards to the origin with auth, client IP and forwarded host; strips spoofable headers", async () => {
  await worker.fetch(req("https://api.billieweather.com/api/client/v1/account?x=1", {
    headers: {
      "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "1.2.3.4", [CLIENT_IP_HEADER]: "6.6.6.6",
      [ORIGIN_AUTH_HEADER]: "forged", "x-forwarded-host": "evil.example", authorization: "Bearer t", cookie: "a=b",
      "proxy-authorization": "x", "cf-ray": "abc", "x-request-id": "forged-login-row",
    },
  }), env);
  const { url, init } = calls[0];
  assert.equal(url, "https://billie-prod-rails-1.us-east5.run.app/api/client/v1/account?x=1");
  const h = init.headers;
  assert.equal(h.get(ORIGIN_AUTH_HEADER), SECRET);
  assert.equal(h.get(CLIENT_IP_HEADER), "203.0.113.9");
  assert.equal(h.get("x-forwarded-host"), "api.billieweather.com");
  assert.equal(h.get("x-forwarded-proto"), "https");
  assert.equal(h.get("x-forwarded-for"), null);
  assert.equal(h.get("proxy-authorization"), null);
  assert.equal(h.get("x-request-id"), null);
  assert.equal(h.get("cf-ray"), null);
  assert.equal(h.get("authorization"), "Bearer t");
  assert.equal(h.get("cookie"), "a=b");
  assert.equal(init.redirect, "manual");
  assert.equal(init.cache, "no-store");
});

test("passes POST bodies through as a stream and keeps the method", async () => {
  await worker.fetch(req("https://id.billieweather.com/v1/register", { method: "POST", body: '{"email":"x"}',
    headers: { "content-type": "application/json" } }), env);
  const { url, init } = calls[0];
  assert.equal(url, "https://billie-prod-identity-1.us-east5.run.app/v1/register");
  assert.equal(init.method, "POST");
  assert.equal(await new Response(init.body).text(), '{"email":"x"}');
});

test("API and page responses are never cacheable and get security headers", async () => {
  reply = () => new Response("{}", { headers: { "cache-control": "max-age=600, public", server: "puma", "set-cookie": "s=1" } });
  const res = await worker.fetch(req("https://api.billieweather.com/dashboard"), env);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("server"), null);
  assert.equal(res.headers.get("set-cookie"), "s=1");
  assert.equal(res.headers.get("strict-transport-security"), "max-age=31536000");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
});

test("identity responses deny framing; existing origin headers win", async () => {
  reply = () => new Response("{}", { headers: { "referrer-policy": "no-referrer", "cache-control": "no-store" } });
  const res = await worker.fetch(req("https://id.billieweather.com/health"), env);
  assert.equal(res.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("only fingerprinted assets are edge-cached, without cookies either way", async () => {
  assert.ok(isCacheableAsset("GET", "/assets/application-3f2a9c1b7e.js"));
  assert.ok(!isCacheableAsset("POST", "/assets/application-3f2a9c1b7e.js"));
  assert.ok(!isCacheableAsset("GET", "/assets/application.js"));
  assert.ok(!isCacheableAsset("GET", "/api/assets/x-12345678.js"));
  reply = () => new Response("js", { headers: { "set-cookie": "s=1", "cache-control": "public, max-age=31536000" } });
  const res = await worker.fetch(req("https://api.billieweather.com/assets/application-3f2a9c1b7e.js",
    { headers: { cookie: "s=1", authorization: "Bearer t" } }), env);
  const { init } = calls[0];
  assert.deepEqual(init.cf, { cacheEverything: true, cacheTtl: 31536000 });
  assert.equal(init.headers.get("cookie"), null);
  assert.equal(init.headers.get("authorization"), null);
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(res.headers.get("cache-control"), "public, max-age=31536000");
});

test("content-versioned public files follow the origin's Cache-Control; unversioned ones stay no-store", async () => {
  const v = "0123456789abcdef";
  assert.ok(isCacheableAsset("GET", "/billie.css", `?v=${v}`));
  assert.ok(isCacheableAsset("HEAD", "/billie-command.js", `?v=${v}`));
  assert.ok(isCacheableAsset("GET", "/finance-assistant-web.mjs", `?v=${v}`));
  assert.ok(!isCacheableAsset("GET", "/billie.css"));
  assert.ok(!isCacheableAsset("GET", "/billie.css", "?v=short"));
  assert.ok(!isCacheableAsset("GET", "/billie.css", `?v=${v}&x=1`));
  assert.ok(!isCacheableAsset("POST", "/billie.css", `?v=${v}`));
  assert.ok(!isCacheableAsset("GET", "/app/settings.js", `?v=${v}`));
  assert.ok(!isCacheableAsset("GET", "/billie.html", `?v=${v}`));

  reply = () => new Response("css", { headers: { "set-cookie": "s=1", "cache-control": "public, max-age=31536000, immutable" } });
  let res = await worker.fetch(req(`https://api.billieweather.com/billie.css?v=${v}`, { headers: { cookie: "s=1" } }), env);
  assert.deepEqual(calls[0].init.cf, { cacheEverything: true });
  assert.equal(calls[0].init.headers.get("cookie"), null);
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(res.headers.get("cache-control"), "public, max-age=31536000, immutable");

  // A revision that does not serve this version answers no-store, and that is what the edge sees.
  reply = () => new Response("old", { headers: { "cache-control": "no-store" } });
  res = await worker.fetch(req(`https://api.billieweather.com/billie.css?v=${v}`), env);
  assert.equal(res.headers.get("cache-control"), "no-store");

  reply = () => new Response("css", { headers: { "cache-control": "public, max-age=31536000" } });
  res = await worker.fetch(req("https://api.billieweather.com/billie.css"), env);
  assert.equal(calls[2].init.cache, "no-store");
  assert.equal(calls[2].init.cf, undefined);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
});

test("redirects naming the run.app origin are rewritten to the public host; others untouched", async () => {
  reply = () => new Response(null, { status: 302, headers: { location: "https://billie-prod-rails-1.us-east5.run.app/users/sign_in?a=1" } });
  let res = await worker.fetch(req("https://api.billieweather.com/"), env);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "https://api.billieweather.com/users/sign_in?a=1");
  reply = () => new Response(null, { status: 302, headers: { location: "https://accounts.google.com/o/oauth2" } });
  res = await worker.fetch(req("https://id.billieweather.com/v1/google/start"), env);
  assert.equal(res.headers.get("location"), "https://accounts.google.com/o/oauth2");
});

test("websocket upgrades pass only for Rails /cable", async () => {
  await worker.fetch(req("https://api.billieweather.com/cable", { headers: { upgrade: "websocket" } }), env);
  assert.equal(calls[0].init.headers.get("upgrade"), "websocket");
  await worker.fetch(req("https://api.billieweather.com/other", { headers: { upgrade: "websocket" } }), env);
  assert.equal(calls[1].init.headers.get("upgrade"), null);
  await worker.fetch(req("https://id.billieweather.com/cable", { headers: { upgrade: "websocket" } }), env);
  assert.equal(calls[2].init.headers.get("upgrade"), null);
});

// ---- origin validation for local-first failover (routing itself: coordinator.test.mjs) ----------------------

const failoverEnv = {
  ...env, PRIMARY_ORIGIN_ZONE: "billieweather.com",
  RAILS_PRIMARY_ORIGIN: "https://origin-rails.billieweather.com",
  IDENTITY_PRIMARY_ORIGIN: "https://origin-identity.billieweather.com",
  ACCESS_CLIENT_ID: "id.access", ACCESS_CLIENT_SECRET: "a".repeat(64), COORDINATOR_HMAC_KEY: "k".repeat(48),
  COORDINATOR: { idFromName: n => n, get: () => ({ fetch: async () => new Response("{}") }) },
};

test("standby origins must stay bare https *.run.app URLs", () => {
  assert.ok(validOrigin("https://billie-prod-rails-1.us-east5.run.app"));
  for (const bad of ["http://x.run.app", "https://x.run.app/path", "https://x.run.app?a=1", "https://x.run.app:8443",
    "https://u:p@x.run.app", "https://run.app.evil.example", "https://origin-rails.billieweather.com", "not a url"]) {
    assert.ok(!validOrigin(bad), bad);
  }
});

test("primary origins must be origin-* tunnel hostnames directly under the configured zone", () => {
  assert.ok(validPrimaryOrigin("https://origin-rails.billieweather.com", failoverEnv));
  assert.ok(validPrimaryOrigin("https://origin-identity.billieweather.com/", failoverEnv));
  for (const bad of [
    "http://origin-rails.billieweather.com", "https://origin-rails.billieweather.com/x", "https://origin-rails.billieweather.com?q",
    "https://origin-rails.billieweather.com:8443", "https://u:p@origin-rails.billieweather.com",
    "https://rails.billieweather.com", "https://api.billieweather.com", "https://billieweather.com",
    "https://origin-rails.billieweather.com.evil.example", "https://origin-rails.evilbillieweather.com",
    "https://a.origin-rails.billieweather.com", "https://origin-rails.x.billieweather.com", "https://origin-.billieweather.com",
    "https://127.0.0.1", "https://localhost",
  ]) assert.ok(!validPrimaryOrigin(bad, failoverEnv), bad);
  assert.ok(!validPrimaryOrigin("https://origin-rails.billieweather.com", { ...failoverEnv, PRIMARY_ORIGIN_ZONE: "" }));
  assert.ok(!validPrimaryOrigin("https://origin-rails.billieweather.com", { ...failoverEnv, PRIMARY_ORIGIN_ZONE: "com" }));
  // A public hostname this Worker serves can never be an origin (the Worker would call itself).
  assert.ok(!validPrimaryOrigin("https://origin-api.billieweather.com", { ...failoverEnv, RAILS_HOST: "origin-api.billieweather.com" }));
});

test("failover configuration is all-or-nothing and fails closed when incomplete", async () => {
  assert.equal(failoverConfig(env), null);
  assert.deepEqual(failoverConfig(failoverEnv).primary, { rails: failoverEnv.RAILS_PRIMARY_ORIGIN, identity: failoverEnv.IDENTITY_PRIMARY_ORIGIN });
  for (const bad of [{ IDENTITY_PRIMARY_ORIGIN: "" }, { RAILS_PRIMARY_ORIGIN: "https://evil.example" }, { COORDINATOR: undefined },
    { ACCESS_CLIENT_ID: "" }, { ACCESS_CLIENT_SECRET: "short" }, { COORDINATOR_HMAC_KEY: "short" },
    { RAILS_ORIGIN: "https://evil.example" }, { PRIMARY_ORIGIN_ZONE: "" }]) {
    const e = { ...failoverEnv, ...bad };
    assert.ok(failoverConfig(e).error);
    const res = await worker.fetch(req("https://api.billieweather.com/up"), e);
    assert.equal(res.status, 503);
  }
  assert.equal(calls.length, 0);
});

test("the Access service-token layer is optional: neither secret set is valid and sends no cf-access headers", () => {
  // Cutover C8 2026-12-10: the runbook treats Access as optional, the Worker required it and failed closed (503).
  const noAccess = { ...failoverEnv, ACCESS_CLIENT_ID: undefined, ACCESS_CLIENT_SECRET: undefined };
  assert.ok(!failoverConfig(noAccess).error);
  assert.ok(accessConfigOk(noAccess));
  assert.deepEqual(accessHeaders(noAccess), {});
  assert.deepEqual(Object.keys(accessHeaders(failoverEnv)).sort(), ["cf-access-client-id", "cf-access-client-secret"]);
  assert.ok(!accessConfigOk({ ACCESS_CLIENT_SECRET: "a".repeat(64) }));
  assert.ok(!accessConfigOk({ ACCESS_CLIENT_ID: "id.access" }));
});

test("control paths are never forwarded to an origin, even in legacy mode", async () => {
  const res = await worker.fetch(req("https://api.billieweather.com/__billie/edge/v1/status"), env);
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0);
});

test("WRITE_FREEZE=1 answers 503 for everything but /up and /health and forwards nothing", async () => {
  const frozen = { ...env, WRITE_FREEZE: "1" };
  for (const [method, url] of [["POST", "https://api.billieweather.com/api/client/v1/transactions"], ["GET", "https://api.billieweather.com/app"],
    ["GET", "https://id.billieweather.com/v1/google/callback"], ["PATCH", "https://billieweather.com/x"], ["DELETE", "https://api.billieweather.com/x"],
    ["GET", "https://api.billieweather.com/cable"], ["POST", "https://api.billieweather.com/up"]]) {
    const res = await worker.fetch(req(url, { method }), frozen);
    assert.equal(res.status, 503, method + " " + url);
    assert.equal(res.headers.get("retry-after"), "120");
    assert.equal(res.headers.get("x-billie-edge"), "write-freeze");
  }
  assert.equal(calls.length, 0);
  const json = await worker.fetch(req("https://api.billieweather.com/api/client/v1/account", { headers: { accept: "application/json" } }), frozen);
  assert.equal((await json.json()).reason, "write-freeze");
  for (const url of ["https://api.billieweather.com/up", "https://id.billieweather.com/health"]) {
    assert.equal((await worker.fetch(req(url), frozen)).status, 200);
  }
  assert.equal(calls.length, 2);
});

test("WRITE_FREEZE unset or not exactly 1 changes nothing", async () => {
  for (const v of [undefined, "", "0", "true"]) {
    const r = req("https://api.billieweather.com/app", { method: "POST" });
    assert.equal(writeFrozen(r, { ...env, WRITE_FREEZE: v }), false);
  }
  assert.equal((await worker.fetch(req("https://api.billieweather.com/app", { method: "POST" }), env)).status, 200);
});
