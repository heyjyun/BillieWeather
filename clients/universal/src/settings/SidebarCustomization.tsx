// Settings › Sidebar customization: categories and their features in the person's order. Drag a category or a
// feature, or use the arrow buttons (which also work from the keyboard); a feature moves only inside its
// category. Hidden features are listed (muted) so their place is kept for when they are shown again. Only
// navigation changes: a hidden module keeps working and stays reachable from Settings and the Feature Library;
// no financial record is touched. Settings is fixed at the bottom and cannot be moved or hidden. One saved
// order carries category and feature order (packages/shared-types/src/modules.ts, arrangeCategories); it is
// saved per account and synchronized (hooks/useModules.tsx, services/moduleSync.ts), and is the same in both
// sidebar layouts. The website has the same section (app/views/finance/feature_library/_sidebar_customization.html.erb).
import type { ModuleCategory } from "@billie/shared-types";
import { useRef, useState, type DragEvent } from "react";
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
  const { libraryGroups, inSidebar, setSidebarOrder, restoreDefaultOrder, restoreDefaultSelection } = useModules();
  const [status, setStatus] = useState("");
  const [dragging, setDragging] = useState<Drag | null>(null);
  // Where the dragged item would land, shown as a line. The list itself is not rearranged during the drag:
  // moving DOM nodes under the pointer makes browsers cancel the drop.
  const [marker, setMarker] = useState<Marker | null>(null);
  // Refs as well as state: a browser sends the first dragenter/dragover before React re-renders after
  // dragstart, and an event that is not prevented means the drop never comes.
  const dragRef = useRef<Drag | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const groupName = (id: string) => x.groups[id as keyof typeof x.groups] ?? id;

  const save = (groups: ModuleCategory[]) => {
    setSidebarOrder(flatten(groups));
    setStatus(x.sidebar.saved);
  };
  const moveCategory = (id: string, step: -1 | 1) => {
    const from = libraryGroups.findIndex((group) => group.id === id);
    const next = moved(libraryGroups, from, from + step);
    if (next) save(next);
  };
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
        save(rest);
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
          const name = groupName(group.id);
          return (
            <li key={group.id} className={`bw-category-order-item${dragging?.id === group.id ? " is-dragging" : ""}${markClass("category", group.id)}`} draggable data-category-key={group.id}
              onDragStart={(event) => start(event, { kind: "category", id: group.id, group: group.id })}
              onDragEnter={(event) => { if (accepts("category", group.id)) event.preventDefault(); }}
              onDragOver={(event) => dragOver(event, "category", group.id, group.id)} onDrop={(event) => drop(event, "category", group.id)} onDragEnd={endDrag}>
              <div className="bw-category-order-head">
                <span className="bw-drag-handle" aria-hidden="true" title={x.sidebar.drag}><ModuleIcon name="grip" size={16} /></span>
                <strong className="bw-category-order-name" id={`order-group-${group.id}`}>{name}</strong>
                <span className="bw-sidebar-order-actions">
                  <button type="button" className="bw-icon-button" disabled={groupIndex === 0} aria-label={t("modules.categories.move_up", { name })} title={t("modules.categories.move_up", { name })} onClick={() => moveCategory(group.id, -1)}>↑</button>
                  <button type="button" className="bw-icon-button" disabled={groupIndex === libraryGroups.length - 1} aria-label={t("modules.categories.move_down", { name })} title={t("modules.categories.move_down", { name })} onClick={() => moveCategory(group.id, 1)}>↓</button>
                </span>
              </div>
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
      <div className="bw-feature-resets">
        <button type="button" className="bw-button bw-button-outline bw-feature-reset" onClick={() => { restoreDefaultOrder(); setStatus(x.categories.reset_structure_saved); }}>{x.categories.reset_structure}</button>
        <button type="button" className="bw-button bw-button-outline bw-feature-reset" onClick={() => { restoreDefaultSelection(); setStatus(x.categories.reset_selection_saved); }}>{x.categories.reset_selection}</button>
      </div>
    </section>
  );
}
