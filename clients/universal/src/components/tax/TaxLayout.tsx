// The frame of every native Tax page (docs/architecture/tax-department.md): title and intro, tax year and
// taxpayer, horizontal tabs, the online/offline state with "last updated", page notices, Billie, and the
// "estimate, not tax advice" disclaimer. The same tabs as the website pages.
import type { ReactNode } from "react";
import type { ModuleId } from "@billie/shared-types";
import { interpolate, useI18n } from "../../i18n";
import type { TaxSnapshot } from "../../services/tax/snapshot";
import { BilliePanel } from "./BilliePanel";
import { formatDate, useTaxMessages, type TaxMessages } from "./common";
import type { TaxState } from "./useTax";
import "./tax.css";

function NoticeLine({ tax }: { tax: TaxState }) {
  const { t } = useTaxMessages();
  if (!tax.notice) return null;
  const text: Record<string, string> = {
    saved: t.app.saved, conflict: t.app.conflictReloaded, writes_offline: t.app.writesOffline, offline: t.app.writesOffline,
    invalid: t.errors.invalid, confirmation_required: t.errors.confirmation_required,
  };
  const tone = tax.notice === "saved" ? "is-success" : "is-error";
  return <p className={`bw-tax-notice ${tone}`} role={tax.notice === "saved" ? "status" : "alert"}>{text[tax.notice] ?? t.app.loadFailed} <button type="button" className="bw-link-button" onClick={() => tax.setNotice(null)} aria-label={t.app.cancel}>×</button></p>;
}

export function TaxLayout({ module, tax, children, tabs }: { module: ModuleId; tax: TaxState; children: (snapshot: TaxSnapshot) => ReactNode; tabs?: ReactNode }) {
  const { m } = useI18n();
  const { t, locale } = useTaxMessages();
  const { snapshot } = tax;
  const intro = t.intro[module as keyof TaxMessages["intro"]];
  return (
    <div className="bw-tax" data-tax-page={module}>
      <header className="bw-tax-header">
        <div>
          <h1 id="tax-title">{m.modules.names[module]}</h1>
          {intro && <p className="bw-caption">{intro}</p>}
        </div>
        {snapshot && (
          <div className="bw-tax-context">
            <label className="bw-field"><span>{t.context.year}</span>
              <select id="tax-year" value={snapshot.year} onChange={(event) => tax.selectYear(Number(event.target.value))} disabled={!tax.online}>
                {(snapshot.years.includes(snapshot.year) ? snapshot.years : [snapshot.year, ...snapshot.years]).map((year) => <option key={year} value={year}>{year}</option>)}
              </select>
            </label>
            {snapshot.subjects.length > 1 && (
              <label className="bw-field"><span>{t.context.subject}</span>
                <select id="tax-subject" value={snapshot.subject.id} onChange={(event) => tax.selectSubject(event.target.value)} disabled={!tax.online}>
                  {snapshot.subjects.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
                </select>
              </label>
            )}
          </div>
        )}
      </header>
      {snapshot && !tax.online && <p className="bw-tax-offline" role="status" id="tax-offline">{interpolate(t.app.offline, { time: formatDate(locale, tax.savedAt) })}</p>}
      {snapshot && tax.online && (
        <p className="bw-caption bw-tax-updated" id="tax-updated">{interpolate(t.app.lastUpdated, { time: formatDate(locale, tax.savedAt ?? snapshot.generated_at) })}
          {" "}<button type="button" className="bw-link-button" onClick={tax.refresh}>{t.app.refresh}</button></p>
      )}
      <NoticeLine tax={tax} />
      {tabs}
      {!snapshot && tax.loading && <p role="status" className="bw-caption">{t.app.loading}</p>}
      {!snapshot && !tax.loading && (
        <div className="bw-empty" role="alert" id="tax-unavailable">
          <p>{tax.error === "offline" ? t.app.offlineNoCache : t.app.loadFailed}</p>
          {tax.error !== "offline" && <button type="button" className="bw-button" onClick={tax.refresh}>{t.app.retry}</button>}
        </div>
      )}
      {snapshot && children(snapshot)}
      {snapshot && <BilliePanel tax={tax} />}
      <p className="bw-tax-disclaimer" id="tax-disclaimer">{snapshot?.labels.disclaimer || t.common.disclaimer}</p>
    </div>
  );
}
