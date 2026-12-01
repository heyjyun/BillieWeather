#!/usr/bin/env node
// Builds the public BillieWeather website (https://billieweather.com) into site/dist/.
// Dependency-free: Node 20+ only. Usage: node site/build.mjs
//
// Inputs (read at build time, never fetched over the network):
//   public/billie-tokens.css           shared design tokens (generated from packages/design-tokens)
//   clients/universal/public/icon.svg  official app icon
//   clients/universal/src-tauri/icons/128x128@2x.png  touch icon
//   docs/legal/PRIVACY_POLICY.md, docs/legal/TERMS_OF_SERVICE.md (optional; placeholder if missing)
//   site/legal-approved.json           {"approved": true} removes the draft banner on the legal pages
// Output: site/dist/ with one <name>.html file per page (clean URLs via Cloudflare's
// auto-trailing-slash HTML handling), 404.html, _headers, robots.txt, sitemap.xml and assets/.

import {mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, copyFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const SITE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SITE, "..");
const DIST = join(SITE, "dist");

export const ORIGIN = "https://billieweather.com";
export const APP = "https://api.billieweather.com";
export const SIGN_IN = `${APP}/users/sign_in`;
export const SIGN_UP = `${APP}/users/sign_up`;
export const SUPPORT_EMAIL = "support@billieweather.com";

// ---------------------------------------------------------------------------
// Minimal Markdown to HTML. Supports ATX headings, paragraphs, unordered and ordered lists
// (one nesting level by indentation), blockquotes, horizontal rules, GitHub-style pipe tables
// (header row + separator row), bold, italic, links and inline code. Every piece of input text is HTML-escaped; raw HTML in Markdown is shown as text.
// ---------------------------------------------------------------------------

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
}

function safeHref(url) {
  let trimmed = url.trim();
  // The legal Markdown links to its sibling documents by file name; map them to the published pages.
  const SIBLINGS = { "PRIVACY_POLICY.md": "/privacy", "TERMS_OF_SERVICE.md": "/terms" };
  trimmed = trimmed.replace(/^(?:\.\/)?(PRIVACY_POLICY|TERMS_OF_SERVICE)\.md(?=$|#)/, (m) => SIBLINGS[m.replace(/^\.\//, "")]);
  // Allow http(s), mailto and scheme-less (relative) links; drop javascript:, data: and the rest.
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !trimmed.startsWith("//")) return trimmed;
  return null;
}

export function inline(text) {
  // Pull code spans out first so their content is not formatted.
  const codes = [];
  let src = String(text).replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  const links = [];
  src = src.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label, url) => {
    const href = safeHref(url);
    const inner = formatEmphasis(escapeHtml(label));
    const html = href
      ? `<a href="${escapeHtml(href)}"${/^https?:/i.test(href) ? ' rel="noopener"' : ""}>${inner}</a>`
      : inner;
    links.push(html);
    return `\u0001${links.length - 1}\u0001`;
  });
  // Bare URLs and email addresses.
  src = escapeHtml(src);
  src = src.replace(/(^|[\s(])(https:\/\/[^\s<)]+[^\s<).,;:])/g, (_, pre, url) => `${pre}<a href="${url}" rel="noopener">${url}</a>`);
  src = src.replace(/(^|[\s(])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (_, pre, mail) => `${pre}<a href="mailto:${mail}">${mail}</a>`);
  src = formatEmphasis(src);
  src = src.replace(/\u0001(\d+)\u0001/g, (_, i) => links[Number(i)]);
  return src.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

function formatEmphasis(html) {
  return html
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "<strong>$1</strong>")
    .replace(/__(?=\S)(.+?)(?<=\S)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*(?=\S)(.+?)(?<=\S)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_(?=\S)(.+?)(?<=\S)_(?![_\w])/g, "$1<em>$2</em>");
}

function slug(text, used) {
  let base = text.toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "section";
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
}

