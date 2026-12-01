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
// (one nesting level by indentation), blockquotes, horizontal rules, bold, italic, links and
// inline code. Every piece of input text is HTML-escaped; raw HTML in Markdown is shown as text.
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
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const raw of lines) {
    const line = raw.replace(/\t/g, "    ");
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

const NAV = [
  ["/#features", "Features"],
  ["/download", "Download"],
  ["/support", "Support"],
];

const ICONS = {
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

function layout({path, title, description, body, current}) {
  const fullTitle = title ? `${title} · BillieWeather` : "BillieWeather · Your finances, in focus";
  const canonical = `${ORIGIN}${path === "/" ? "/" : path}`;
  const nav = NAV.map(([href, label]) => `<li><a href="${href}"${current === href ? ' aria-current="page"' : ""}>${label}</a></li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(fullTitle)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#F8F7FA" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#17131C" media="(prefers-color-scheme: dark)">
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
</head>
<body>
<a class="skip-link" href="#main">Skip to main content</a>
<header class="site-header">
  <div class="container header-inner">
    <a class="brand" href="/" aria-label="BillieWeather home">
      <img src="/assets/icon.svg" width="32" height="32" alt="">
      <span class="brand-name">BillieWeather</span>
    </a>
    <nav class="site-nav" aria-label="Main">
      <ul>${nav}</ul>
    </nav>
    <div class="header-actions">
      <a class="button button-ghost" href="${SIGN_IN}">Sign in</a>
      <a class="button button-primary" href="${SIGN_UP}">Create account</a>
    </div>
  </div>
</header>
<main id="main" tabindex="-1">
${body}
</main>
<footer class="site-footer">
  <div class="container footer-inner">
    <div class="footer-brand">
      <a class="brand" href="/"><img src="/assets/icon.svg" width="28" height="28" alt=""><span class="brand-name">BillieWeather</span></a>
      <p>Personal finance clarity, from your own statements.</p>
    </div>
    <nav aria-label="Footer">
      <ul class="footer-links">
        <li><a href="/privacy">Privacy Policy</a></li>
        <li><a href="/terms">Terms of Service</a></li>
        <li><a href="/support">Support</a></li>
        <li><a href="/download">Download</a></li>
      </ul>
    </nav>
    <p class="footer-meta">Questions? <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a><br>© ${new Date().getUTCFullYear()} BillieWeather. All rights reserved.</p>
  </div>
</footer>
</body>
</html>
`;
}

const FEATURES = [
  {
    id: "financial-overview",
    icon: "overview",
    title: "Financial Overview",
    lead: "See your money at a glance.",
    text: "One dashboard brings together income and spending, spending by category, monthly totals, account balances, recent transactions and upcoming bills. Pick a date preset or a custom period, and transfers between your own accounts stay out of the totals.",
  },
  {
    id: "ai-insights",
    icon: "insights",
    title: "AI Insights",
    lead: "Understand the patterns behind the numbers.",
    text: "Billie Insights gives every account a free basic analysis. You can also choose an optional AI analysis, or ask Billie questions about your spending, budgeting and saving. AI features run only after you choose them, and they work from aggregate totals by category and month, not merchant names, transaction descriptions or account details.",
  },
  {
    id: "transaction-management",
    icon: "transactions",
    title: "Transaction Management",
    lead: "Bring in statements, keep them tidy.",
    text: "Import CSV and Excel statements, review text-based PDF statements before they are saved, and let duplicate checks catch repeated rows. Search, filter, correct categories, add entries by hand and export to CSV. No bank login is required.",
  },
  {
    id: "cash-flow-forecasting",
    icon: "forecast",
    title: "Cash Flow Forecasting",
    lead: "Look ahead before you spend.",
    text: "Project your balance up to 90 days ahead from your own history. Choose a forecasting model, including a simple historical average, and try what-if scenarios by adjusting income or spending by a percentage.",
  },
  {
    id: "continuous-learning",
    icon: "learning",
    title: "Continuous Learning Engine",
    lead: "Gets better as you use it.",
    text: "When you correct a transaction's category, BillieWeather remembers the rule for that merchant and applies it to future imports. Automatic categorization runs inside BillieWeather using your rules plus built-in merchant and keyword lists, so the more you review, the less you have to fix.",
  },
];

function homePage() {
  const cards = FEATURES.map((f) => `
      <li class="feature-card" id="${f.id}">
        <span class="feature-icon">${icon(f.icon, 26)}</span>
        <h3>${f.title}</h3>
        <p class="feature-lead">${f.lead}</p>
        <p>${f.text}</p>
      </li>`).join("");
  return layout({
    path: "/",
    title: "",
    description: "BillieWeather turns your bank statements into a clear view of your spending, AI-assisted insights and a cash flow forecast. No bank login required.",
    body: `
<section class="hero">
  <div class="container hero-inner">
    <div class="hero-copy">
      <p class="eyebrow"><span class="dot" aria-hidden="true"></span> Your finances, in focus</p>
      <h1>A clear forecast for your money.</h1>
      <p class="hero-intro">BillieWeather turns your bank statements into a clear view of your spending, practical insights and a simple cash flow forecast, all in one personal finance workspace.</p>
      <div class="hero-actions">
        <a class="button button-primary button-large" href="${SIGN_UP}">Create a free account</a>
        <a class="button button-secondary button-large" href="${SIGN_IN}">Sign in</a>
      </div>
      <ul class="hero-points">
        <li>No bank login required</li>
        <li>Free basic analysis</li>
        <li>Just a nickname, no legal name</li>
      </ul>
    </div>
    <div class="hero-art" aria-hidden="true">
      <div class="outlook-card">
        <div class="outlook-top"><img src="/assets/icon.svg" width="36" height="36" alt=""><span>Your financial outlook</span></div>
        <p class="outlook-title">A clear view of your money.</p>
        <ol class="outlook-steps">
          <li><span>01</span> Import your statements</li>
          <li><span>02</span> Review your transactions</li>
          <li><span>03</span> See your cash flow forecast</li>
        </ol>
        <svg class="outlook-chart" viewBox="0 0 300 90" preserveAspectRatio="none" focusable="false"><path class="area" d="M0 70 C40 60 60 64 90 52 S150 30 180 38 S240 20 300 14 V90 H0 Z"/><path class="line" d="M0 70 C40 60 60 64 90 52 S150 30 180 38 S240 20 300 14"/></svg>
      </div>
    </div>
  </div>
</section>

<section class="section" id="features" aria-labelledby="features-heading">
  <div class="container">
    <div class="section-heading">
      <p class="eyebrow">From statements to clarity</p>
      <h2 id="features-heading">Everything you need to understand your finances</h2>
      <p>BillieWeather works from the statements you already have. Upload them, review what was found, and get a dashboard, insights and a forecast built around your real numbers.</p>
    </div>
    <ul class="feature-grid">${cards}
    </ul>
  </div>
</section>

<section class="section section-muted" aria-labelledby="how-heading">
  <div class="container">
    <div class="section-heading">
      <p class="eyebrow">One step at a time</p>
      <h2 id="how-heading">How it works</h2>
    </div>
    <ol class="steps">
      <li><span class="step-number">1</span><h3>Create an account</h3><p>Sign up with email or Google. A nickname is all we need to greet you.</p></li>
      <li><span class="step-number">2</span><h3>Upload a statement</h3><p>Import a CSV, Excel or text-based PDF statement from your bank and review each transaction.</p></li>
      <li><span class="step-number">3</span><h3>See the full picture</h3><p>Explore your overview, ask for insights and look ahead with a cash flow forecast.</p></li>
    </ol>
  </div>
</section>

<section class="section" aria-labelledby="privacy-heading">
  <div class="container"><div class="privacy-band">
    <span class="feature-icon">${icon("privacy", 28)}</span>
    <div>
      <h2 id="privacy-heading">Private by design</h2>
      <p>You can only see your own records. AI features are optional and use aggregate totals. This website sets no cookies and loads no analytics or third-party trackers. Read the <a href="/privacy">Privacy Policy</a> for details.</p>
    </div>
  </div></div>
</section>

<section class="section cta" aria-labelledby="cta-heading">
  <div class="container"><div class="cta-inner">
    <h2 id="cta-heading">Ready for a clearer view?</h2>
    <p>Create your account in the web app. Desktop apps are on the way.</p>
    <div class="hero-actions">
      <a class="button button-primary button-large" href="${SIGN_UP}">Create a free account</a>
      <a class="button button-secondary button-large" href="/download">Get the apps</a>
    </div>
  </div></div>
</section>`,
  });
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

function legalPage({path, file, title, description}) {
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

export const PAGES = {
  "index.html": homePage,
  "download.html": downloadPage,
  "support.html": supportPage,
  "privacy.html": () => legalPage({path: "/privacy", file: "PRIVACY_POLICY.md", title: "Privacy Policy", description: "How BillieWeather collects, uses and protects your information."}),
  "terms.html": () => legalPage({path: "/terms", file: "TERMS_OF_SERVICE.md", title: "Terms of Service", description: "The terms that apply when you use BillieWeather."}),
  "404.html": notFoundPage,
};

function build() {
  rmSync(DIST, {recursive: true, force: true});
  mkdirSync(join(DIST, "assets"), {recursive: true});
  const copy = (from, to) => {
    const src = join(ROOT, from);
    if (!existsSync(src)) throw new Error(`missing build input: ${from}`);
    copyFileSync(src, join(DIST, to));
  };
  copy("public/billie-tokens.css", "assets/billie-tokens.css");
  copy("clients/universal/public/icon.svg", "assets/icon.svg");
  copy("clients/universal/src-tauri/icons/128x128@2x.png", "assets/apple-touch-icon.png");
  copyFileSync(join(SITE, "src", "site.css"), join(DIST, "assets", "site.css"));
  copy("clients/universal/public/icon.svg", "favicon.svg");
  copy("clients/universal/src-tauri/icons/icon.ico", "favicon.ico");

  for (const [name, render] of Object.entries(PAGES)) writeFileSync(join(DIST, name), render());
  writeFileSync(join(DIST, "_headers"), HEADERS);
  writeFileSync(join(DIST, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
  const urls = ["/", "/download", "/support", "/privacy", "/terms"];
  writeFileSync(join(DIST, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${ORIGIN}${u}</loc></url>`).join("\n")}\n</urlset>\n`);
  console.log(`built ${Object.keys(PAGES).length} pages into ${DIST} (legal approved: ${readLegalApproval()})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build();
