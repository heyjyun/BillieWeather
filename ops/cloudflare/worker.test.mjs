// node --test ops/cloudflare/worker.test.mjs   (no network: global fetch is replaced)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker, { originFor, isCacheableAsset, CLIENT_IP_HEADER, ORIGIN_AUTH_HEADER } from "./worker.mjs";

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
      "proxy-authorization": "x", "cf-ray": "abc",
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