export function markdownToHtml(markdown, {shiftHeadings = 0} = {}) {
  const lines = String(markdown).replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  const used = new Set();
  let para = [];
  let list = null; // {type, items: [{text, children: {type, items}}]}
  let quote = [];
  let table = []; // consecutive lines that start and end with "|"

  const cells = (row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
  const flushTable = () => {
    if (!table.length) return;
    const rows = table;
    table = [];
    if (rows.length < 2 || !cells(rows[1]).every((cell) => /^:?-{3,}:?$/.test(cell))) {
      for (const row of rows) para.push(row.trim()); // not a table: keep the text as a paragraph
      return;
    }
    const head = cells(rows[0]);
    const body = rows.slice(2).map(cells);
    // A scrollable, focusable region keeps wide tables usable on narrow screens and by keyboard.
    out.push(`<div class="table-scroll" role="region" tabindex="0" aria-label="${escapeHtml(head.map((c) => c.replace(/[*_`]/g, "")).join(", "))}"><table>`
      + `<thead><tr>${head.map((cell) => `<th scope="col">${inline(cell)}</th>`).join("")}</tr></thead>`
      + `<tbody>${body.map((row) => `<tr>${head.map((_, i) => `<td>${inline(row[i] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
  };

  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
  };
  const renderList = (l) => `<${l.type}>${l.items.map((it) => `<li>${inline(it.text)}${it.children ? renderList(it.children) : ""}</li>`).join("")}</${l.type}>`;
  const flushList = () => {
    if (list) out.push(renderList(list));
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) out.push(`<blockquote>${markdownToHtml(quote.join("\n"), {shiftHeadings})}</blockquote>`);
    quote = [];
  };
  const flushAll = () => { flushTable(); flushPara(); flushList(); flushQuote(); };

  for (const raw of lines) {
    const line = raw.replace(/\t/g, "    ");
    if (/^\s{0,3}\|.*\|\s*$/.test(line)) { flushPara(); flushList(); flushQuote(); table.push(line); continue; }
    flushTable();
    if (/^\s*>/.test(line)) { flushPara(); flushList(); quote.push(line.replace(/^\s*>\s?/, "")); continue; }
    flushQuote();
    if (!line.trim()) { flushPara(); flushList(); continue; }
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      flushAll();
      const level = Math.min(6, heading[1].length + shiftHeadings);
      const html = inline(heading[2]);
      out.push(`<h${level} id="${slug(html, used)}">${html}</h${level}>`);
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flushAll(); out.push("<hr>"); continue; }
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      flushPara();
      const type = /\d/.test(item[2]) ? "ol" : "ul";
      const nested = item[1].length >= 2 && list && list.items.length;
      if (nested) {
        const parent = list.items[list.items.length - 1];
        parent.children ||= {type, items: []};
        parent.children.items.push({text: item[3]});
      } else {
        if (list && list.type !== type) flushList();
        list ||= {type, items: []};
        list.items.push({text: item[3]});
      }
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      // Continuation line of the last list item.
      const last = list.items[list.items.length - 1];
      const target = last.children ? last.children.items[last.children.items.length - 1] : last;
      target.text += ` ${line.trim()}`;
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushAll();
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// Page templates
// ---------------------------------------------------------------------------

const publicLabels = JSON.parse(readFileSync(join(SITE, "src/public-labels.json"), "utf8"));
export const locales = Object.keys(publicLabels);
const marketingPaths = ["/", "/features", "/about"];

function sitePath(path, locale) {
  return locale === "en" ? path : `/${locale}${path}`;
}

function appLink(path, locale, anchor = "") {
  return `${APP}${path}${locale === "en" ? "" : "?locale=" + locale}${anchor}`;
}

const ICONS = {
  file: '<path d="M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h5"/>',
  overview: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
  insights: '<path d="M12 3v2"/><path d="M5.6 5.6 7 7"/><path d="M18.4 5.6 17 7"/><path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 7a5 5 0 0 0-3 9v2h6v-2a5 5 0 0 0-3-9Z"/>',
  transactions: '<path d="M7 7h13"/><path d="m16 3 4 4-4 4"/><path d="M17 17H4"/><path d="m8 13-4 4 4 4"/>',
  forecast: '<path d="M3 17c3-4 5-6 8-6s4 3 7 3 3-2 3-2"/><path d="M3 21h18"/><path d="M15 4h6v6"/><path d="m21 4-7 7"/>',
  learning: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/><path d="m9 12 2 2 4-4"/>',
  privacy: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6Z"/><path d="m9 12 2 2 4-4"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/>',
  laptop: '<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/>',
  arrow: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
};

function icon(name, size = 24) {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
}

function layout({path, title, description, body, current, locale = "en", publicOnly = false}) {
  const labels = publicLabels[locale];
  const ui = localeCatalog("billie_layout." + locale + ".yml", locale).layout;
  const {community, about} = localeCatalog("billie_business_pages." + locale + ".yml", locale);
  const fullTitle = title ? `${title} · BillieWeather` : "BillieWeather";
  const canonical = ORIGIN + sitePath(path, locale);
  const download = publicOnly || locale === "en" ? sitePath("/download", locale) : appLink("/download", locale);
  const help = publicOnly ? sitePath("/support", locale) : "/support";
  const support = publicOnly ? sitePath("/features", locale) + "#membership" : appLink("/features", locale, "#support");
  const links = [[sitePath("/features", locale), community.page.title], [sitePath("/about", locale), about.title],
    [support, labels.support], [download, labels.download], [help, labels.help]];
  const languageMenu = (marketingPaths.includes(path) || (publicOnly && ["/support", "/download"].includes(path))) ? `<details class="site-languages">
    <summary aria-label="${ui.language}: ${labels.name}">${labels.name}</summary>
    <nav aria-label="${ui.language}">${locales.map(lang => `<a lang="${lang}" hreflang="${lang}" href="${sitePath(path, lang)}"${lang === locale ? ' aria-current="true"' : ""}>${publicLabels[lang].name}</a>`).join("")}</nav>
  </details>` : "";
  const nav = links.map(([href, label]) => `<li><a href="${href}"${current && href === sitePath(current, locale) ? ' aria-current="page"' : ""}>${escapeHtml(label)}</a></li>`).join("");
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(fullTitle)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#F7F8FA" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#101b2b" media="(prefers-color-scheme: dark)">
<meta name="referrer" content="strict-origin-when-cross-origin">
<link rel="canonical" href="${canonical}">
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<meta property="og:site_name" content="BillieWeather">
<meta property="og:title" content="${escapeHtml(fullTitle)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:type" content="website">
<link rel="stylesheet" href="/assets/billie-tokens.css">
<link rel="stylesheet" href="/assets/site.css">
<link rel="stylesheet" href="/assets/billie-business.css">
${path === "/" ? '<link rel="stylesheet" href="/assets/billie-business-home.css">' : ""}
</head>
<body class="site-public">
<a class="skip-link" href="#main">${ui.skip}</a>
<header class="site-header">
  <div class="container header-inner">
    <a class="brand" href="${sitePath("/", locale)}" aria-label="${ui.home}">
      <img src="/assets/icon.svg" width="32" height="32" alt="">
      <span class="brand-name">BillieWeather</span>
    </a>
    <nav class="site-nav" aria-label="${ui.main_navigation}">
      <ul>${nav}</ul>
    </nav>
    <div class="header-actions">
      ${languageMenu}
      ${publicOnly ? `<a class="button button-ghost" href="${sitePath("/support", locale)}#account-access">${ui.log_in}</a>` : `
      <a class="button button-ghost" href="${appLink("/users/sign_in", locale)}">${ui.log_in}</a>
      <a class="button button-primary" href="${appLink("/users/sign_up", locale)}">${ui.sign_up}</a>`}
    </div>
  </div>
</header>
<main id="main" tabindex="-1">
${body}
</main>
<footer class="site-footer">
  <div class="container footer-inner">
    <div class="footer-brand">
      <a class="brand" href="${sitePath("/", locale)}"><img src="/assets/icon.svg" width="28" height="28" alt=""><span class="brand-name">BillieWeather</span></a>
      <p>${about.heading}</p>
    </div>
    <nav aria-label="${ui.main_navigation} · BillieWeather">
      <ul class="footer-links">
        ${publicOnly && !readLegalApproval() ? "" : `<li><a href="/privacy"${locale === "en" ? "" : ' hreflang="en"'}>${labels.privacy}</a></li>
        <li><a href="/terms"${locale === "en" ? "" : ' hreflang="en"'}>${labels.terms}</a></li>`}
        <li><a href="${help}">${labels.help}</a></li>
        <li><a href="${download}">${labels.download}</a></li>
      </ul>
    </nav>
    <p class="footer-meta">${publicOnly ? "" : `<a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a><br>`}© ${new Date().getUTCFullYear()} BillieWeather</p>
  </div>
</footer>
</body>
</html>
`;
}

// The static site and the signed-in Rails pages use the same localized product copy.
function localeCatalog(filename, locale) {
  return JSON.parse(readFileSync(join(ROOT, "config/locales", filename), "utf8"))[locale].billie;
}

const featureList = [
  ["categorization", "learning", "transaction-management"],
  ["insights", "insights", "ai-insights"],
  ["forecasting", "forecast", "cash-flow-forecasting"],
  ["receivables", "transactions", "receivables-risk"],
  ["tax", "file", "tax-preparation"],
  ["dashboard", "overview", "financial-overview"],
];

function preview(home, features, locale) {
  const money = new Intl.NumberFormat(locale, {style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumFractionDigits: 0});
  const metric = amount => money.format(amount);
  const metrics = [["cash", 24600], ["expected", 12800], ["outstanding", 6400], ["at_risk", 1600]];
  const line = "M2 71 L22 64 42 66 61 60 83 62 103 51 124 55 145 47 164 49 184 43 205 46 223 36 244 39 266 31 286 33 307 26 324 29 343 20 362 22 380 15 398 11";
  return `<figure class="bw-workspace-preview" aria-labelledby="workspace-preview-title">
    <figcaption class="bw-workspace-caption"><h2 id="workspace-preview-title">${home.workspace}</h2><span>${home.illustration} · USD</span></figcaption>
    <dl class="bw-preview-metrics">${metrics.map(([key, amount]) => `<div class="bw-preview-metric-${key}"><dt>${home[key]}</dt><dd>${metric(amount)}</dd></div>`).join("")}</dl>
    <div class="bw-preview-chart">
      <h3>${home.forecast}</h3>
      <p class="bw-sr-only">${home.chart_summary.replace("%{start}", metric(24600)).replace("%{finish}", metric(31200))}</p>
      <div class="bw-preview-plot" aria-hidden="true">
        <div class="bw-preview-scale">${[32000, 28000, 24000].map(value => `<span>${value.toLocaleString(locale)}</span>`).join("")}</div>
        <svg viewBox="0 0 400 80" preserveAspectRatio="none" focusable="false">
          <path class="bw-preview-grid" d="M0 4H400 M0 40H400 M0 76H400"/>
          <path class="bw-preview-fill" d="${line} V78 H2Z"/><path class="bw-preview-line" d="${line}"/>
        </svg>
        <div class="bw-preview-days"><span>${home.today}</span>${[30, 60, 90].map(day => `<span>${home.day.replace("%{day}", day)}</span>`).join("")}</div>
      </div>
    </div>
    <div class="bw-preview-risk">
      <div class="bw-preview-risk-heading"><h3>${features.receivables_title}</h3><span>${features.receivables_status}</span></div>
      <div class="bw-preview-aging-bar" aria-hidden="true"></div>
      <div class="bw-preview-aging-key"><span><i></i>${home.current} <b>${metric(4800)}</b></span><span><i></i>${home.past_due} <b>${metric(1600)}</b></span></div>
    </div>
    <div class="bw-preview-assistant">${icon("insights", 22)}<div><h3>${home.assistant_example}</h3><p>${home.insight.replace("%{amount}", metric(1600))}</p></div></div>
  </figure>`;
}

function homePage(locale = "en", publicOnly = false) {
  const labels = publicLabels[locale];
  const ui = localeCatalog("billie_layout." + locale + ".yml", locale).layout;
  const home = localeCatalog("billie_business_home.yml", locale).business_home;
  const {page, features} = localeCatalog("billie_business_pages." + locale + ".yml", locale).community;
  return layout({locale, publicOnly, path: "/", title: home.workspace, description: home.intro, body: `
    <section class="bw-business-hero" aria-labelledby="business-headline">
      <div class="bw-business-hero-inner">
        <div class="bw-business-copy">
          <p class="bw-business-eyebrow">${home.eyebrow}</p>
          <h1 id="business-headline">${home.headline} <span>${home.headline_accent}</span></h1>
          <p class="bw-business-intro">${home.intro}</p>
          <div class="bw-business-actions">
            ${publicOnly ? `<a class="button bw-button bw-business-primary" href="#workspace-preview-title">${labels.demo} ${icon("arrow", 16)}</a><span class="bw-business-welcome">${labels.access_closed}</span>` : `
            <a class="button bw-button bw-business-primary" href="${appLink("/users/sign_up", locale)}">${ui.sign_up} ${icon("arrow", 16)}</a>
            <a class="button bw-button bw-business-demo" href="${appLink("/", locale, "#explore-demo")}">${labels.demo}</a>
            <a class="bw-business-login" href="${appLink("/users/sign_in", locale)}">${ui.log_in}</a>`}
          </div>
          <p class="bw-business-welcome">${home.welcome}</p>
          <ul class="bw-business-assurances">${labels.assurances.map(label => `<li>${escapeHtml(label)}</li>`).join("")}</ul>
        </div>
        ${preview(home, features, locale)}
      </div>
    </section>
    <section class="bw-business-features" id="features" aria-labelledby="features-heading">
      <div class="bw-business-feature-heading"><h2 id="features-heading">${home.workspace_tools}</h2><a class="bw-business-all-features" href="${sitePath("/features", locale)}">${escapeHtml(page.title)} ${icon("arrow", 17)}</a></div>
      <ul class="bw-business-feature-list">${featureList.map(([key, symbol, id]) => `
        <li id="${id}"><a class="bw-business-feature-link" href="${sitePath("/features", locale)}#feature-${key}"${key === "categorization" ? ' id="continuous-learning"' : ""}>
          <i class="bw-business-feature-icon bw-business-icon-${key}">${icon(symbol, 20)}</i>
          <span>${features[key + "_title"]}${key === "receivables" ? `<small>${features.receivables_status}</small>` : ""}</span>
        </a></li>`).join("")}</ul>
    </section>`});
}

function businessHeading(eyebrow, heading, intro) {
  return `<section class="bw-marketing-section bw-about-hero"><div class="bw-section-heading">
    <span class="bw-eyebrow">${eyebrow}</span><h1>${heading}</h1><p>${intro}</p>
  </div></section>`;
}

function featuresPage(locale = "en", publicOnly = false) {
  const {page, features, membership, badges} = localeCatalog("billie_business_pages." + locale + ".yml", locale).community;
  const cards = featureList.map(([key, symbol]) => `<article id="feature-${key}" class="bw-feature-card">
    <div class="bw-feature-card-top"><span class="bw-feature-icon">${icon(symbol)}</span>
    ${key === "receivables" ? `<span class="bw-feature-status">${features.receivables_status}</span>` : ""}</div>
    <h3>${features[key + "_title"]}</h3><p>${features[key + "_body"]}</p>
  </article>`).join("");
  return layout({locale, publicOnly, path: "/features", current: "/features", title: page.title, description: page.intro, body: `
    <div class="bw-community-page">${businessHeading(page.eyebrow, page.heading, page.intro)}
      <section class="bw-marketing-section" id="product-features"><h2>${features.heading}</h2><div class="bw-feature-grid">${cards}</div></section>
      <section class="bw-marketing-section" id="membership"><div class="bw-section-heading">
        <span class="bw-eyebrow">${membership.eyebrow}</span><h2>${membership.heading}</h2><p>${membership.intro}</p>
      </div><p>${membership.badge_note}</p>
        <div class="bw-feature-grid">${["member", "founding_member", "founding_patron"].map(tier => `<article class="bw-feature-card bw-tier-card"><h3>${badges[tier]}</h3><p>${membership[tier + "_body"]}</p></article>`).join("")}</div>
        ${publicOnly ? "" : `<a class="button button-primary" href="${appLink("/features", locale, "#membership")}">${publicLabels[locale].benefits} ${icon("arrow", 16)}</a>`}</section>
    </div>`});
}

function aboutPage(locale = "en", publicOnly = false) {
  const {about, community: {features}} = localeCatalog("billie_business_pages." + locale + ".yml", locale);
  const values = [["privacy", "privacy"], ["control", "learning"], ["honest", "file"]].map(([key, symbol]) =>
    `<article class="bw-feature-card"><span class="bw-feature-icon">${icon(symbol)}</span><h3>${about[key + "_title"]}</h3><p>${about[key + "_body"]}</p></article>`
  ).join("");
  return layout({locale, publicOnly, path: "/about", current: "/about", title: about.title, description: about.intro, body: `
    <div class="bw-about-page">${businessHeading(about.eyebrow, about.heading, about.intro)}
      <section class="bw-marketing-section bw-marketing-split" id="mission">
        <div><span class="bw-eyebrow">${about.mission_eyebrow}</span><h2>${about.mission_heading}</h2></div>
        <div class="bw-about-story"><p>${about.mission_body}</p><p>${about.mission_body_2}</p></div>
      </section>
      <section class="bw-marketing-section" id="values"><div class="bw-section-heading"><span class="bw-eyebrow">${about.believe_eyebrow}</span><h2>${about.believe_heading}</h2></div>
        <div class="bw-feature-grid">${values}</div>
      </section>
      <section class="bw-marketing-section bw-marketing-split" id="name">
        <div><span class="bw-eyebrow">${about.name_eyebrow}</span><h2>${about.name_heading}</h2></div>
        <div class="bw-about-story"><p>${about.name_body}</p><p>${about.name_body_2}</p><p>${about.name_body_3}</p>
          <a href="${sitePath("/features", locale)}#feature-receivables">${features.receivables_title} · ${features.receivables_status}</a>
        </div>
      </section>
    </div>`});
}

function pageHeader(eyebrow, title, intro) {
  return `
<section class="page-hero">
  <div class="container narrow">
    <p class="eyebrow">${eyebrow}</p>
    <h1>${title}</h1>
    ${intro ? `<p class="page-intro">${intro}</p>` : ""}
  </div>
</section>`;
}

function downloadPage() {
  // No build is publicly hosted today: desktop releases are ad hoc signed and not notarized
  // (docs/dual-mac/RELEASE_WORKFLOW.md, docs/releases/0.9.0-beta.1.md), and no public release URL
  // is configured. Add a card with a real HTTPS link here once a build is publicly hosted.
  const platforms = [
    {name: "macOS", req: "Apple silicon Mac", status: "Coming soon"},
    {name: "Windows", req: "Windows PC", status: "Coming soon"},
  ];
  return layout({
    path: "/download",
    current: "/download",
    title: "Download",
    description: "Use BillieWeather in your browser today. The macOS and Windows apps are coming soon.",
    body: `${pageHeader("Download", "Get BillieWeather", "Use BillieWeather in your browser today. Native desktop apps for macOS and Windows are coming soon.")}
<section class="section section-tight">
  <div class="container narrow">
    <div class="download-web">
      <span class="feature-icon">${icon("globe", 28)}</span>
      <div>
        <h2>Web app</h2>
        <p>Available now in any modern browser. Your account works across all BillieWeather apps.</p>
        <div class="hero-actions">
          <a class="button button-primary" href="${SIGN_UP}">Create account</a>
          <a class="button button-secondary" href="${SIGN_IN}">Sign in</a>
        </div>
      </div>
    </div>
    <ul class="download-grid">
      ${platforms.map((p) => `<li class="download-card">
        <span class="feature-icon">${icon("laptop", 26)}</span>
        <h2>${p.name}</h2>
        <p>${p.req}</p>
        <span class="badge">${p.status}</span>
      </li>`).join("\n      ")}
    </ul>
    <p class="muted">Want to know when the desktop apps are ready, or need help? Email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>
  </div>
</section>`,
  });
}

function supportPage() {
  return layout({
    path: "/support",
    current: "/support",
    title: "Support",
    description: "Get help with BillieWeather: contact support, manage your account and find answers.",
    body: `${pageHeader("Support", "How can we help?", "We're here to help with your account, imports and anything else about BillieWeather.")}
<section class="section section-tight">
  <div class="container narrow">
    <div class="download-web">
      <span class="feature-icon">${icon("mail", 28)}</span>
      <div>
        <h2>Email support</h2>
        <p>Write to <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>. Please never send passwords, verification codes or full account numbers by email.</p>
      </div>
    </div>
    <div class="prose">
      <h2>Common questions</h2>
      <h3>How do I create an account or sign in?</h3>
      <p>Use <a href="${SIGN_UP}">Create account</a> or <a href="${SIGN_IN}">Sign in</a>. You can register with email or with Google.</p>
      <h3>I forgot my password.</h3>
      <p>Choose "Forgot your password?" on the <a href="${SIGN_IN}">sign-in page</a> and follow the link we email you.</p>
      <h3>Which files can I import?</h3>
      <p>CSV and single-sheet Excel (XLSX) statements, and text-based PDF statements, which you review before anything is saved. Scanned image-only PDFs may not be readable.</p>
      <h3>Do I need to connect my bank?</h3>
      <p>No. BillieWeather works from statements you upload and entries you add yourself. It never asks for your bank login.</p>
      <h3>How do I delete my data or my account?</h3>
      <p>When signed in, you can delete your financial data and your account from the web app. If you need help, contact <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>
      <h3>Where are the desktop apps?</h3>
      <p>The macOS and Windows apps are coming soon. See <a href="/download">Download</a>.</p>
    </div>
  </div>
</section>`,
  });
}

function readLegalApproval() {
  const file = join(SITE, "legal-approved.json");
  if (!existsSync(file)) return false;
  try {
    return JSON.parse(readFileSync(file, "utf8")).approved === true;
  } catch {
    return false;
  }
}

// The policies are published in English (the accepted version is the exact English text, see
// app/services/web_policy.rb); localized pages link to them with hreflang="en".
function legalPage({path, file, title, description, publicOnly = false}) {
  const approved = readLegalApproval();
  const source = join(ROOT, "docs", "legal", file);
  let content;
  let heading = title;
  if (existsSync(source)) {
    let md = readFileSync(source, "utf8");
    const h1 = md.match(/^#\s+(.+?)\s*#*\s*$/m);
    if (h1) {
      heading = h1[1].replace(/[*_`]/g, "");
      md = md.replace(h1[0], "");
    }
    content = markdownToHtml(md);
  } else {
    content = `<p>Our ${escapeHtml(title)} is being prepared and will be published here soon. If you have a question in the meantime, contact <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>`;
  }
  const banner = approved ? "" : `
<div class="draft-banner" role="note">
  <strong>Draft — pending review.</strong> This document has not been finalized and may change before it takes effect.
</div>`;
  return layout({
    path,
    title: heading,
    description,
    publicOnly,
    body: `${pageHeader("Legal", escapeHtml(heading), "")}
<section class="section section-tight">
  <div class="container narrow">${banner}
    <article class="prose legal">
${content}
    </article>
  </div>
</section>`,
  });
}

