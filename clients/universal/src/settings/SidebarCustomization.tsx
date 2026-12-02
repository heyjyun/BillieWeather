// Settings › Sidebar customization: categories and their features in the person's order. Drag a category or a
// feature, or use the arrow buttons (which also work from the keyboard); a feature moves only inside its
// category, and "Move to" puts a feature in another category. Categories can be added (custom), renamed (an
// empty name restores a catalog category's label) and, when custom, deleted: their features return to their
// catalog categories and nothing is deleted. Hidden features are listed (muted) so their place is kept for when they are shown again. Only
// navigation changes: a hidden module keeps working and stays reachable from Settings and the Feature Library;
// no financial record is touched. Settings is fixed at the bottom and cannot be moved or hidden. One saved
// order carries category and feature order (packages/shared-types/src/modules.ts, arrangeCategories); it is
// saved per account and synchronized (hooks/useModules.tsx, services/moduleSync.ts), and is the same in both
// sidebar layouts. The website has the same section (app/views/finance/feature_library/_sidebar_customization.html.erb).
import { arrangeCategories, MAX_CATEGORY_NAME_LENGTH, MAX_CUSTOM_CATEGORIES, type ModuleCategory } from "@billie/shared-types";
import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { ModuleIcon } from "../components/ModuleIcon";
import { useModules } from "../hooks/useModules";
import { useI18n } from "../i18n";
import type { SectionProps } from "./registry";

type Drag = { kind: "category" | "module"; id: string; group: string };
type Marker = { kind: Drag["kind"]; id: string; before: boolean };

/** The full order to save: every listed feature, category by category. */
const flatten = (groups: ModuleCategory[]) => groups.flatMap((group) => group.modules.map((module) => module.id as string));

