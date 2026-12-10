// Shared pieces of the native Tax pages: translations (src/i18n/tax.json), money/date formatting (unknown is
// never shown as 0), status badges, the assessment status line and the tab bar.
import type { ReactNode } from "react";
import { interpolate, useI18n } from "../../i18n";
import messages from "../../i18n/tax.json";
import type { TaxSnapshot } from "../../services/tax/snapshot";

export type TaxMessages = (typeof messages)["en"];

export function useTaxMessages(): { t: TaxMessages; locale: string } {
  const { locale } = useI18n();
  return { t: messages[locale] as TaxMessages, locale };
}

/** A link target from server or document text: http(s) only, else null so the caller renders plain text. */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const text = value.trim();
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? text : null;
  } catch {
    return null;
  }
}

/** An external link when the URL is safe, otherwise the label as plain text. */
export function SafeLink({ href, children }: { href: string | null | undefined; children: ReactNode }) {
  const safe = safeHttpUrl(href);
  return safe ? <a className="bw-tax-link" href={safe} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>;
}

export function formatMoney(locale: string, value: string | number | null | undefined, currency: string | null | undefined, unknown: string): string {
  if (value === null || value === undefined || value === "" || !currency) return unknown;
  const number = Number(value);
  if (!Number.isFinite(number)) return unknown;
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "code" }).format(number);
  } catch {
    return `${number.toFixed(2)} ${currency}`;
  }
}

export function formatDate(locale: string, iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(date.getTime())) return iso;
  return iso.length === 10 ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date) : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

const GOOD = new Set(["estimate", "confirmed", "ok", "completed", "verified", "document_verified", "professionally_reviewed", "received"]);
const REVIEW = new Set(["conditional", "attention", "inferred", "suggested", "needs_review", "projected", "expected"]);
const BAD = new Set(["contradicted", "missing"]);

export function StatusBadge({ status, label }: { status: string; label: string }) {
  const tone = GOOD.has(status) ? "good" : REVIEW.has(status) ? "review" : BAD.has(status) ? "bad" : "neutral";
  return <span className={`bw-badge bw-tax-badge is-${tone}`} data-status={status}>{label}</span>;
}

/** What kind of number this is, never more certain than it is. */
export function AssessmentStatus({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t } = useTaxMessages();
  const a = snapshot.assessment;
  return (
    <div className={`bw-tax-status is-${a.status}`} role="status" id="tax-assessment-status">
      <StatusBadge status={a.status} label={a.status_label} />
      <p>{a.status_help}
        {a.status === "unsupported" && a.authority?.authority_url && <> <SafeLink href={a.authority.authority_url}>{a.authority.authority}</SafeLink></>}
        {a.rule_pack && <span className="bw-caption"> {interpolate(t.assessment.rules_used, { id: a.rule_pack.id, version: a.rule_pack.version })}</span>}
      </p>
      {a.missing.length > 0 && <p className="bw-caption">{t.assessment.missing} {a.missing.map((item) => item.label).join(", ")}</p>}
      {a.review_reasons.length > 0 && <p className="bw-caption bw-tax-review">{t.assessment.review_recommended} {a.review_reasons.map((item) => item.label).join(" · ")}</p>}
    </div>
  );
}

export function TaxTabs<T extends string>({ label, tabs, names, active, onChange }: { label: string; tabs: readonly T[]; names: Record<T, string>; active: T; onChange: (tab: T) => void }) {
  return (
    <div className="bw-tabs" role="tablist" aria-label={label} id="tax-tabs">
      {tabs.map((tab) => (
        <button key={tab} type="button" role="tab" id={`tax-tab-${tab}`} aria-selected={active === tab} className={active === tab ? "bw-tab is-active" : "bw-tab"} onClick={() => onChange(tab)}>{names[tab]}</button>
      ))}
    </div>
  );
}