function notFoundPage() {
  return layout({
    path: "/404",
    title: "Page not found",
    description: "The page you were looking for could not be found.",
    body: `${pageHeader("404", "Page not found", "The page you were looking for doesn't exist or has moved.")}
<section class="section section-tight">
  <div class="container narrow">
    <div class="hero-actions">
      <a class="button button-primary" href="/">Go to the homepage</a>
      <a class="button button-secondary" href="/support">Get support</a>
    </div>
  </div>
</section>`,
  });
}

// Security headers for Cloudflare Workers Static Assets (the _headers file is not served).
const HEADERS = `/*
  Cache-Control: public, no-transform
  Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=(), browsing-topics=()
  Cross-Origin-Opener-Policy: same-origin
  Strict-Transport-Security: max-age=31536000; includeSubDomains

/assets/*
  Cache-Control: public, max-age=3600
`;

const LEGAL_PAGES = {
  "privacy.html": {path: "/privacy", file: "PRIVACY_POLICY.md", title: "Privacy Policy", description: "How BillieWeather collects, uses and protects your information."},
  "terms.html": {path: "/terms", file: "TERMS_OF_SERVICE.md", title: "Terms of Service", description: "The terms that apply when you use BillieWeather."},
};

export const PAGES = {
  "index.html": homePage,
  "features.html": featuresPage,
  "about.html": aboutPage,
  "download.html": downloadPage,
  "support.html": supportPage,
  "privacy.html": () => legalPage(LEGAL_PAGES["privacy.html"]),
  "terms.html": () => legalPage(LEGAL_PAGES["terms.html"]),
  "404.html": notFoundPage,
};

