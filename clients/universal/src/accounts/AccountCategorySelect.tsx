// Account organizational category (accounts-redesign spec §8/§9): a two-level tree, picked from a
// select or typed inline. Picking either always stops auto-assignment — mirrors the website's
// `_form.html.erb` (`account_category_id` select + `new_category_name` text field).
import type { ClassificationCategory } from "./backend";

export function AccountCategorySelect({ id, describedBy, categories, categoryNames, value, onChange, newName, onNewName, keepAutoLabel, newPlaceholder }: {
  id: string; describedBy?: string; categories: readonly ClassificationCategory[]; categoryNames: Record<string, string>;
  value: number | null; onChange(value: number | null): void; newName: string; onNewName(value: string): void; keepAutoLabel: string; newPlaceholder: string;
}) {
  const label = (category: ClassificationCategory) => (category.builtInKey ? categoryNames[category.builtInKey] ?? category.builtInKey : category.name ?? "");
  return (
    <>
      <select id={id} className="qa-input qa-select" aria-describedby={describedBy} value={value ?? ""} onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}>
        <option value="">{keepAutoLabel}</option>
        {categories.map((category) => <option key={category.id} value={category.id}>{category.parentId ? `— ${label(category)}` : label(category)}</option>)}
      </select>
      <input className="qa-input" value={newName} maxLength={60} placeholder={newPlaceholder} autoComplete="off" onChange={(event) => onNewName(event.target.value)} />
    </>
  );
}
