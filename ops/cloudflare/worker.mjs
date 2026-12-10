// BillieWeather edge proxy: public hostnames on billieweather.com -> private Cloud Run origins.
//
// Why a Worker: Cloud Run domain mappings are not offered in us-east5, a global external Application
// Load Balancer costs a fixed monthly forwarding-rule fee, and Firebase Hosting forwards only the
// `__session` cookie (Rails needs its own session cookie). The zone is already on Cloudflare.
//
// Configuration (wrangler vars, not secrets): RAILS_HOST, IDENTITY_HOST (public hostnames) and
// RAILS_ORIGIN, IDENTITY_ORIGIN (https://<service>-<number>.us-east5.run.app).
// Secret: ORIGIN_AUTH_SECRET (same value as the origins' BILLIE_ORIGIN_AUTH_SECRET).
//
// Local-first Production (docs/campaigns/local-first-production/FAILOVER_PROTOCOL.md): when
// RAILS_PRIMARY_ORIGIN / IDENTITY_PRIMARY_ORIGIN (Cloudflare Tunnel hostnames origin-*.<PRIMARY_ORIGIN_ZONE>)
// and the COORDINATOR Durable Object are configured, the Mac is the primary origin and the Cloud Run URLs
// above become the standby. The Coordinator decides who may write; this Worker only follows its decision
// (cached in-isolate for ROUTE_CACHE_MS) and never wakes Cloud Run while the Mac owns Production.
// Extra secrets in that mode: COORDINATOR_HMAC_KEY (shared with the Mac agent) and, only if the optional Access
// layer exists (FAILOVER_PROTOCOL.md 8.2), ACCESS_CLIENT_ID / ACCESS_CLIENT_SECRET (Cloudflare Access service token
// for the tunnel hostnames). Access is all-or-nothing: neither set = no Access headers (the origin guard's
// x-billie-origin-auth still protects the tunnel hostnames); one set without a valid other = misconfigured. Without the primary origins the
// Worker behaves exactly as before (Cloud Run only).

export { Coordinator } from "./coordinator.mjs";

export const ORIGIN_AUTH_HEADER = "x-billie-origin-auth";
export const CLIENT_IP_HEADER = "x-billie-client-ip";

// Hop-by-hop headers (RFC 9110 7.6.1) plus anything a client must not be able to assert to the origin.
const STRIP_REQUEST = [
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer",
  "transfer-encoding", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip",
  "client-ip", "true-client-ip", ORIGIN_AUTH_HEADER, CLIENT_IP_HEADER, "x-serverless-authorization",
  "x-billie-standby", "x-billie-epoch", "x-billie-writer",
  // Rails adopts a client X-Request-Id as request.request_id (log tags, Login History rows): the origin makes its own.
  "x-request-id",
];
export const STANDBY_HEADER = "x-billie-standby";
export const EPOCH_HEADER = "x-billie-epoch";
export const WRITER_HEADER = "x-billie-writer";
export const CONTROL_PREFIX = "/__billie/edge/v1/";
export const ROUTE_CACHE_MS = 5_000;
export const PROBE_TIMEOUT_MS = 10_000;
export const COLD_START_TIMEOUT_MS = 90_000;
export const WARM_FOR_MS = 5 * 60_000;
export const SIGNATURE_WINDOW_MS = 60_000;
const IDEMPOTENT = new Set(["GET", "HEAD"]);
const STRIP_RESPONSE = ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "server", "x-powered-by"];

// Rails fingerprints assets as name-<sha>.ext (propshaft/sprockets, 8+ hex or base32-ish digest).
const FINGERPRINTED_ASSET = /^\/assets\/[A-Za-z0-9_./-]+-[A-Za-z0-9]{8,}\.(?:js|css|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|eot)$/;

export function originFor(host, env) {
  const name = (host || "").toLowerCase().replace(/:\d+$/, "");
  if (name && [env.RAILS_HOST, env.WEBSITE_HOST].some(host => name === host?.toLowerCase())) return { service: "rails", origin: env.RAILS_ORIGIN };
  if (name && name === (env.IDENTITY_HOST || "").toLowerCase()) return { service: "identity", origin: env.IDENTITY_ORIGIN };
  return null;
}

