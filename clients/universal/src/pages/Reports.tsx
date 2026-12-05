// Desktop Reports page: the shared Reports Studio (src/reports/ReportsStudio.tsx) over the local backend
// (local SQLite facts and persistence). The business-accounting entry points stay reachable: the local
// business journal and the link to the website's business accounting appear below the General Report
// and in the Report Library's Business group.
import { localToday } from "@billie/finance-core";
import { studio } from "@billie/reporting";
import { useEffect, useMemo, useState } from "react";
import { LocalBusinessAccounting } from "../components/LocalBusinessAccounting";
import { useAccount } from "../hooks/useAccount";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { websiteUrl } from "../services/account";
import { openExternal } from "../services/session";
import { createLocalBackend } from "../reports/localBackend";
import { reportsCopy } from "../reports/i18n";
import { CJK_FONT_FILE, CJK_FONT_LICENSE_FILE, type LoadFont } from "../reports/deps";
import { ReportsStudio, TABS, type StudioTab } from "../reports/ReportsStudio";

const isStudioTab = (value: string | null | undefined): value is StudioTab => !!value && (TABS as readonly string[]).includes(value);

export function BusinessAccountingLink({ locale, label }: { locale: string; label: string }) {
  const url = websiteUrl("/app/reports", locale) + "#business-accounting";
  return <button type="button" className="bw-link-button" onClick={() => openExternal(url)}>{label} ↗</button>;
}

// The bundled CJK font subset (workstream E) ships inside the app: Vite inlines it into its own lazily
// loaded chunk (no network request, works offline), imported only when a PDF needs non-Latin text. Its OFL
// licence goes into ZIP packages whose PDF embeds the font.
const fontData = import.meta.glob<string>("../../../../packages/reporting/assets/fonts/*.{otf,ttf}", { query: "?inline", import: "default" });
const fontLicenses = import.meta.glob<string>("../../../../packages/reporting/assets/fonts/OFL.txt", { query: "?raw", import: "default" });
const bundled = <T,>(entries: Record<string, () => Promise<T>>, file: string) => Object.entries(entries).find(([path]) => path.endsWith(`/${file}`))?.[1];
export const loadDesktopFont: LoadFont = async () => {
  const load = bundled(fontData, CJK_FONT_FILE);
  if (!load) throw new Error("font_unavailable");
  const dataUrl = await load();
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};
loadDesktopFont.license = async () => {
  const load = bundled(fontLicenses, CJK_FONT_LICENSE_FILE);
  if (!load) throw new Error("license_unavailable");
  return load();
};

export function Reports({ initialTab, initialRequest }: { initialTab?: string | null; initialRequest?: string } = {}) {
  const { m, locale } = useI18n();
  const { store } = useFinance();
  const { getToken, offline } = useAccount();
  const [bookId, setBookId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    store.bookUuid().then((id) => { if (live) setBookId(id); }, () => { if (live) setBookId("default"); });
    return () => { live = false; };
  }, [store]);
  const localeRef = useMemo(() => ({ current: locale }), []); // eslint-disable-line react-hooks/exhaustive-deps
  localeRef.current = locale;
  const backend = useMemo(() => (bookId ? createLocalBackend({ store, bookId, locale: () => localeRef.current, getToken }) : null), [store, bookId, localeRef, getToken]);
  // Sync already retries on backend creation (an auth change recreates it) and after every local save/delete;
  // this is the one case neither covers: sitting on the page, signed in, while the connection itself recovers.
  useEffect(() => { if (!offline) backend?.resync?.(); }, [offline, backend]);
  // An auth change replaces `backend` with a fresh instance (its own resync already ran above); this
  // instance's own background retry loop, if any was still waiting, must stop so it never keeps running,
  // or races the new instance, against the same local database.
  useEffect(() => () => backend?.dispose?.(), [backend]);
  const today = localToday();
  const business = (
    <section className="rs-business" aria-label={reportsCopy(locale).business.title}>
      <LocalBusinessAccounting from={studio.monthStart(today, -11)} to={today} />
      <BusinessAccountingLink locale={locale} label={m.reports.cloudBusinessAccounting} />
    </section>
  );
  if (!backend) return null;
  return <ReportsStudio backend={backend} loadFont={loadDesktopFont} business={business} initialTab={isStudioTab(initialTab) ? initialTab : undefined} initialRequest={initialRequest} />;
}
