// node --test ops/cloudflare/site/headers.test.mjs   (offline; uses a scratch directory only)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync, symlinkSync, copyFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHeaders, parseCsp, scanHtml, checkHeaders, checkDist, pageFile, PUBLIC_PATHS } from "./check-dist.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const GOOD = `# comment
/*
  Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()
  Strict-Transport-Security: max-age=31536000; includeSubDomains

/assets/*
  Cache-Control: public, max-age=3600
`;
const csp = parseCsp(parseHeaders(GOOD)[0].headers["content-security-policy"]);

test("parseHeaders reads path rules and lower-cases names", () => {
  const rules = parseHeaders(GOOD);
  assert.deepEqual(rules.map((r) => r.pattern), ["/*", "/assets/*"]);
  assert.equal(rules[1].headers["cache-control"], "public, max-age=3600");
  assert.throws(() => parseHeaders("  X-A: b\n"), /before any path/);
});

test("the header policy accepts a strict zero-JS policy", () => {
  assert.deepEqual(checkHeaders(GOOD), []);
});

test("the header policy refuses each weakening", () => {
  const cases = {
    "max-age=31536000; includeSubDomains": ["max-age=300", /at least one year/],
    "includeSubDomains\n": ["includeSubDomains; preload\n", /preload/],
    "nosniff": ["sniff", /nosniff/],
    "Referrer-Policy: strict-origin-when-cross-origin": ["Referrer-Policy: unsafe-url", /Referrer-Policy/],
    "camera=(), ": ["", /disable camera/],
    "default-src 'none'": ["default-src 'self'", /default-src 'none'/],
    "frame-ancestors 'none'": ["frame-ancestors 'self'", /frame-ancestors/],
    "style-src 'self'": ["style-src 'self' 'unsafe-inline'", /style-src must not allow 'unsafe-inline'/],
    "img-src 'self' data:": ["img-src 'self' https:", /img-src must not allow https:/],
    "base-uri 'none';": ["base-uri 'none'; script-src 'self';", /zero-JS/],
  };
  for (const [from, [to, expected]] of Object.entries(cases)) {
    assert.ok(GOOD.includes(from), from);
    const problems = checkHeaders(GOOD.replace(from, to));
    assert.ok(problems.some((p) => expected.test(p)), `${from} -> ${to}: ${JSON.stringify(problems)}`);
  }
  assert.deepEqual(checkHeaders("/assets/*\n  Cache-Control: x\n"), ["_headers has no /* rule"]);
});

test("scanHtml flags what the CSP would block", () => {
  const ok = '<!doctype html><link rel="stylesheet" href="/assets/site.css"><img src="/logo.svg" alt="">'
    + '<a href="https://api.billieweather.com/users/sign_in">Sign in</a><link rel="canonical" href="https://billieweather.com/">';
  assert.deepEqual(scanHtml(ok, csp), []);
  const cases = {
    "<script>alert(1)</script>": /script/,
    '<script src="/a.js"></script>': /script/,
    '<button onclick="x()">': /event handler/,
    '<a href="javascript:void(0)">': /javascript:/,
    "<style>body{}</style>": /<style>/,
    '<p style="color:red">': /style=/,
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css">': /third-party.*fonts\.googleapis\.com/,
    '<img src="//cdn.example/x.png">': /third-party.*cdn\.example/,
    '<iframe src="/x"></iframe>': /frame/,
  };
  for (const [html, expected] of Object.entries(cases)) {
    const problems = scanHtml(html, csp);
    assert.ok(problems.some((p) => expected.test(p)), `${html} -> ${JSON.stringify(problems)}`);
  }
});

test("checkDist requires the flat pages, the 404 page and a compliant _headers", () => {
  const dir = mkdtempSync(join(tmpdir(), "billie-site-dist-"));
  try {
    assert.deepEqual(checkDist(dir), ["build has no _headers (site/build.mjs writes it)"]);
    writeFileSync(join(dir, "_headers"), GOOD);
    const page = '<!doctype html><link rel="stylesheet" href="/assets/site.css"><h1>BillieWeather</h1>';
    for (const name of ["index", "404", "privacy", "terms", "download"]) writeFileSync(join(dir, `${name}.html`), page);
    mkdirSync(join(dir, "support"));
    writeFileSync(join(dir, "support", "index.html"), page); // would 307 under auto-trailing-slash
    assert.ok(checkDist(dir).includes("missing page /support"));
    writeFileSync(join(dir, "support.html"), page.replace("<h1>", '<h1 style="x">'));
    assert.ok(checkDist(dir).includes("support.html: contains a style= attribute (style-src 'self' only)"));
    writeFileSync(join(dir, "support.html"), page);
    assert.deepEqual(checkDist(dir), []);
    assert.equal(pageFile(dir, "/"), join(dir, "index.html"));
    assert.equal(pageFile(dir, "/privacy"), join(dir, "privacy.html"));
    writeFileSync(join(dir, "_headers"), GOOD.replace("nosniff", "x"));
    assert.ok(checkDist(dir)[0].includes("nosniff"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(checkDist("/nonexistent-billie-dist")[0].includes("does not exist"));
});

test("the CLI gate runs (and fails closed) even when invoked through a symlinked path", () => {
  const dir = mkdtempSync(join(tmpdir(), "billie-site-cli-"));
  try {
    mkdirSync(join(dir, "real"));
    copyFileSync(join(HERE, "check-dist.mjs"), join(dir, "real", "check-dist.mjs"));
    symlinkSync(join(dir, "real"), join(dir, "link"));
    const run = spawnSync(process.execPath, [join(dir, "link", "check-dist.mjs"), join(dir, "missing-dist")], { encoding: "utf8" });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /does not exist/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DIST = join(HERE, "../../../site/dist");
test("the local site build passes when it exists", { skip: !existsSync(DIST) && "site/dist not built" }, () => {
  assert.deepEqual(checkDist(DIST, !existsSync(join(DIST, "terms.html"))), []);
});

test("public-only builds allow localized informational pages and exclude account and policy routes", () => {
  const dir = mkdtempSync(join(tmpdir(), "billie-public-preview-"));
  try {
    writeFileSync(join(dir, "_headers"), GOOD);
    writeFileSync(join(dir, "404.html"), '<a href="/">Home</a>');
    for (const path of PUBLIC_PATHS) {
      const file = join(dir, (path.endsWith("/") ? path + "index" : path) + ".html");
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(file, '<a href="/features#membership">Membership</a>');
    }
    assert.deepEqual(checkDist(dir, true), []);
    writeFileSync(join(dir, "privacy.html"), "Draft policy");
    writeFileSync(join(dir, "index.html"), "<form></form><a href='/users/sign_up'>Join</a>");
    writeFileSync(join(dir, "account.html"), "Account");
    const errors = checkDist(dir, true).join("\n");
    assert.match(errors, /unexpected public page .*account\.html/);
    assert.match(errors, /public policies are incomplete: missing \/terms/);
    assert.match(errors, /unexpected public link/);
    assert.match(errors, /input control/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test("public-only builds may carry the approved policy pair, never a draft", () => {
  const dir = mkdtempSync(join(tmpdir(), "billie-public-legal-"));
  try {
    writeFileSync(join(dir, "_headers"), GOOD);
    writeFileSync(join(dir, "404.html"), '<a href="/">Home</a>');
    for (const path of PUBLIC_PATHS) {
      const file = join(dir, (path.endsWith("/") ? path + "index" : path) + ".html");
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(file, '<a href="/privacy" hreflang="en">Privacy</a><a href="/terms">Terms</a>');
    }
    const policy = '<a href="/terms">Terms</a><a href="mailto:support@billieweather.com">Mail</a>'
      + '<a href="https://policies.google.com/privacy">Google</a><a href="https://developers.google.com/terms/api-services-user-data-policy">API</a>';
    writeFileSync(join(dir, "privacy.html"), policy);
    writeFileSync(join(dir, "terms.html"), '<a href="/privacy">Privacy</a>');
    assert.deepEqual(checkDist(dir, true), []);
    writeFileSync(join(dir, "terms.html"), "Draft — pending review [OWNER: name]");
    writeFileSync(join(dir, "about.html"), '<a href="https://policies.google.com/privacy">Google</a>');
    const errors = checkDist(dir, true).join("\n");
    assert.match(errors, /terms\.html is still a draft/);
    assert.match(errors, /unexpected public link https:\/\/policies/);  // only the policies may link out
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
