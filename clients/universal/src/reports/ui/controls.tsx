// Toolbar controls for the Reports Studio: period (presets + custom range), comparison, currency, section
// selection and the download format menu. Every control shares one height (--rs-control-height) so date
// fields, selects and buttons line up; labels sit above the controls and wrap instead of truncating.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { studio } from "@billie/reporting";
import type { ReportsText } from "../i18n";

type ReportPeriod = studio.ReportPeriod;
type ComparisonKind = studio.ComparisonKind;
type ExportFormatId = studio.ExportFormatId;
type SectionId = studio.SectionId;

export const PERIOD_PRESETS = ["this_month", "last_month", "last_3_months", "last_6_months", "last_12_months", "year_to_date", "last_year", "custom"] as const;
export const COMPARISONS: ComparisonKind[] = ["none", "previous_period", "previous_year"];
const MAX_RANGE_DAYS = 366 * 20;

export function Field({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="rs-field">
      <label className="rs-field-label" htmlFor={htmlFor}>{label}</label>
      {children}
    </div>
  );
}

export function PeriodControl({ value, onChange, today, t }: { value: ReportPeriod; onChange: (period: ReportPeriod) => void; today: string; t: ReportsText }) {
  const id = useId();
  const resolved = studio.resolvePeriod(value, today);
  const [custom, setCustom] = useState(value.preset === "custom");
  const [start, setStart] = useState(value.preset === "custom" ? value.start : resolved.start ?? studio.monthStart(today, -11));
  const [end, setEnd] = useState(value.preset === "custom" ? value.end : resolved.end);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => { if (value.preset !== "custom") setCustom(false); }, [value.preset]);
  const presets = t.c.presets as Record<string, string>;
  const apply = () => {
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && start <= end && studio.daysBetween(start, end) <= MAX_RANGE_DAYS;
    setInvalid(!ok);
    if (ok) onChange({ preset: "custom", start, end });
  };
  return (
    // Layout wrapper only: the visible "Reporting period" label names the select; naming this wrapper too would
    // give two controls the same accessible name (the date fields carry their own From/To labels).
    <div className="rs-period">
      <Field label={t.c.toolbar.period} htmlFor={`${id}-preset`}>
        <select id={`${id}-preset`} className="rs-control rs-select" value={custom ? "custom" : value.preset}
          onChange={(event) => {
            const preset = event.target.value as (typeof PERIOD_PRESETS)[number];
            if (preset === "custom") { setCustom(true); return; }
            setCustom(false); setInvalid(false);
            onChange({ preset });
          }}>
          {PERIOD_PRESETS.map((preset) => <option key={preset} value={preset}>{presets[preset]}</option>)}
        </select>
      </Field>
      {custom ? (
        <>
          <Field label={t.c.toolbar.from} htmlFor={`${id}-start`}>
            <input id={`${id}-start`} type="date" className="rs-control rs-date" value={start} max={end} onChange={(event) => setStart(event.target.value)} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined} />
          </Field>
          <Field label={t.c.toolbar.to} htmlFor={`${id}-end`}>
            <input id={`${id}-end`} type="date" className="rs-control rs-date" value={end} min={start} onChange={(event) => setEnd(event.target.value)} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined} />
          </Field>
          <div className="rs-field rs-field--action">
            <button type="button" className="bw-button bw-button-outline rs-control" onClick={apply}>{t.c.toolbar.apply}</button>
          </div>
          {invalid ? <p id={`${id}-error`} className="rs-field-error" role="alert">{t.c.toolbar.invalidRange}</p> : null}
        </>
      ) : null}
    </div>
  );
}

export function ComparisonControl({ value, onChange, t, disabled }: { value: ComparisonKind; onChange: (value: ComparisonKind) => void; t: ReportsText; disabled?: boolean }) {
  const id = useId();
  const labels = t.c.comparisons as Record<string, string>;
  return (
    <Field label={t.c.toolbar.comparison} htmlFor={id}>
      <select id={id} className="rs-control rs-select" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as ComparisonKind)}>
        {COMPARISONS.map((kind) => <option key={kind} value={kind}>{labels[kind]}</option>)}
      </select>
    </Field>
  );
}

export function CurrencyControl({ value, base, options, onChange, t }: { value: string; base: string; options: string[]; onChange: (value: string) => void; t: ReportsText }) {
  const id = useId();
  const others = options.filter((code) => code !== base);
  return (
    <Field label={t.c.toolbar.currency} htmlFor={id}>
      <select id={id} className="rs-control rs-select" value={value === base ? "base" : value} onChange={(event) => onChange(event.target.value)}>
        <option value="base">{t.f(t.c.toolbar.baseCurrency, { code: base })}</option>
        {others.map((code) => <option key={code} value={code}>{code}</option>)}
      </select>
    </Field>
  );
}

