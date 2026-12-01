#!/usr/bin/env node
// Serves site/dist on a free local port with Cloudflare Workers Static Assets semantics
// (html_handling "auto-trailing-slash", not_found_handling "404-page"), then checks that every
// page returns 200, every internal link and asset resolves, external links stay on the allowlist,
// and the pages contain no scripts or inline styles (so the strict CSP in _headers holds).
// Optional: --screenshots <dir> saves mobile and desktop screenshots with playwright-core if it is
// installed (clients/universal/node_modules). The server is always stopped before exit.
//
// Usage: node site/build.mjs && node site/check.mjs [--screenshots <dir>]

import {createServer} from "node:http";
import {existsSync, readFileSync, readdirSync, statSync, mkdirSync} from "node:fs";
import {dirname, extname, join, normalize, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {createRequire} from "node:module";

const SITE = dirname(fileURLToPath(import.meta.url));
const DIST = join(SITE, "dist");
const LOCALES = ["es", "ja", "ko", "zh-CN", "zh-TW"];
const publicOnly = process.argv.includes("--public-only");
const legalApproved = (() => { try { return JSON.parse(readFileSync(join(SITE, "legal-approved.json"), "utf8")).approved === true; } catch { return false; } })();
// The public-only build publishes the policies once they are approved (site/build.mjs).
const PUBLIC_LEGAL = publicOnly && legalApproved ? ["/privacy", "/terms"] : [];
const PAGES = publicOnly ? [...["", ...LOCALES.map(lang => "/" + lang)].flatMap(prefix => ["/", "/about", "/features", "/download", "/support"].map(path => prefix + path)), ...PUBLIC_LEGAL] : ["/", "/features", "/about", "/download", "/support", "/privacy", "/terms",
  ...LOCALES.flatMap(lang => [`/${lang}/`, `/${lang}/features`, `/${lang}/about`])];
const ALLOWED_EXTERNAL = [/^https:\/\/api\.billieweather\.com\/users\/sign_(in|up)(?:\?locale=(?:es|ja|ko|zh-CN|zh-TW))?$/, /^mailto:support@billieweather\.com$/, /^https:\/\/billieweather\.com\//,
  /^https:\/\/api\.billieweather\.com\/(?:features(?:\?locale=(?:es|ja|ko|zh-CN|zh-TW))?#(?:membership|support)|(?:\?locale=(?:es|ja|ko|zh-CN|zh-TW))?#explore-demo|download\?locale=(?:es|ja|ko|zh-CN|zh-TW))$/,
  // Cited by the Privacy Policy as the Google Sign-In provider's own policy, and Google's API data policy.
  /^https:\/\/policies\.google\.com\/privacy$/, /^https:\/\/developers\.google\.com\/terms\/api-services-user-data-policy$/];
const TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain", ".xml": "application/xml"};

function resolveAsset(pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  if (clean.split("/").some((part) => part.startsWith("_"))) return null; // _headers is config, not content
  const file = (p) => { const f = join(DIST, p); return existsSync(f) && statSync(f).isFile() ? f : null; };
  if (clean === "/") return {file: file("index.html")};
  if (clean.endsWith(".html")) {
    // auto-trailing-slash: /x.html redirects to /x
    if (file(clean)) return {redirect: clean === "/index.html" ? "/" : clean.slice(0, -5)};
    return null;
  }
  if (clean.endsWith("/")) {
    if (file(clean + "index.html")) return {file: file(clean + "index.html")};
    if (file(clean.slice(0, -1) + ".html")) return {redirect: clean.slice(0, -1)};
    return null;
  }
  if (file(clean)) return {file: file(clean)};
  if (file(clean + ".html")) return {file: file(clean + ".html")};
  if (file(clean + "/index.html")) return {redirect: clean + "/"};
  return null;
}

function serve() {
  const server = createServer((req, res) => {
    const {pathname} = new URL(req.url, "http://localhost");
    const hit = resolveAsset(pathname);
    if (hit?.redirect) { res.writeHead(307, {Location: hit.redirect}); return res.end(); }
    const file = hit?.file || join(DIST, "404.html");
    res.writeHead(hit ? 200 : 404, {"Content-Type": TYPES[extname(file)] || "application/octet-stream"});
    res.end(readFileSync(file));
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

async function main() {
  if (!existsSync(join(DIST, "index.html"))) throw new Error("site/dist is missing; run node site/build.mjs first");
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const failures = [];
  const fail = (msg) => failures.push(msg);
  try {
    const seen = new Set();
    const queue = [...PAGES, "/no-such-page"];
    for (const page of queue) {
      const res = await fetch(base + page, {redirect: "manual"});
      const expected = page === "/no-such-page" ? 404 : 200;
      if (res.status !== expected) { fail(`${page}: status ${res.status}, expected ${expected}`); continue; }
      const html = await res.text();
      console.log(`${res.status} ${page}`);
      if (/\bundefined\b|%\{\w+\}/.test(html)) fail(`${page}: unresolved page content`);
      if (/<script\b/i.test(html)) fail(`${page}: contains <script>`);
      if (/\sstyle\s*=/i.test(html)) fail(`${page}: contains an inline style attribute`);
      if (/<style\b/i.test(html)) fail(`${page}: contains a <style> block`);
      if (/\son[a-z]+\s*=/i.test(html)) fail(`${page}: contains an inline event handler`);
      const lang = LOCALES.find(locale => page.startsWith(`/${locale}/`)) || "en";
      if (!html.includes(`<html lang="${lang}">`) || !/<main id="main"/.test(html)) fail(`${page}: missing lang or main landmark`);
      for (const img of html.matchAll(/<img\b[^>]*>/g)) if (!/\balt="/.test(img[0])) fail(`${page}: <img> without alt`);
      if (["/privacy", "/terms"].includes(page)) {
        if (!legalApproved && !html.includes("Draft — pending review")) fail(`${page}: draft banner missing`);
        if (legalApproved && /Draft — pending review|\[OWNER:|Draft for owner review/.test(html)) fail(`${page}: approved policy still shows draft text`);
      }
      for (const [, href] of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
        const url = href.replace(/&amp;/g, "&");
        if (/^(https?:|mailto:)/.test(url)) {
          if (!ALLOWED_EXTERNAL.some((re) => re.test(url))) fail(`${page}: external link not on allowlist: ${url}`);
          continue;
        }
        if (url.startsWith("#")) {
          if (!html.includes(`id="${url.slice(1)}"`)) fail(`${page}: same-page anchor ${url} not found`);
          continue;
        }
        const target = new URL(url, base + page);
        const key = target.pathname;
        if (target.hash) {
          const linked = await (await fetch(base + key)).text();
          if (!linked.includes(`id="${target.hash.slice(1)}"`)) fail(`${page}: anchor ${url} not found`);
        }
        if (seen.has(key)) continue;
        seen.add(key);
        const r = await fetch(base + key, {redirect: "manual"});
        if (r.status !== 200) fail(`${page}: link ${url} -> ${r.status}`);
      }
    }
    // Clean URL behavior the Cloudflare config must reproduce.
    for (const [path, status, location] of [["/features.html", 307, "/features"], ["/missing-page", 404], ["/_headers", 404], ["/robots.txt", 200], ["/sitemap.xml", 200], ["/favicon.ico", 200]]) {
      const r = await fetch(base + path, {redirect: "manual"});
      if (r.status !== status || (location && r.headers.get("location") !== location)) fail(`${path}: got ${r.status} ${r.headers.get("location") || ""}`);
    }

    const shotsIndex = process.argv.indexOf("--screenshots");
    if (shotsIndex > 0) await screenshots(base, resolve(process.argv[shotsIndex + 1]));
  } finally {
    server.close();
  }
  if (failures.length) {
    console.error(`\n${failures.length} problem(s):\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log("\nall checks passed");
}

async function screenshots(base, dir) {
  const require = createRequire(pathToFileURL(join(SITE, "..", "clients", "universal", "package.json")));
  let chromium;
  try { ({chromium} = require("playwright-core")); } catch { console.log("playwright-core not found; skipping screenshots"); return; }
  mkdirSync(dir, {recursive: true});
  let browser;
  try {
    browser = await chromium.launch();
  } catch {
    // The playwright-core version may not match the browsers in the cache; use any installed headless shell.
    const cache = join(process.env.HOME || "", "Library", "Caches", "ms-playwright");
    const shells = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse() : [];
    const executablePath = shells.flatMap((d) => readdirSync(join(cache, d)).map((sub) => join(cache, d, sub, "chrome-headless-shell"))).find(existsSync);
    if (!executablePath) { console.log("no headless Chromium found; skipping screenshots"); return; }
    browser = await chromium.launch({executablePath});
  }
  try {
    for (const [label, viewport] of [["mobile", {width: 390, height: 844}], ["desktop", {width: 1440, height: 900}]]) {
      for (const scheme of ["light", "dark"]) {
        const context = await browser.newContext({viewport, colorScheme: scheme, deviceScaleFactor: label === "mobile" ? 2 : 1});
        const page = await context.newPage();
        const errors = [];
        page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
        const pages = scheme === "light" && !publicOnly ? ["/", "/features", "/about", "/download", "/support", "/privacy", "/terms"] : ["/", "/features", "/about", ...PUBLIC_LEGAL];
        for (const path of pages) {
          await page.goto(base + path, {waitUntil: "load"});
          const name = `${label}-${scheme}-${path === "/" ? "home" : path.slice(1)}.png`;
          await page.screenshot({path: join(dir, name), fullPage: true});
          console.log(`screenshot ${join(dir, name)}`);
        }
        if (errors.length) console.log(`console errors (${label}/${scheme}): ${errors.join("; ")}`);
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