for (const locale of locales.filter(lang => lang !== "en")) {
  PAGES[locale + "/index.html"] = () => homePage(locale);
  PAGES[locale + "/features.html"] = () => featuresPage(locale);
  PAGES[locale + "/about.html"] = () => aboutPage(locale);
}

// The informational edition shares the full marketing pages, without account collection or draft policies.
// Approved policies (site/legal-approved.json) are published in it too; draft policies never are.
function publicInfoPage(path, locale) {
  const labels = publicLabels[locale];
  const download = path === "/download";
  const title = download ? labels.download : labels.help;
  const description = download ? labels.downloads_pending : labels.access_closed;
  const home = sitePath("/", locale);
  return layout({path, current: path, locale, publicOnly: true, title, description, body: `
    <section class="page-hero" id="account-access"><div class="container narrow">
      <h1>${title}</h1><p class="page-intro">${description}</p>
      <p>${labels.sample_description}</p>
      <a class="button button-primary" href="${home}#workspace-preview-title">${labels.demo} ${icon("arrow", 16)}</a>
    </div></section>`});
}

function publicMarketingPages() {
  const pages = {"404.html": () => layout({path: "/404", publicOnly: true, title: "Page unavailable",
    description: "This page is unavailable.", body: `<section class="container narrow"><h1>Page unavailable</h1><p><a href="/">Return to BillieWeather</a></p></section>`})};
  for (const locale of locales) {
    const prefix = locale === "en" ? "" : locale + "/";
    pages[prefix + "index.html"] = () => homePage(locale, true);
    pages[prefix + "features.html"] = () => featuresPage(locale, true);
    pages[prefix + "about.html"] = () => aboutPage(locale, true);
    for (const path of ["/download", "/support"]) pages[prefix + path.slice(1) + ".html"] = () => publicInfoPage(path, locale);
  }
  if (readLegalApproval()) for (const [name, page] of Object.entries(LEGAL_PAGES)) pages[name] = () => legalPage({...page, publicOnly: true});
  return pages;
}

