// Rails serves /app/reports with the Reports Studio host (app/views/finance/ledger_reports/show.html.erb)
// while Finance::Reports::Studio.enabled?: a data-page JSON payload, an empty [data-reports-root] and the
// existing server-rendered report as the no-JS fallback. This mounts the shared Reports Studio over the
// Rails JSON backend and hides the fallback once React has rendered; any failure restores the fallback
// with a reload link. The server-rendered business-accounting panel (#business-accounting) is adopted
// into the Studio so its forms keep posting to the existing Rails actions.
import { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider, isLocale, type Locale } from "../src/i18n";
import { CJK_FONT_FILE, CJK_FONT_LICENSE_FILE, type LoadFont } from "../src/reports/deps";
import { reportsCopy } from "../src/reports/i18n";
import { ReportsStudio } from "../src/reports/ReportsStudio";
import { createWebReportsBackend, type ReportsEndpoints } from "./reportsBackend";

/**
 * Same-origin, on demand: the CJK subset is fetched only when a PDF needs non-Latin text, and its OFL
 * licence only when such a PDF goes into a ZIP package (public/reports-studio/fonts/, see build-reports.mjs).
 */
export function webFontLoader(base: string, doFetch: typeof fetch = (...args) => fetch(...args)): LoadFont {
  let pending: Promise<Uint8Array> | null = null;
  let license: Promise<string> | null = null;
  const loader: LoadFont = () => {
    pending ??= doFetch(`${base}${CJK_FONT_FILE}`, { credentials: "same-origin" }).then(async (response) => {
      if (!response.ok) { pending = null; throw new Error("font_unavailable"); }
      return new Uint8Array(await response.arrayBuffer());
    });
    return pending;
  };
  loader.license = () => {
    license ??= doFetch(`${base}${CJK_FONT_LICENSE_FILE}`, { credentials: "same-origin" }).then(async (response) => {
      if (!response.ok) { license = null; throw new Error("license_unavailable"); }
      return response.text();
    });
    return license;
  };
  return loader;
}

function AdoptedPanel({ node }: { node: HTMLElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (slot.current && node.parentElement !== slot.current) slot.current.appendChild(node);
  });
  return <div ref={slot} className="rs-business-panel" />;
}

export function mountReports(host: HTMLElement) {
  const fallback = host.querySelector<HTMLElement>("[data-reports-fallback]");
  const container = host.querySelector<HTMLElement>("[data-reports-root]");
  if (!fallback || !container) return;
  const lang = (document.documentElement.lang || "en") as Locale;
  const business = fallback.querySelector<HTMLElement>("#business-accounting");
  const businessHome = business?.parentElement ?? null;
  const recover = () => {
    if (business && businessHome && !businessHome.contains(business)) businessHome.append(business);
    fallback.hidden = false;
    const copy = reportsCopy(isLocale(lang) ? lang : "en");
    const notice = document.createElement("p");
    notice.setAttribute("role", "alert");
    const retry = document.createElement("a");
    retry.href = location.href;
    retry.textContent = copy.states.retry;
    notice.append(copy.states.error + " ", retry);
    container.replaceChildren(notice);
  };
  try {
    const data = JSON.parse(host.dataset.page ?? "");
    const endpoints = data?.endpoints as ReportsEndpoints | undefined;
    if (!endpoints?.facts || !endpoints.preferences || !endpoints.saved || !endpoints.savedItem || !endpoints.snapshots || !endpoints.snapshot || !endpoints.exports) throw new Error("Invalid reports endpoints");
    if (typeof data.today !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.today)) throw new Error("Invalid today");
    const locale: Locale = isLocale(data.locale) ? data.locale : isLocale(lang) ? lang : "en";
    const backend = createWebReportsBackend({
      endpoints, today: data.today, locale, ai: data.ai === true,
      features: Array.isArray(data.features) ? data.features.filter((item: unknown): item is string => typeof item === "string") : [],
    });
    const loadFont = webFontLoader(typeof endpoints.fontBase === "string" ? endpoints.fontBase : "/reports-studio/fonts/");
    const hasBusiness = Boolean(business && business.childElementCount > 0);
    function MountedStudio() {
      useLayoutEffect(() => { fallback!.hidden = true; }, []);
      return <ReportsStudio backend={backend} loadFont={loadFont} business={hasBusiness && business ? <AdoptedPanel node={business} /> : undefined} />;
    }
    const root = createRoot(container, { onUncaughtError: recover });
    root.render(<I18nProvider initial={locale}><MountedStudio /></I18nProvider>);
    return root;
  } catch {
    recover();
  }
}

const host = typeof document === "undefined" ? null : document.getElementById("reports-studio");
if (host) mountReports(host);
