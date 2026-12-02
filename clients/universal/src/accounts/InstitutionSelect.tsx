// Financial Institution (accounts-redesign spec §4): one free-text field with native autocomplete over
// the global registry and this device's own personal institutions — no separate creation dialog,
// mirroring the website's `_form.html.erb` (`institution_name` + `<datalist>`) exactly.
import { useId } from "react";

export function InstitutionSelect({ id, describedBy, value, onChange, names, placeholder }: {
  id: string; describedBy?: string; value: string; onChange(value: string): void; names: readonly string[]; placeholder?: string;
}) {
  const listId = useId();
  return (
    <>
      <input id={id} aria-describedby={describedBy} className="qa-input" list={listId} value={value} maxLength={100} autoComplete="off" placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)} />
      <datalist id={listId}>{names.map((name) => <option key={name} value={name} />)}</datalist>
    </>
  );
}