/** Disclosure listing the template's sections as checkboxes (include/exclude before reading or downloading). */
export function SectionsControl({ sections, hidden, onChange, t }: { sections: SectionId[]; hidden: SectionId[]; onChange: (hidden: SectionId[]) => void; t: ReportsText }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  useOutside(root, open, () => setOpen(false));
  const shown = sections.filter((section) => !hidden.includes(section)).length;
  return (
    <div className="rs-field rs-popover-host" ref={root}>
      <span className="rs-field-label" aria-hidden="true">{t.c.toolbar.sections}</span>
      <button type="button" className="bw-button bw-button-outline rs-control rs-control--menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
        {t.c.toolbar.sections} · {t.f(t.c.toolbar.sectionsCount, { shown, total: sections.length })}
      </button>
      {open ? (
        <fieldset id={id} className="rs-popover rs-sections" onKeyDown={(event) => { if (event.key === "Escape") { setOpen(false); (root.current?.querySelector("button") as HTMLButtonElement | null)?.focus(); } }}>
          <legend className="rs-popover-title">{t.c.toolbar.sectionsTitle}</legend>
          {sections.map((section) => (
            <label key={section} className="rs-check">
              <input type="checkbox" checked={!hidden.includes(section)} disabled={section === "data_quality"}
                onChange={(event) => onChange(event.target.checked ? hidden.filter((item) => item !== section) : [...hidden, section])} />
              <span>{t.x.sections[section]}</span>
            </label>
          ))}
          <button type="button" className="bw-link-button" onClick={() => onChange([])} disabled={hidden.length === 0}>{t.c.toolbar.showAll}</button>
        </fieldset>
      ) : null}
    </div>
  );
}

/** Menu button with arrow-key navigation; each item is one export format. */
export function FormatMenu({ formats, onSelect, t, busy, label, ariaLabel, compact }: {
  formats: ExportFormatId[]; onSelect: (format: ExportFormatId) => void; t: ReportsText; busy?: boolean; label?: string;
  /** Accessible name when several menus share one visible label (per-block export). */
  ariaLabel?: string;
  /** Small outline button (per-block export) instead of the primary download button. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  useOutside(root, open, () => setOpen(false));
  useEffect(() => { if (open) items.current[0]?.focus(); }, [open]);
  const names = t.c.formats as Record<string, string>;
  const move = (event: KeyboardEvent, index: number) => {
    const count = formats.length;
    const focus = (next: number) => { event.preventDefault(); items.current[(next + count) % count]?.focus(); };
    if (event.key === "ArrowDown") focus(index + 1);
    else if (event.key === "ArrowUp") focus(index - 1);
    else if (event.key === "Home") focus(0);
    else if (event.key === "End") focus(count - 1);
    else if (event.key === "Escape" || event.key === "Tab") { setOpen(false); if (event.key === "Escape") root.current?.querySelector<HTMLButtonElement>("[aria-haspopup]")?.focus(); }
  };
  return (
    <div className="rs-popover-host" ref={root}>
      <button type="button" className={compact ? "bw-button bw-button-outline rs-control rs-control--menu rs-control--compact" : "bw-button bw-button-dark rs-control rs-control--menu"}
        aria-haspopup="menu" aria-expanded={open} aria-controls={id} aria-label={ariaLabel} disabled={busy || formats.length === 0}
        onClick={() => setOpen((value) => !value)} onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); } }}>
        {label ?? t.c.toolbar.download}
      </button>
      {open ? (
        <div id={id} role="menu" aria-label={ariaLabel ?? t.c.toolbar.downloadAs} className="rs-popover rs-menu">
          {formats.map((format, index) => (
            <button key={format} ref={(node) => { items.current[index] = node; }} type="button" role="menuitem" tabIndex={-1} className="rs-menu-item"
              onKeyDown={(event) => move(event, index)} onClick={() => { setOpen(false); onSelect(format); }}>
              <span>{names[format] ?? format}</span><span className="rs-menu-ext" aria-hidden="true">.{studio.exportFormat(format)?.extension ?? format}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function useOutside(ref: RefObject<HTMLElement | null>, active: boolean, close: () => void) {
  useEffect(() => {
    if (!active) return;
    const listener = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) close(); };
    document.addEventListener("mousedown", listener);
    return () => document.removeEventListener("mousedown", listener);
  }, [ref, active, close]);
}