function build(publicOnly = false) {
  rmSync(DIST, {recursive: true, force: true});
  mkdirSync(join(DIST, "assets"), {recursive: true});
  const copy = (from, to) => {
    const src = join(ROOT, from);
    if (!existsSync(src)) throw new Error(`missing build input: ${from}`);
    copyFileSync(src, join(DIST, to));
  };
  copy("public/billie-business.css", "assets/billie-business.css");
  copy("public/billie-business-home.css", "assets/billie-business-home.css");
  copy("public/billie-tokens.css", "assets/billie-tokens.css");
  copy("clients/universal/public/icon.svg", "assets/icon.svg");
  copy("clients/universal/src-tauri/icons/128x128@2x.png", "assets/apple-touch-icon.png");
  copyFileSync(join(SITE, "src", "site.css"), join(DIST, "assets", "site.css"));
  copy("clients/universal/public/icon.svg", "favicon.svg");
  copy("clients/universal/src-tauri/icons/icon.ico", "favicon.ico");

  const pages = publicOnly ? publicMarketingPages() : PAGES;
  for (const [name, render] of Object.entries(pages)) {
    mkdirSync(dirname(join(DIST, name)), {recursive: true});
    writeFileSync(join(DIST, name), render());
  }
  writeFileSync(join(DIST, "_headers"), HEADERS);
  writeFileSync(join(DIST, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
  const urls = publicOnly ? [...locales.flatMap(lang => [...marketingPaths, "/download", "/support"].map(path => sitePath(path, lang))), ...(readLegalApproval() ? ["/privacy", "/terms"] : [])] : [...locales.flatMap(lang => marketingPaths.map(path => sitePath(path, lang))), "/download", "/support", "/privacy", "/terms"];
  writeFileSync(join(DIST, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${ORIGIN}${u}</loc></url>`).join("\n")}\n</urlset>\n`);
  console.log(`built ${Object.keys(pages).length} pages into ${DIST} (legal approved: ${readLegalApproval()})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build(process.argv.includes("--public-only"));
