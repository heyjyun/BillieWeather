// Account tags (accounts-redesign spec §10): reusable across accounts, the same Finance::Tag list a
// transaction can carry. Mirrors the website's `_form.html.erb` (`tag_ids` multi-select + `new_tag_name`).
import type { ClassificationTag } from "./backend";

export function AccountTagsInput({ id, describedBy, tags, value, onChange, newName, onNewName, newPlaceholder }: {
  id: string; describedBy?: string; tags: readonly ClassificationTag[]; value: readonly number[]; onChange(ids: number[]): void;
  newName: string; onNewName(value: string): void; newPlaceholder: string;
}) {
  return (
    <>
      <select id={id} className="qa-input" aria-describedby={describedBy} multiple size={Math.min(Math.max(tags.length, 1), 4)}
        value={value.map(String)} onChange={(event) => onChange([...event.target.selectedOptions].map((option) => Number(option.value)))}>
        {tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
      </select>
      <input className="qa-input" value={newName} maxLength={60} placeholder={newPlaceholder} autoComplete="off" onChange={(event) => onNewName(event.target.value)} />
    </>
  );
}