// Hand-written public/ files versioned by their content digest (lib/billie_public_assets.rb):
// /billie.css?v=<16 hex>. Rails answers these with `public, max-age=31536000, immutable` only when
// the version is the file it serves, and `no-store` otherwise, so the edge follows the origin's
// Cache-Control for them instead of forcing a TTL (a stale revision never fills the cache).
const VERSIONED_PUBLIC_ASSET = /^\/[A-Za-z0-9_.-]+\.(?:css|js|mjs)$/;
const PUBLIC_ASSET_VERSION = /^\?v=[0-9a-f]{16}$/;

export function isVersionedPublicAsset(method, pathname, search) {
  return (method === "GET" || method === "HEAD") && VERSIONED_PUBLIC_ASSET.test(pathname) && PUBLIC_ASSET_VERSION.test(search || "");
}

export function isCacheableAsset(method, pathname, search = "") {
  return (method === "GET" || method === "HEAD") && (FINGERPRINTED_ASSET.test(pathname) || isVersionedPublicAsset(method, pathname, search));
}

function parsedOrigin(value) {
  try {
    const url = new URL(value);
    const bare = url.protocol === "https:" && url.pathname === "/" && !url.search && !url.hash && !url.port &&
      !url.username && !url.password;
    return bare ? url : null;
  } catch {
    return null;
  }
}

// Standby (and legacy single) origin: a Cloud Run service URL.
export function validOrigin(value) {
  const url = parsedOrigin(value);
  return !!url && url.hostname.endsWith(".run.app");
}

// Primary origin: a Cloudflare Tunnel hostname exactly one label below PRIMARY_ORIGIN_ZONE whose label starts
// with "origin-" (origin-rails.billieweather.com). It must never be a public hostname this Worker serves, or the
// Worker would call itself.
export function validPrimaryOrigin(value, env) {
  const url = parsedOrigin(value);
  const zone = (env.PRIMARY_ORIGIN_ZONE || "").toLowerCase();
  if (!url || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(zone)) return false;
  const host = url.hostname;
  if (!host.endsWith(`.${zone}`)) return false;
  const label = host.slice(0, -(zone.length + 1));
  if (!/^origin-[a-z0-9-]{1,40}$/.test(label)) return false;
  const publics = [env.RAILS_HOST, env.WEBSITE_HOST, env.IDENTITY_HOST].map(h => (h || "").toLowerCase());
  return !publics.includes(host);
}

// null: legacy single-origin mode. {error}: failover configured incompletely (fail closed). Otherwise the
// validated failover configuration.
export function accessConfigOk(env) {
  const id = env.ACCESS_CLIENT_ID || "", secret = env.ACCESS_CLIENT_SECRET || "";
  if (!id && !secret) return true; // optional layer not deployed
  return !!id && secret.length >= 32;
}

export function accessHeaders(env) {
  return env.ACCESS_CLIENT_ID && env.ACCESS_CLIENT_SECRET
    ? { "cf-access-client-id": env.ACCESS_CLIENT_ID, "cf-access-client-secret": env.ACCESS_CLIENT_SECRET } : {};
}

export function failoverConfig(env) {
  const primaries = [env.RAILS_PRIMARY_ORIGIN, env.IDENTITY_PRIMARY_ORIGIN];
  if (primaries.every(v => !v)) return null;
  const ok = primaries.every(v => validPrimaryOrigin(v, env)) && validOrigin(env.RAILS_ORIGIN) &&
    validOrigin(env.IDENTITY_ORIGIN) && !!env.COORDINATOR && accessConfigOk(env) &&
    (env.COORDINATOR_HMAC_KEY || "").length >= 32;
  if (!ok) return { error: "failover misconfigured" };
  return {
    primary: { rails: env.RAILS_PRIMARY_ORIGIN, identity: env.IDENTITY_PRIMARY_ORIGIN },
    standby: { rails: env.RAILS_ORIGIN, identity: env.IDENTITY_ORIGIN },
  };
}

export function upstreamHeaders(incoming, { publicHost, clientIp, secret, websocket }) {
  const headers = new Headers(incoming);
  for (const name of STRIP_REQUEST) headers.delete(name);
  if (!websocket) headers.delete("upgrade");
  for (const name of [...headers.keys()]) if (name.startsWith("cf-")) headers.delete(name);
  headers.set("x-forwarded-host", publicHost);
  headers.set("x-forwarded-proto", "https");
  headers.set(CLIENT_IP_HEADER, clientIp || "");
  headers.set(ORIGIN_AUTH_HEADER, secret);
  return headers;
}

