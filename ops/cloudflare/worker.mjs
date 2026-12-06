// BillieWeather edge proxy: public hostnames on billieweather.com -> private Cloud Run origins.
//
// Why a Worker: Cloud Run domain mappings are not offered in us-east5, a global external Application
// Load Balancer costs a fixed monthly forwarding-rule fee, and Firebase Hosting forwards only the
// `__session` cookie (Rails needs its own session cookie). The zone is already on Cloudflare.
//
// Configuration (wrangler vars, not secrets): RAILS_HOST, IDENTITY_HOST (public hostnames) and
// RAILS_ORIGIN, IDENTITY_ORIGIN (https://<service>-<number>.us-east5.run.app).
// Secret: ORIGIN_AUTH_SECRET (same value as the origins' BILLIE_ORIGIN_AUTH_SECRET).

export const ORIGIN_AUTH_HEADER = "x-billie-origin-auth";
export const CLIENT_IP_HEADER = "x-billie-client-ip";

// Hop-by-hop headers (RFC 9110 7.6.1) plus anything a client must not be able to assert to the origin.
const STRIP_REQUEST = [
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer",
  "transfer-encoding", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip",
  "client-ip", "true-client-ip", ORIGIN_AUTH_HEADER, CLIENT_IP_HEADER, "x-serverless-authorization",
];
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

function validOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.pathname === "/" && !url.search && url.hostname.endsWith(".run.app");
  } catch {
    return false;
  }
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

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    const route = originFor(incoming.hostname, env);
    if (!route) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    if (!validOrigin(route.origin) || !env.ORIGIN_AUTH_SECRET || env.ORIGIN_AUTH_SECRET.length < 32) {
      // Fail closed: never forward without the origin credential or to an unexpected origin.
      return new Response("Service unavailable", { status: 503, headers: { "cache-control": "no-store" } });
    }
    if (incoming.protocol !== "https:") {
      incoming.protocol = "https:";
      return Response.redirect(incoming.toString(), 308);
    }

    const origin = new URL(route.origin);
    const target = new URL(origin);
    target.pathname = incoming.pathname;
    target.search = incoming.search;
    const websocket = route.service === "rails" && incoming.pathname === "/cable" &&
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

    const init = {
      method: request.method, headers, redirect: "manual",
      // The body stream is passed through untouched (no buffering) for uploads and imports.
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    };
    // Only fingerprinted assets may be stored at the edge. Everything else bypasses the cache entirely
    // (`cache: "no-store"` needs compatibility_date 2024-11-11 or later).
    if (originControlled) init.cf = { cacheEverything: true };
    else if (cacheable) init.cf = { cacheEverything: true, cacheTtl: 31536000 };
    else init.cache = "no-store";
    const upstream = await fetch(target.toString(), init);
    if (websocket && upstream.status === 101) return upstream;

    return new Response(upstream.body, {
      status: upstream.status, statusText: upstream.statusText,
      headers: downstreamHeaders(upstream.headers, {
        service: route.service, cacheable, publicHost: incoming.hostname, originHost: origin.hostname,
      }),
    });
  },
};