function moved<T>(list: T[], from: number, to: number): T[] | null {
  if (from < 0 || to < 0 || to >= list.length || from === to) return null;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function SidebarCustomizationSection(_props: SectionProps) {
  const { m, t } = useI18n();
  const x = m.modules;
  const { preferences, layout, libraryGroups, inSidebar, setSidebarOrder, restoreDefaultOrder, restoreDefaultSelection, changeStructure, newCategoryId } = useModules();
  const [editing, setEditing] = useState<string | null>(null);
  // Deleting asks in the page first (the apps use no browser dialogs).
  const [confirming, setConfirming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [newName, setNewName] = useState("");
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const [dragging, setDragging] = useState<Drag | null>(null);
  // Where the dragged item would land, shown as a line. The list itself is not rearranged during the drag:
  // moving DOM nodes under the pointer makes browsers cancel the drop.
  const [marker, setMarker] = useState<Marker | null>(null);
  // Refs as well as state: a browser sends the first dragenter/dragover before React re-renders after
  // dragstart, and an event that is not prevented means the drop never comes.
  const dragRef = useRef<Drag | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const catalogName = (id: string) => x.groups[id as keyof typeof x.groups] ?? id;
  const groupName = (group: ModuleCategory) => group.name ?? catalogName(group.id);
  const report = (ok: boolean, message: string) => setStatus(ok ? message : x.categories.error);

  // Places category `id` so that the categories listed here are in `visible` order; categories not listed
  // here (e.g. Tax, website-only) keep their slots among all categories.
  const placeCategory = (visible: string[], id: string) => {
    const all = arrangeCategories(preferences.order, layout).map((group) => group.id);
    const queue = visible.slice();
    const next = all.map((item) => (visible.includes(item) ? queue.shift()! : item));
    changeStructure({ type: "move_category", id, index: next.indexOf(id) });
    setStatus(x.sidebar.saved);
  };

  const save = (groups: ModuleCategory[]) => {
    setSidebarOrder(flatten(groups));
    setStatus(x.sidebar.saved);
  };
  const moveCategory = (id: string, step: -1 | 1) => {
    const from = libraryGroups.findIndex((group) => group.id === id);
    const next = moved(libraryGroups, from, from + step);
    if (next) placeCategory(next.map((group) => group.id), id);
  };
  const moveTo = (moduleId: string, category: string) => {
    const target = libraryGroups.find((group) => group.id === category);
    if (target) report(changeStructure({ type: "move_module", id: moduleId, category }), t("modules.categories.move_module_saved", { name: groupName(target) }));
  };
  const rename = (event: FormEvent, group: ModuleCategory) => {
    event.preventDefault();
    const ok = changeStructure({ type: "rename", id: group.id, name: draft });
    report(ok, t("modules.categories.rename_saved", { name: draft.trim() || catalogName(group.id) }));
    if (ok) setEditing(null);
  };
  const remove = (group: ModuleCategory) => {
    const name = groupName(group);
    setConfirming(null);
    report(changeStructure({ type: "delete", id: group.id }), t("modules.categories.delete_saved", { name }));
  };
  const create = (event: FormEvent) => {
    event.preventDefault();
    const ok = changeStructure({ type: "create", id: newCategoryId(), name: newName });
    report(ok, t("modules.categories.create_saved", { name: newName.trim() }));
    if (ok) setNewName("");
  };
  const atLimit = layout.custom.length >= MAX_CUSTOM_CATEGORIES;
  const moveModule = (group: ModuleCategory, id: string, step: -1 | 1) => {
    const from = group.modules.findIndex((module) => module.id === id);
    const modules = moved(group.modules, from, from + step);
    if (modules) save(libraryGroups.map((item) => (item.id === group.id ? { ...item, modules } : item)));
  };

  const endDrag = () => {
    dragRef.current = null;
    markerRef.current = null;
    setMarker(null);
    setDragging(null);
  };
  // A category only lands among categories; a feature only among the features of its own category.
  const accepts = (kind: Drag["kind"], group: string) => {
    const moving = dragRef.current;
    return !!moving && moving.kind === kind && (kind === "category" || moving.group === group);
  };
  const dragOver = (event: DragEvent<HTMLElement>, kind: Drag["kind"], id: string, group: string) => {
    if (!accepts(kind, group)) return;
    event.preventDefault(); // allows the drop, also over the item being moved
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    const next = { kind, id, before: event.clientY < box.top + box.height / 2 };
    if (markerRef.current?.id !== next.id || markerRef.current.before !== next.before || markerRef.current.kind !== kind) {
      markerRef.current = next;
      setMarker(next);
    }
  };
  const drop = (event: DragEvent<HTMLElement>, kind: Drag["kind"], group: string) => {
    if (!accepts(kind, group)) return;
    event.preventDefault();
    event.stopPropagation();
    const moving = dragRef.current!;
    const target = markerRef.current;
    if (target && target.kind === kind && target.id !== moving.id) {
      if (kind === "category") {
        const rest = libraryGroups.filter((item) => item.id !== moving.id);
        const at = rest.findIndex((item) => item.id === target.id) + (target.before ? 0 : 1);
        rest.splice(at, 0, libraryGroups.find((item) => item.id === moving.id)!);
        placeCategory(rest.map((item) => item.id), moving.id);
      } else {
        save(libraryGroups.map((item) => {
          if (item.id !== group) return item;
          const rest = item.modules.filter((module) => module.id !== moving.id);
          const at = rest.findIndex((module) => module.id === target.id) + (target.before ? 0 : 1);
          rest.splice(at, 0, item.modules.find((module) => module.id === moving.id)!);
          return { ...item, modules: rest };
        }));
      }
    }
    endDrag();
  };
  const start = (event: DragEvent<HTMLElement>, drag: Drag) => {
    event.stopPropagation();
    dragRef.current = drag;
    setDragging(drag);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", drag.id);
  };
  const markClass = (kind: Drag["kind"], id: string) =>
    marker?.kind === kind && marker.id === id && dragging?.id !== id ? (marker.before ? " is-drop-before" : " is-drop-after") : "";

  return (
    <section className="bw-panel bw-sidebar-customization" id="settings-sidebar" aria-labelledby="sidebar-customization-title" data-sidebar-customization>
      <h2 id="sidebar-customization-title">{x.sidebar.title}</h2>
      <p className="bw-muted">{x.sidebar.intro}</p>
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
      <ol className="bw-category-order" aria-describedby="sidebar-order-help" data-category-order>
        {libraryGroups.map((group, groupIndex) => {
          const name = groupName(group);
          const custom = !!group.custom;
          return (
            <li key={group.id} className={`bw-category-order-item${custom ? " is-custom" : ""}${dragging?.id === group.id ? " is-dragging" : ""}${markClass("category", group.id)}`} draggable data-category-key={group.id} data-custom-category={custom || undefined}
              onDragStart={(event) => start(event, { kind: "category", id: group.id, group: group.id })}
              onDragEnter={(event) => { if (accepts("category", group.id)) event.preventDefault(); }}
              onDragOver={(event) => dragOver(event, "category", group.id, group.id)} onDrop={(event) => drop(event, "category", group.id)} onDragEnd={endDrag}>
              <div className="bw-category-order-head">
                <span className="bw-drag-handle" aria-hidden="true" title={x.sidebar.drag}><ModuleIcon name="grip" size={16} /></span>
                <strong className="bw-category-order-name" id={`order-group-${group.id}`}>{name}{custom && <span className="bw-caption bw-category-custom"> · {x.categories.custom}</span>}</strong>
                <span className="bw-sidebar-order-actions">
                  <button type="button" className="bw-icon-button" disabled={groupIndex === 0} aria-label={t("modules.categories.move_up", { name })} title={t("modules.categories.move_up", { name })} onClick={() => moveCategory(group.id, -1)}>↑</button>
                  <button type="button" className="bw-icon-button" disabled={groupIndex === libraryGroups.length - 1} aria-label={t("modules.categories.move_down", { name })} title={t("modules.categories.move_down", { name })} onClick={() => moveCategory(group.id, 1)}>↓</button>
                </span>
              </div>
              <div className="bw-category-edit">
                {editing === group.id ? (
                  <form onSubmit={(event) => rename(event, group)}>
                    <label className="bw-sr-only" htmlFor={`rename-${group.id}`}>{t("modules.categories.rename_label", { name })}</label>
                    <input id={`rename-${group.id}`} type="text" value={draft} maxLength={MAX_CATEGORY_NAME_LENGTH} required={custom} placeholder={custom ? undefined : catalogName(group.id)}
                      aria-describedby={custom ? undefined : `rename-hint-${group.id}`} autoFocus onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => { if (event.key === "Escape") setEditing(null); }} />
                    <button type="submit" className="bw-button bw-button-outline bw-button-small">{x.categories.save}</button>
                    {!custom && <span className="bw-caption" id={`rename-hint-${group.id}`}>{x.categories.rename_hint}</span>}
                  </form>
                ) : confirming === group.id ? (
                  <div className="bw-category-confirm" role="group" aria-labelledby={`delete-ask-${group.id}`} onKeyDown={(event) => { if (event.key === "Escape") setConfirming(null); }}>
                    <span id={`delete-ask-${group.id}`}>{t("modules.categories.delete_confirm", { name })}</span>
                    <button type="button" className="bw-button bw-button-outline bw-button-small bw-button-danger" autoFocus onClick={() => remove(group)}>{x.categories.delete}</button>
                    <button type="button" className="bw-button bw-button-outline bw-button-small" onClick={() => setConfirming(null)}>{x.categories.cancel}</button>
                  </div>
                ) : (
                  <span className="bw-inline-actions">
                    <button type="button" className="bw-link-button" aria-label={t("modules.categories.rename_label", { name })} onClick={() => { setEditing(group.id); setDraft(custom ? name : group.name ?? ""); }}>{x.categories.rename}</button>
                    {custom && <button type="button" className="bw-link-button bw-danger-link" aria-label={t("modules.categories.delete_label", { name })} onClick={() => setConfirming(group.id)}>{x.categories.delete}</button>}
                  </span>
                )}
              </div>
              {group.modules.length === 0 && <p className="bw-caption bw-category-empty">{x.categories.empty}</p>}
              <ol className="bw-sidebar-order" aria-labelledby={`order-group-${group.id}`} data-sidebar-order>
                {group.modules.map((module, index) => {
                  const label = x.names[module.id];
                  const shown = inSidebar(module.id);
                  return (
                    <li key={module.id} className={`bw-sidebar-order-item${shown ? "" : " is-hidden-entry"}${dragging?.id === module.id ? " is-dragging" : ""}${markClass("module", module.id)}`} draggable data-module-key={module.id} data-sidebar={shown}
                      onDragStart={(event) => start(event, { kind: "module", id: module.id, group: group.id })}
                      onDragEnter={(event) => { if (accepts("module", group.id)) { event.preventDefault(); event.stopPropagation(); } }}
                      onDragOver={(event) => dragOver(event, "module", module.id, group.id)} onDrop={(event) => drop(event, "module", group.id)} onDragEnd={endDrag}>
                      <span className="bw-drag-handle" aria-hidden="true" title={x.sidebar.drag}><ModuleIcon name="grip" size={16} /></span>
                      <span className="bw-sidebar-order-name"><ModuleIcon name={module.icon} size={18} /> {label}{!shown && <span className="bw-caption"> · {x.categories.hidden_entry}</span>}</span>
                      <span className="bw-sidebar-order-actions">
                        <button type="button" className="bw-icon-button" disabled={index === 0} aria-label={t("modules.sidebar.move_up", { name: label })} title={t("modules.sidebar.move_up", { name: label })} onClick={() => moveModule(group, module.id, -1)}>↑</button>
                        <button type="button" className="bw-icon-button" disabled={index === group.modules.length - 1} aria-label={t("modules.sidebar.move_down", { name: label })} title={t("modules.sidebar.move_down", { name: label })} onClick={() => moveModule(group, module.id, 1)}>↓</button>
                      </span>
                      {libraryGroups.length > 1 && (
                        <span className="bw-move-to">
                          <label className="bw-sr-only" htmlFor={`move-to-${module.id}`}>{t("modules.categories.move_to_label", { name: label })}</label>
                          <select id={`move-to-${module.id}`} value={targets[module.id] ?? group.id} onChange={(event) => setTargets({ ...targets, [module.id]: event.target.value })}>
                            {libraryGroups.map((option) => <option key={option.id} value={option.id}>{groupName(option)}</option>)}
                          </select>
                          <button type="button" className="bw-button bw-button-outline bw-button-small" aria-label={t("modules.categories.move_to_label", { name: label })}
                            disabled={(targets[module.id] ?? group.id) === group.id} onClick={() => { moveTo(module.id, targets[module.id] ?? group.id); setTargets({}); }}>{x.categories.move}</button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ol>
      <ol className="bw-sidebar-order">
        <li className="bw-sidebar-order-item is-fixed" data-fixed-key="settings">
          <span className="bw-drag-handle" aria-hidden="true"><ModuleIcon name="lock" size={16} /></span>
          <span className="bw-sidebar-order-name"><ModuleIcon name="settings" size={18} /> {x.nav.settings}</span>
          <span className="bw-caption">{x.sidebar.settings_fixed}</span>
        </li>
      </ol>
      <p className="bw-caption" id="sidebar-order-help">{x.categories.help}</p>
      <form className="bw-category-create" onSubmit={create}>
        <label htmlFor="new-category-name">{x.categories.create_label}</label>
        <input id="new-category-name" type="text" value={newName} required maxLength={MAX_CATEGORY_NAME_LENGTH} placeholder={x.categories.create_placeholder}
          aria-describedby="new-category-limit" disabled={atLimit} onChange={(event) => setNewName(event.target.value)} />
        <button type="submit" className="bw-button bw-button-outline" disabled={atLimit}>{x.categories.create}</button>
        <span className="bw-caption" id="new-category-limit">{t("modules.categories.limit", { count: MAX_CUSTOM_CATEGORIES })}</span>
      </form>
      <div className="bw-feature-resets">
        <button type="button" className="bw-button bw-button-outline bw-feature-reset" onClick={() => { restoreDefaultOrder(); setStatus(x.categories.reset_structure_saved); }}>{x.categories.reset_structure}</button>
        <button type="button" className="bw-button bw-button-outline bw-feature-reset" onClick={() => { restoreDefaultSelection(); setStatus(x.categories.reset_selection_saved); }}>{x.categories.reset_selection}</button>
      </div>
    </section>
  );
}