export function downstreamHeaders(upstream, { service, cacheable, publicHost, originHost }) {
  const headers = new Headers(upstream);
  for (const name of STRIP_RESPONSE) headers.delete(name);
  if (cacheable) {
    headers.delete("set-cookie");
  } else {
    // Authenticated pages and API answers are never stored at the edge or by shared caches.
    const current = headers.get("cache-control") || "";
    if (!/\b(no-store|private)\b/i.test(current)) headers.set("cache-control", "private, no-store");
  }
  if (!headers.has("strict-transport-security")) headers.set("strict-transport-security", "max-age=31536000");
  if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  if (!headers.has("referrer-policy")) headers.set("referrer-policy", "strict-origin-when-cross-origin");
  if (!headers.has("x-frame-options") && !/frame-ancestors/i.test(headers.get("content-security-policy") || "")) {
    if (service === "identity") headers.set("content-security-policy", "frame-ancestors 'none'");
    else headers.set("x-frame-options", "SAMEORIGIN");
  }
  // A redirect that names the run.app origin would leak it and bypass the edge; point it back here.
  const location = headers.get("location");
  if (location) {
    try {
      const url = new URL(location);
      if (url.hostname === originHost) {
        url.hostname = publicHost;
        url.protocol = "https:";
        url.port = "";
        headers.set("location", url.toString());
      }
    } catch { /* relative Location stays as it is */ }
  }
  return headers;
}

// ---- proxying -------------------------------------------------------------------------------------------------

async function proxy(request, env, { origin, service, extra = {}, timeoutMs = 0, retryIdempotent = false }) {
  const incoming = new URL(request.url);
  const originUrl = new URL(origin);
  const target = new URL(originUrl);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  const websocket = service === "rails" && incoming.pathname === "/cable" &&
    (request.headers.get("upgrade") || "").toLowerCase() === "websocket";
  const cacheable = isCacheableAsset(request.method, incoming.pathname, incoming.search);
  const originControlled = cacheable && isVersionedPublicAsset(request.method, incoming.pathname, incoming.search);
  const headers = upstreamHeaders(request.headers, {
    publicHost: incoming.hostname, clientIp: request.headers.get("cf-connecting-ip"),
    secret: env.ORIGIN_AUTH_SECRET, websocket,
  });
  if (cacheable) {
    headers.delete("cookie");
    headers.delete("authorization");
  }
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);

  const idempotent = IDEMPOTENT.has(request.method);
  const init = {
    method: request.method, headers, redirect: "manual",
    // The body stream is passed through untouched (no buffering) for uploads and imports.
    body: idempotent ? undefined : request.body,
  };
  // Only fingerprinted assets may be stored at the edge. Everything else bypasses the cache entirely
  // (`cache: "no-store"` needs compatibility_date 2024-11-11 or later).
  if (originControlled) init.cf = { cacheEverything: true };
  else if (cacheable) init.cf = { cacheEverything: true, cacheTtl: 31536000 };
  else init.cache = "no-store";
  // Only idempotent requests get a timeout: aborting a POST could hide a write that did commit.
  if (timeoutMs && idempotent && !websocket) init.signal = AbortSignal.timeout(timeoutMs);

  let upstream;
  try {
    upstream = await fetch(target.toString(), init);
  } catch (error) {
    // At most one retry, and only for GET/HEAD (a cold-starting standby may drop the first connection).
    if (!(retryIdempotent && idempotent && !websocket)) throw error;
    if (init.signal) init.signal = AbortSignal.timeout(timeoutMs);
    upstream = await fetch(target.toString(), init);
  }
  if (websocket && upstream.status === 101) return upstream;

  return new Response(upstream.body, {
    status: upstream.status, statusText: upstream.statusText,
    headers: downstreamHeaders(upstream.headers, {
      service, cacheable, publicHost: incoming.hostname, originHost: originUrl.hostname,
    }),
  });
}

// Statuses Cloudflare itself returns when the tunnel or the origin behind it is unreachable.
const EDGE_ORIGIN_ERRORS = new Set([502, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530]);

