// Pre-deploy gate for the website build: node ops/cloudflare/site/check-dist.mjs <dist-dir>
// The site build (site/build.mjs) writes dist/_headers; this refuses a build whose _headers misses the
// security policy below, that lacks a required page or the 404 page, or whose HTML would break under its
// CSP (scripts, inline handlers, inline styles, third-party resources).
import { readFileSync, readdirSync, statSync, existsSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const REQUIRED_PAGES = ["/", "/privacy", "/terms", "/download", "/support"];

export const PUBLIC_PATHS = ["", "/es", "/ja", "/ko", "/zh-CN", "/zh-TW"].flatMap(prefix =>
  ["/", "/features", "/about", "/download", "/support"].map(path => prefix + path));
const publicFiles = new Set(["404.html", ...PUBLIC_PATHS.map(path =>
  (path.endsWith("/") ? path + "index" : path).slice(1) + ".html")]);
// A public-only build may also carry the approved policies (site/build.mjs adds them only when
// site/legal-approved.json is approved): both or neither, never with the draft banner.
export const LEGAL_PATHS = ["/privacy", "/terms"];
const LEGAL_FILES = new Set(["privacy.html", "terms.html"]);
// Links the published policies may contain besides site pages.
const LEGAL_EXTERNAL = new Set(["mailto:support@billieweather.com", "https://policies.google.com/privacy",
  "https://developers.google.com/terms/api-services-user-data-policy"]);

export function parseHeaders(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split("\n")) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      current = { pattern: raw.trim(), headers: {} };
      rules.push(current);
      continue;
    }
    if (!current) throw new Error(`header line before any path pattern: ${raw}`);
    const at = raw.indexOf(":");
    if (at < 0) throw new Error(`malformed header line: ${raw}`);
    current.headers[raw.slice(0, at).trim().toLowerCase()] = raw.slice(at + 1).trim();
  }
  return rules;
}

export function parseCsp(value) {
  const out = {};
  for (const part of value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out[name.toLowerCase()] = sources;
  }
  return out;
}

