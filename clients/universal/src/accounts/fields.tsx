// Quick-entry form pieces shared by Quick Add and the assistant's proposal editor. Labels stay
// visible; examples live only in `placeholder` (never in the value), so they disappear while typing,
// come back when the field is cleared, and can never be submitted.
import { useId, useLayoutEffect, useRef, type InputHTMLAttributes, type ReactNode } from "react";
import { connectSearchableSelect } from "../../../../public/searchable-select.mjs";
import "../../../../public/searchable-select.css";

export function Field({ label, hint, error, children, className = "" }: { label: string; hint?: ReactNode; error?: string; children: (id: string, describedBy?: string) => ReactNode; className?: string }) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className={"qa-field " + className} data-invalid={error ? "true" : undefined}>
      <label htmlFor={id}>{label}</label>
      {children(id, describedBy)}
      {hint && <small id={`${id}-hint`} className="qa-hint">{hint}</small>}
      {error && <small id={`${id}-error`} className="qa-error" role="alert">{error}</small>}
    </div>
  );
}

export function TextInput({ id, describedBy, ...props }: InputHTMLAttributes<HTMLInputElement> & { id: string; describedBy?: string }) {
  return <input id={id} aria-describedby={describedBy} className="qa-input" {...props} />;
}

export function TypeSelect({ id, value, onChange, typeNames, groups, placeholder, groupNames, describedBy }: {
  id: string; value: string; onChange(value: string): void; typeNames: Record<string, string>; groups: Record<string, readonly string[]>; groupNames: Record<string, string>; placeholder: string; describedBy?: string;
}) {
  return (
    <select id={id} className="qa-input qa-select" value={value} data-empty={value ? undefined : "true"} aria-describedby={describedBy} onChange={(event) => onChange(event.target.value)}>
      <option value="" disabled>{placeholder}</option>
      {Object.entries(groups).map(([group, types]) => (
        <optgroup key={group} label={groupNames[group] ?? group}>{types.map((type) => <option key={type} value={type}>{typeNames[type] ?? type}</option>)}</optgroup>
      ))}
    </select>
  );
}

/**
 * The existing searchable currency selector (public/searchable-select.mjs) with the account's
 * currency as a real, preselected value. Changing it never changes the person's default currency.
 */
export function CurrencySelect({ id, value, onChange, currencies, label, search, noMatch, describedBy }: {
  id: string; value: string; onChange(value: string): void; currencies: readonly string[]; label: string; search: string; noMatch: string; describedBy?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const picker = useRef<ReturnType<typeof connectSearchableSelect> | null>(null);
  const options = currencies.includes(value) ? currencies : [value, ...currencies];
  useLayoutEffect(() => {
    picker.current = connectSearchableSelect(root.current!);
    return () => { picker.current?.disconnect(); picker.current = null; };
  }, []);
  useLayoutEffect(() => { picker.current?.update(options.map((code) => ({ value: code, label: code })), value); }, [options.join(","), value]);
  const listId = `${id}-matches`;
  return (
    <div ref={root} className="bw-searchable-select qa-currency" data-searchable-select="currency">
      <input type="search" role="combobox" aria-label={search} aria-controls={listId} aria-expanded="false" aria-autocomplete="list" placeholder={search} autoComplete="off" spellCheck={false} />
      <select id={id} aria-label={label} aria-describedby={describedBy} value={value} onChange={(event) => onChange(event.target.value)} />
      <ul id={listId} role="listbox" aria-label={search} hidden />
      <small role="status" hidden>{noMatch}</small>
    </div>
  );
}

/** Accepts "5,000.00", "5000", "5 000,5"-style typing; returns a plain decimal string or null when invalid. Empty → "". */
export function normalizeAmount(text: string): string | null {
  const trimmed = text.trim().replace(/[\s ]/g, "");
  if (!trimmed) return "";
  const plain = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(trimmed) ? trimmed.replace(/,/g, "") : trimmed.replace(/,(\d{1,2})$/, ".$1");
  return /^\d{1,12}(?:\.\d{1,2})?$/.test(plain) ? plain : null;
}