export function unavailable(request, { reason, retryAfter }) {
  const url = new URL(request.url);
  const accept = request.headers.get("accept") || "";
  const json = accept.includes("application/json") || url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/");
  const messages = {
    "local-unavailable": "BillieWeather is briefly unavailable. Please try again in a minute.",
    "standby-readonly": "BillieWeather is running on its standby in read-only mode. Changes cannot be saved right now; please try again later.",
    "standby-unavailable": "BillieWeather's standby is starting. Please try again in a minute.",
    "write-freeze": "BillieWeather is being moved to new hardware and is paused for a few minutes. Nothing is lost; please try again shortly.",
  };
  const message = messages[reason] || messages["local-unavailable"];
  const headers = { "retry-after": String(retryAfter), "cache-control": "no-store", "x-billie-edge": reason };
  if (json) {
    return new Response(JSON.stringify({ error: "temporarily_unavailable", reason, message, retry_after: retryAfter }),
      { status: 503, headers: { ...headers, "content-type": "application/json" } });
  }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>BillieWeather</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#222}</style>` +
    `</head><body><h1>BillieWeather</h1><p>${message}</p></body></html>`;
  return new Response(request.method === "HEAD" ? null : html, { status: 503, headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
}

// ---- routing decision (cached in-isolate; the Coordinator is off the hot path) ---------------------------------

let routeCache = null; // {value, at}
const warm = new Map(); // standby origin -> {at, promise}

export function resetIsolateState() {
  routeCache = null;
  warm.clear();
}

function coordinator(env) {
  return env.COORDINATOR.get(env.COORDINATOR.idFromName("global"));
}

async function callCoordinator(env, path, body) {
  const init = body === undefined ? { method: "GET" } : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } };
  const response = await coordinator(env).fetch(`https://coordinator${path}`, init);
  return { status: response.status, body: await response.json() };
}

export async function routeDecision(env) {
  const now = Date.now();
  if (routeCache && now - routeCache.at < ROUTE_CACHE_MS) return routeCache.value;
  try {
    const { status, body } = await callCoordinator(env, "/route");
    if (status !== 200 || !body.mode) throw new Error("bad route");
    routeCache = { value: { mode: body.mode, writer: body.writer, epoch: body.epoch }, at: now };
  } catch {
    // Coordinator unreachable: keep the last decision; with none, the Mac stays primary (Cloud never writes
    // without a recorded grant, and its writes are fenced in Neon by epoch anyway).
    if (!routeCache) return { mode: "normal", writer: "local", epoch: 0 };
  }
  return routeCache.value;
}

const HEALTH_PATH = { rails: "/up", identity: "/health" };

function probeHeaders(env, { primary }) {
  const headers = { [ORIGIN_AUTH_HEADER]: env.ORIGIN_AUTH_SECRET, "x-forwarded-host": env.RAILS_HOST, "x-forwarded-proto": "https" };
  if (primary) Object.assign(headers, accessHeaders(env));
  return headers;
}

export async function probe(origin, service, env, { primary, timeoutMs }) {
  try {
    const url = new URL(HEALTH_PATH[service], origin).toString();
    const response = await fetch(url, { method: "GET", headers: probeHeaders(env, { primary }), redirect: "manual",
      cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel?.();
    return response.status;
  } catch {
    return 0;
  }
}

// One wake-up probe per standby origin (shared by concurrent requests), with a long timeout, before a
// non-idempotent request is sent there exactly once.
export function ensureWarm(origin, service, env) {
  const now = Date.now();
  const entry = warm.get(origin);
  if (entry && (entry.promise || now - entry.at < WARM_FOR_MS)) return entry.promise || Promise.resolve(true);
  const promise = probe(origin, service, env, { primary: false, timeoutMs: COLD_START_TIMEOUT_MS }).then(status => {
    if (status === 200) warm.set(origin, { at: Date.now(), promise: null });
    else warm.delete(origin);
    return status === 200;
  });
  warm.set(origin, { at: now, promise });
  return promise;
}

async function failoverFetch(request, env, route, config) {
  const decision = await routeDecision(env);
  const { service } = route;
  const websocket = (request.headers.get("upgrade") || "").toLowerCase() === "websocket";
  const epoch = String(decision.epoch);
  if (decision.mode === "normal") {
    const extra = { ...accessHeaders(env), [EPOCH_HEADER]: epoch, [WRITER_HEADER]: decision.writer };
    try {
      const response = await proxy(request, env, { origin: config.primary[service], service, extra });
      if (EDGE_ORIGIN_ERRORS.has(response.status) && !response.webSocket) {
        await response.body?.cancel?.();
        return unavailable(request, { reason: "local-unavailable", retryAfter: 60 });
      }
      return response;
    } catch {
      // Inside the 5-minute window the standby is not woken: the visitor sees a maintenance answer.
      return unavailable(request, { reason: "local-unavailable", retryAfter: 60 });
    }
  }

  const standby = config.standby[service];
  const write = decision.mode === "failover-write" && decision.writer === "cloud";
  const idempotent = IDEMPOTENT.has(request.method);
  if (!write && (!idempotent || websocket)) return unavailable(request, { reason: "standby-readonly", retryAfter: 300 });
  const extra = { [STANDBY_HEADER]: write ? "write" : "readonly", [EPOCH_HEADER]: epoch, [WRITER_HEADER]: decision.writer };
  if (!idempotent && !(await ensureWarm(standby, service, env))) {
    return unavailable(request, { reason: "standby-unavailable", retryAfter: 60 });
  }
  try {
    return await proxy(request, env, { origin: standby, service, extra, timeoutMs: COLD_START_TIMEOUT_MS, retryIdempotent: true });
  } catch {
    return unavailable(request, { reason: "standby-unavailable", retryAfter: 60 });
  }
}

// ---- authenticated control endpoints (Mac agent and owner CLI) -------------------------------------------------

const encoder = new TextEncoder();
const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

export async function signingString(method, path, ts, nonce, body) {
  return `BILLIE-EDGE-V1\n${method}\n${path}\n${ts}\n${nonce}\n${await sha256Hex(body)}`;
}

export async function sign(key, method, path, ts, nonce, body) {
  const k = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, encoder.encode(await signingString(method, path, ts, nonce, body))));
}