// Returns a list of human-readable CSP problems for one HTML document.
export function scanHtml(html, csp) {
  const problems = [];
  const allowsInlineStyle = (csp["style-src"] || []).includes("'unsafe-inline'");
  if (/<script\b/i.test(html)) problems.push("contains <script> (CSP has no script-src)");
  if (/<[^>]+\son[a-z]+\s*=/i.test(html)) problems.push("contains an inline event handler attribute");
  if (/href\s*=\s*["']?\s*javascript:/i.test(html)) problems.push("contains a javascript: URL");
  if (!allowsInlineStyle && /<style\b/i.test(html)) problems.push("contains a <style> element (style-src 'self' only)");
  if (!allowsInlineStyle && /<[^>]+\sstyle\s*=/i.test(html)) problems.push("contains a style= attribute (style-src 'self' only)");
  if (/<(iframe|object|embed|frame)\b/i.test(html)) problems.push("embeds a frame or object");
  // Third-party subresources (links to other sites in <a href> are fine; fetched resources are not).
  const fetched = /<(?:img|source|link|video|audio|track)\b[^>]*?\s(?:src|srcset|href)\s*=\s*["']?\s*(?:https?:)?\/\/([^\s"'>/]+)/gi;
  for (const match of html.matchAll(fetched)) {
    const tag = match[0];
    if (/^<link\b/i.test(tag) && !/rel\s*=\s*["']?[^"'>]*\b(stylesheet|icon|preload|manifest|apple-touch-icon)\b/i.test(tag)) continue;
    problems.push(`loads a third-party resource from ${match[1]}`);
  }
  return problems;
}

function htmlFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...htmlFiles(path));
    else if (name.endsWith(".html")) out.push(path);
  }
  return out;
}

// html_handling = "auto-trailing-slash" (wrangler.toml, site/README.md): /privacy answers 200 from
// privacy.html; a privacy/index.html would answer /privacy with a redirect instead, so require the flat file.
export function pageFile(dist, page) {
  const base = page.replace(/^\/+|\/+$/g, "");
  const file = page.endsWith("/") ? join(dist, base, "index.html") : join(dist, `${base}.html`);
  return existsSync(file) ? file : null;
}

const NO_SOURCES = ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "*", "http:", "https:", "data:"];

// The security policy every deployed build must meet. Returns problems; empty means it passes.
export function checkHeaders(headersText) {
  let rules;
  try { rules = parseHeaders(headersText); } catch (error) { return [`_headers: ${error.message}`]; }
  const h = (rules.find((r) => r.pattern === "/*") || {}).headers;
  if (!h) return ["_headers has no /* rule"];
  const problems = [];
  const need = (ok, text) => { if (!ok) problems.push(`_headers /*: ${text}`); };
  const hsts = h["strict-transport-security"] || "";
  need(Number((hsts.match(/max-age=(\d+)/) || [])[1] || 0) >= 31536000, "Strict-Transport-Security max-age must be at least one year");
  need(!/preload/i.test(hsts), "HSTS preload is a one-way list submission; only the owner adds it");
  need(h["x-content-type-options"] === "nosniff", "X-Content-Type-Options: nosniff");
  need(["strict-origin-when-cross-origin", "strict-origin", "same-origin", "no-referrer"].includes(h["referrer-policy"]),
    "Referrer-Policy must be strict-origin-when-cross-origin or stricter");
  for (const feature of ["camera", "microphone", "geolocation"]) {
    need(new RegExp(`\\b${feature}=\\(\\)`).test(h["permissions-policy"] || ""), `Permissions-Policy must disable ${feature}`);
  }
  const csp = parseCsp(h["content-security-policy"] || "");
  need(String(csp["default-src"]) === "'none'", "CSP default-src 'none'");
  for (const d of ["frame-ancestors", "base-uri", "form-action"]) need(String(csp[d]) === "'none'", `CSP ${d} 'none'`);
  need(!csp["script-src"] && !csp["connect-src"], "CSP must not allow scripts or connections (zero-JS site)");
  for (const [name, sources] of Object.entries(csp)) {
    for (const bad of NO_SOURCES) {
      if (bad === "data:" && name === "img-src") continue; // inline data: images cannot run code
      need(!sources.includes(bad), `CSP ${name} must not allow ${bad}`);
    }
  }
  return problems;
}

export function checkDist(dist, publicOnly = false) {
  if (!existsSync(dist)) return [`build output ${dist} does not exist`];
  const headersPath = join(dist, "_headers");
  if (!existsSync(headersPath)) return ["build has no _headers (site/build.mjs writes it)"];
  const headersText = readFileSync(headersPath, "utf8");
  const problems = checkHeaders(headersText);
  if (problems.length) return problems;
  const csp = parseCsp(parseHeaders(headersText).find((r) => r.pattern === "/*").headers["content-security-policy"]);
  for (const page of (publicOnly ? PUBLIC_PATHS : REQUIRED_PAGES)) if (!pageFile(dist, page)) problems.push(`missing page ${page}`);
  if (!existsSync(join(dist, "404.html"))) problems.push("missing 404.html (not_found_handling = 404-page)");
  const legal = publicOnly && LEGAL_PATHS.some(page => pageFile(dist, page));
  if (legal) for (const page of LEGAL_PATHS) if (!pageFile(dist, page)) problems.push(`public policies are incomplete: missing ${page}`);
  const allowedPaths = legal ? [...PUBLIC_PATHS, ...LEGAL_PATHS] : PUBLIC_PATHS;
  for (const file of htmlFiles(dist)) {
    const html = readFileSync(file, "utf8");
    if (publicOnly) {
      const policy = legal && LEGAL_FILES.has(relative(dist, file));
      if (!publicFiles.has(relative(dist, file)) && !policy) problems.push(`unexpected public page ${file}`);
      if (policy && /Draft — pending review|\[OWNER:/.test(html)) problems.push(`public policy ${file} is still a draft`);
      if (/<(?:form|input|textarea|button)\b/i.test(html)) problems.push("public preview contains an input control");
      for (const anchor of html.matchAll(/<a\b[^>]*>/gi)) {
        const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(anchor[0]);
        const target = href?.slice(1).find(value => value !== undefined);
        const [path, fragment, extra] = (target || "").split("#");
        if (policy && LEGAL_EXTERNAL.has(target)) continue;
        if ((!path && !fragment) || (path && !allowedPaths.includes(path)) || (fragment && !/^[\w-]+$/.test(fragment)) || extra !== undefined) problems.push(`unexpected public link ${target}`);
      }
    }
    for (const problem of scanHtml(html, csp)) problems.push(`${relative(dist, file)}: ${problem}`);
  }
  return problems;
}

// realpath: on macOS $TMPDIR is /var/... while the module URL resolves to /private/var/...
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2];
  if (!dist) {
    console.error("usage: node check-dist.mjs <dist-dir>");
    process.exit(2);
  }
  const problems = checkDist(dist, process.argv.includes("--public-only"));
  if (problems.length) {
    for (const p of problems) console.error(`check-dist: ${p}`);
    process.exit(1);
  }
  console.log(`check-dist: ${dist} has every required page and meets the header policy and its CSP`);
}