async function verifySignature(key, signature, text) {
  if (!/^[0-9a-f]{64}$/.test(signature || "")) return false;
  const bytes = new Uint8Array(signature.match(/../g).map(h => parseInt(h, 16)));
  const k = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", k, bytes, encoder.encode(text)); // constant-time comparison
}

const CONTROL = { heartbeat: "POST", reconciled: "POST", "neon-report": "POST", "incident-clear": "POST", status: "GET" };
const MAX_CONTROL_BODY = 8192;

function controlJson(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

async function control(request, env, ctx, config) {
  const url = new URL(request.url);
  const name = url.pathname.slice(CONTROL_PREFIX.length);
  if (!Object.hasOwn(CONTROL, name)) return controlJson(404, { ok: false });
  if (request.method !== CONTROL[name]) return controlJson(405, { ok: false });
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_CONTROL_BODY) return controlJson(413, { ok: false });
  const text = request.method === "GET" ? "" : await request.text();
  if (text.length > MAX_CONTROL_BODY) return controlJson(413, { ok: false });

  const tsText = request.headers.get("x-billie-timestamp") || "";
  const nonce = request.headers.get("x-billie-nonce") || "";
  const signature = (request.headers.get("x-billie-signature") || "").toLowerCase();
  const ts = /^\d{13}$/.test(tsText) ? Number(tsText) : NaN;
  const denied = () => controlJson(401, { ok: false, error: "unauthorized" });
  if (!Number.isSafeInteger(ts) || Math.abs(Date.now() - ts) > SIGNATURE_WINDOW_MS) return denied();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return denied();
  const signed = await signingString(request.method, url.pathname, tsText, nonce, text);
  if (!(await verifySignature(env.COORDINATOR_HMAC_KEY, signature, signed))) return denied();

  let body = {};
  if (text) {
    try { body = JSON.parse(text); } catch { return controlJson(400, { ok: false, error: "invalid json" }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return controlJson(400, { ok: false, error: "invalid json" });
  }
  const result = await callCoordinator(env, `/${name}`, { nonce, ts, body });
  if (result.body?.transitions?.length) after(env, ctx, result.body.transitions, config);
  return controlJson(result.status, result.body);
}

// ---- notifications and transition side effects ---------------------------------------------------------------

async function emailMessageClass() {
  try {
    return (await import("cloudflare:email")).EmailMessage;
  } catch {
    return class EmailMessage { constructor(from, to, raw) { Object.assign(this, { from, to, raw }); } };
  }
}

// Owner notification through an Email Routing send_email binding (OWNER_NOTIFY) to a verified destination.
// A no-op unless OWNER_NOTIFY, NOTIFY_FROM and NOTIFY_TO are all configured. Never throws.
export async function notify(env, event) {
  if (!env.OWNER_NOTIFY || !env.NOTIFY_FROM || !env.NOTIFY_TO) return false;
  try {
    const subject = `[BillieWeather edge] ${event.type} (epoch ${event.epoch}, writer ${event.writer})`;
    const lines = Object.entries(event).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`);
    const raw = [
      `From: BillieWeather Edge <${env.NOTIFY_FROM}>`, `To: <${env.NOTIFY_TO}>`, `Subject: ${subject}`,
      `Date: ${new Date().toUTCString()}`, `Message-ID: <edge-${event.epoch}-${event.seq}-${Date.now()}@${env.NOTIFY_FROM.split("@")[1]}>`,
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", ...lines, "",
    ].join("\r\n");
    const EmailMessage = await emailMessageClass();
    await env.OWNER_NOTIFY.send(new EmailMessage(env.NOTIFY_FROM, env.NOTIFY_TO, raw));
    return true;
  } catch (error) {
    console.log(JSON.stringify({ edge: "notify-failed", type: event.type, error: String(error?.message || error).slice(0, 200) }));
    return false;
  }
}

function after(env, ctx, transitions, config) {
  routeCache = null; // this isolate follows the new decision at once
  const work = transitions.map(event => notify(env, event));
  // Entering failover: wake each standby once (long timeout) so the first visitor does not pay the cold start.
  if (transitions.some(e => e.type === "failover-readonly" || e.type === "failover-write" || e.type === "failback-aborted")) {
    work.push(ensureWarm(config.standby.rails, "rails", env), ensureWarm(config.standby.identity, "identity", env));
  }
  const all = Promise.allSettled(work);
  if (ctx?.waitUntil) ctx.waitUntil(all);
  return all;
}

// ---- entry points --------------------------------------------------------------------------------------------

// Cutover write freeze (docs/campaigns/local-first-production/CUTOVER.md). WRITE_FREEZE="1" answers every request except the
// two health paths with 503 + Retry-After and forwards nothing, in legacy and in failover mode. GETs are frozen as well, because
// the pre-standby images write on some GETs (session touch, OAuth callbacks). Unset the variable (or set it to anything but "1")
// and redeploy to lift it.
export function writeFrozen(request, env) {
  if (env.WRITE_FREEZE !== "1") return false;
  const path = new URL(request.url).pathname;
  return !(request.method === "GET" && (path === "/up" || path === "/health"));
}

export default {
  async fetch(request, env, ctx) {
    const incoming = new URL(request.url);
    const route = originFor(incoming.hostname, env);
    if (!route) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    if (!incoming.pathname.startsWith(CONTROL_PREFIX) && writeFrozen(request, env)) return unavailable(request, { reason: "write-freeze", retryAfter: 120 });
    const config = failoverConfig(env);
    const secretOk = !!env.ORIGIN_AUTH_SECRET && env.ORIGIN_AUTH_SECRET.length >= 32;
    if (!secretOk || config?.error || (!config && !validOrigin(route.origin))) {
      // Fail closed: never forward without the origin credential or to an unexpected origin.
      return new Response("Service unavailable", { status: 503, headers: { "cache-control": "no-store" } });
    }
    if (incoming.protocol !== "https:") {
      incoming.protocol = "https:";
      return Response.redirect(incoming.toString(), 308);
    }
    if (incoming.pathname.startsWith(CONTROL_PREFIX)) {
      // Control endpoints exist only on the API host and only in failover mode; never forwarded to an origin.
      if (!config || incoming.hostname.toLowerCase() !== (env.RAILS_HOST || "").toLowerCase()) {
        return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
      }
      return control(request, env, ctx, config);
    }
    if (!config) return proxy(request, env, { origin: route.origin, service: route.service });
    return failoverFetch(request, env, route, config);
  },

  // Cron Trigger (every minute): probe the tunnel origins and record the result in the Coordinator, so the
  // 5-minute and 1-minute windows advance without any visitor traffic. Never touches Cloud Run.
  async scheduled(controller, env, ctx) {
    const config = failoverConfig(env);
    if (!config || config.error || !env.ORIGIN_AUTH_SECRET) return null;
    const [rails, identity] = await Promise.all([
      probe(config.primary.rails, "rails", env, { primary: true, timeoutMs: PROBE_TIMEOUT_MS }),
      probe(config.primary.identity, "identity", env, { primary: true, timeoutMs: PROBE_TIMEOUT_MS }),
    ]);
    const result = await callCoordinator(env, "/probe", { ok: rails === 200 && identity === 200, rails, identity });
    if (result.body?.transitions?.length) await after(env, ctx, result.body.transitions, config);
    return result.body;
  },
};
