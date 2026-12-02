// The Feature Library (Settings › Feature Library): what BillieWeather offers and what the sidebar shows.
// The catalog lives in ../schema/module-catalog.json, which the website reads too
// (app/models/finance/module_catalog.rb). Both sides resolve preferences with the same rules and
// replay the same cases (../fixtures/module-preference-cases.json).
//
// Three separate questions, never mixed:
//   1. Availability (per surface, "web" or "app"): "available" = built and works there;
//      "coming_soon" = not built yet; "unsupported" = built on another surface, not on this one.
//   2. Enabled = can be used. Derived, never stored: a module available on a surface is enabled there,
//      for new and existing accounts alike. No personal choice disables a feature.
//   3. Sidebar visibility = whether the module has a sidebar entry. A personal choice; without one
//      the catalog default applies (Financial Overview and AI Insight).
//   4. Sidebar order = the order of the sidebar entries. A personal choice too: one saved list of
//      module ids; entries it does not mention follow it in catalog order (orderSidebar).
//   5. Categories (2026-12-02) = the catalog groups. Their order is derived from the saved order: a
//      category sits where its first module sits, and its modules keep their relative order
//      (sidebarCategories). The sidebar is always arranged by category; the display mode
//      ("grouped" | "flat", a device setting under Appearance) only decides whether headings show.
//      So one saved list carries category order and feature order, and older apps, which read the
//      same list, show the same flat order.
//
// Hiding a module from the sidebar never blocks its pages, changes or deletes data, or stops
// processing. Settings is a system entry, not a module: always shown, never stored.
import catalog from "../schema/module-catalog.json";

export type Surface = "web" | "app";
export type ModuleAvailability = "available" | "coming_soon" | "unsupported";
export type ModuleId =
  | "transactions" | "ai_assistant" | "overview" | "import" | "receipts" | "data_management" | "ledgers" | "accounts" | "categories" | "budgets"
  | "fixed_assets" | "reports" | "recurring" | "goals" | "household" | "forecast" | "multi_currency"
  | "tax_overview" | "tax_profile" | "tax_planning" | "tax_preparation" | "tax_advisor" | "tax_filing";

export interface ModuleDefinition {
  id: ModuleId;
  group: string | null;
  /** Whether the module is in the sidebar until the person chooses otherwise. Not about whether it works. */
  defaultSidebarVisible: boolean;
  order: number;
  icon: string;
  availability: Record<Surface, ModuleAvailability>;
  /** Route name on the website, page id in the apps; null when not available there. */
  destination: Record<Surface, string | null>;
  dependsOn: ModuleId[];
}

/** A person's explicit sidebar choice for one module. `changedAt` is an ISO time. */
export interface ModuleChoice { sidebarVisible: boolean; changedAt: string }

/**
 * Stored, versioned sidebar preferences: only explicit choices; everything else uses the defaults.
 * Format 1 was first written with the key `enabled`; it meant the same thing (shown in the sidebar)
 * and is still read, so no stored choice is lost. `order` (added 2026-11-28, optional, so format 1
 * still) is the person's saved sidebar order; absent or empty means catalog order. `layout` (2026-12-02,
 * optional) is the person's category structure (SidebarLayout); absent means the catalog structure.
 */
export interface ModulePreferences { format: 1; modules: Partial<Record<string, ModuleChoice>>; order?: string[]; layout?: SidebarLayout }

export const MODULE_CATALOG_VERSION: number = catalog.version;
export const PREFERENCE_FORMAT = 1 as const;

export const MODULES: readonly ModuleDefinition[] = catalog.modules
  .map((raw) => ({
    id: raw.id as ModuleId,
    group: raw.group,
    defaultSidebarVisible: raw.default_sidebar_visible,
    order: raw.order,
    icon: raw.icon,
    availability: raw.availability as Record<Surface, ModuleAvailability>,
    destination: raw.destination as Record<Surface, string | null>,
    dependsOn: raw.depends_on as ModuleId[],
  }))
  .sort((a, b) => a.order - b.order);

export const MODULE_GROUPS = catalog.groups;

export const SYSTEM_ENTRIES = catalog.system_entries;

export function moduleById(id: string): ModuleDefinition | undefined {
  return MODULES.find((module) => module.id === id);
}

export function availabilityOf(module: ModuleDefinition, surface: Surface): ModuleAvailability {
  return module.availability[surface];
}

export function isAvailable(module: ModuleDefinition, surface: Surface): boolean {
  return availabilityOf(module, surface) === "available";
}

/** The other surface where an "unsupported" module works (e.g. Forecast on the website), if any. */
export function alternateSurface(module: ModuleDefinition, surface: Surface): Surface | null {
  const other: Surface = surface === "web" ? "app" : "web";
  return availabilityOf(module, surface) === "unsupported" && isAvailable(module, other) ? other : null;
}

export const emptyPreferences = (): ModulePreferences => ({ format: PREFERENCE_FORMAT, modules: {} });

/** Whether `id` can be used on this surface. True for every available module, whatever the sidebar shows. */
export function isModuleEnabled(id: string, surface: Surface): boolean {
  const module = moduleById(id);
  return !!module && isAvailable(module, surface);
}

/** Every module that can be used on this surface, in catalog order. */
export function enabledModules(surface: Surface): ModuleDefinition[] {
  return MODULES.filter((module) => isAvailable(module, surface));
}

/** Whether `id` has a sidebar entry for this person on this surface. */
export function isInSidebar(id: string, preferences: ModulePreferences | null | undefined, surface: Surface): boolean {
  const module = moduleById(id);
  if (!module || !isAvailable(module, surface)) return false;
  const choice = preferences?.modules?.[id];
  return choice ? choice.sidebarVisible === true : module.defaultSidebarVisible;
}

/**
 * Puts modules in the saved order: those the list names first, in its order (each once), then the rest
 * in catalog order. Ids the list names that are not among `modules` are skipped, so a hidden, unknown
 * or unavailable id never adds an entry, and a module added to the catalog later never moves the
 * modules the person placed. Deterministic for any input.
 */
export function orderSidebar(modules: readonly ModuleDefinition[], order: readonly string[] | null | undefined): ModuleDefinition[] {
  const byId = new Map(modules.map((module) => [module.id as string, module]));
  const placed: ModuleDefinition[] = [];
  for (const id of order ?? []) {
    const module = byId.get(id);
    if (module) {
      placed.push(module);
      byId.delete(id);
    }
  }
  return [...placed, ...modules.filter((module) => byId.has(module.id))];
}

/**
 * A person's category structure (2026-12-02), saved with the sidebar order (same revision, synchronized).
 * Overrides only; an empty layout means the catalog structure:
 *   custom  — categories the person created: stable ids (`custom_` + 8 lowercase letters, so they fit the website routes) and a name;
 *   names   — renamed catalog categories (catalog id → name). A custom category's name lives in `custom`;
 *   assign  — features moved to another category (module id → category id), only where it differs from the catalog;
 *   order   — the category order, pinned while custom categories or moved features exist (else derived from
 *             the saved module order, so older apps and servers, which read only that list, agree).
 * Names are the person's own words: shown as typed, never translated. Deleting a custom category returns its
 * features to their catalog categories; no feature, choice or record is deleted.
 */
export interface SidebarLayout {
  custom: Array<{ id: string; name: string }>;
  names: Record<string, string>;
  assign: Record<string, string>;
  order: string[];
}

export const MAX_CUSTOM_CATEGORIES = 12;
export const MAX_CATEGORY_NAME_LENGTH = 40;
export const CUSTOM_CATEGORY_ID = /^custom_[a-z]{8}$/;

export const emptyLayout = (): SidebarLayout => ({ custom: [], names: {}, assign: {}, order: [] });

export function isEmptyLayout(layout: SidebarLayout | null | undefined): boolean {
  return !layout || (!layout.custom.length && !Object.keys(layout.names).length && !Object.keys(layout.assign).length && !layout.order.length);
}

/** A usable category name: trimmed, inner whitespace collapsed, 1–40 characters, no control characters; else null. */
export function normalizeCategoryName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/[\t\n\r\f\v ]+/g, " ").trim();
  // eslint-disable-next-line no-control-regex
  if (!name || [...name].length > MAX_CATEGORY_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

/** A fresh custom category id. */
export function newCustomCategoryId(random: () => number = Math.random): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  let id = "custom_";
  for (let i = 0; i < 8; i += 1) id += alphabet[Math.floor(random() * alphabet.length) % alphabet.length];
  return id;
}


/**
 * Reads a stored layout of any shape safely: invalid parts are dropped, never an error. Same rules as
 * ModuleCatalog.normalize_layout. Assignments to the module's own catalog category are dropped (no-ops).
 */
export function normalizeLayout(value: unknown): SidebarLayout {
  const layout = emptyLayout();
  if (!value || typeof value !== "object" || Array.isArray(value)) return layout;
  const raw = value as { custom?: unknown; names?: unknown; assign?: unknown; order?: unknown };
  if (Array.isArray(raw.custom)) {
    for (const item of raw.custom) {
      if (layout.custom.length >= MAX_CUSTOM_CATEGORIES) break;
      if (!item || typeof item !== "object") continue;
      const { id, name } = item as { id?: unknown; name?: unknown };
      const clean = normalizeCategoryName(name);
      if (typeof id === "string" && CUSTOM_CATEGORY_ID.test(id) && clean && !layout.custom.some((other) => other.id === id)) layout.custom.push({ id, name: clean });
    }
  }
  const plain = (field: unknown) => (field && typeof field === "object" && !Array.isArray(field) ? Object.entries(field as Record<string, unknown>) : []);
  for (const id of MODULE_GROUPS) {
    const entry = plain(raw.names).find(([key]) => key === id);
    const clean = entry && normalizeCategoryName(entry[1]);
    if (clean) layout.names[id] = clean;
  }
  const valid = new Set([...MODULE_GROUPS, ...layout.custom.map((item) => item.id)]);
  for (const module of MODULES) {
    const entry = plain(raw.assign).find(([key]) => key === module.id);
    if (!module.group || !entry || typeof entry[1] !== "string" || !valid.has(entry[1]) || entry[1] === module.group) continue;
    layout.assign[module.id] = entry[1];
  }
  if (Array.isArray(raw.order)) {
    for (const id of raw.order) if (typeof id === "string" && valid.has(id) && !layout.order.includes(id)) layout.order.push(id);
  }
  return layout;
}

/** The category a module is in for this person: a reassignment, else its catalog group. */
export function categoryOf(module: ModuleDefinition, layout?: SidebarLayout | null): string | null {
  if (!module.group) return null;
  return layout?.assign[module.id] ?? module.group;
}

/**
 * A category of the Feature Library and the sidebar, with its modules in the person's order. `name` is the
 * person's own name (a custom category, or a renamed catalog category); without it, show the translated
 * catalog label for `id`.
 */
export interface ModuleCategory { id: string; modules: ModuleDefinition[]; custom?: boolean; name?: string }

/**
 * Every grouped catalog module arranged by category: categories in the order their first module takes in
 * `order`, modules in that order inside each category (modules it does not name follow in catalog order).
 * Categories the order does not name follow the named ones in catalog order, except a category that some
 * surface cannot show at all (Tax is website-only today): a surface saves only the modules it can show, so
 * such a category, when not named, follows its catalog predecessor instead of dropping to the end.
 * With a layout: modules sit in their assigned category; categories left without modules are kept (catalog
 * ones whose features were all moved away, then custom ones), so features can be moved back; a pinned
 * `layout.order` comes first, the rest follow in the derived order.
 * Independent of surface and of sidebar choices, so hiding a module never moves a category.
 */
export function arrangeCategories(order: readonly string[] | null | undefined, layout?: SidebarLayout | null): ModuleCategory[] {
  const plan = layout ?? emptyLayout();
  const customIds = plan.custom.map((item) => item.id);
  const categories = new Map<string, ModuleDefinition[]>();
  for (const module of orderSidebar(MODULES.filter((item) => item.group), order)) {
    const group = categoryOf(module, plan) as string;
    if (!categories.has(group)) categories.set(group, []);
    categories.get(group)!.push(module);
  }
  const named = new Set(normalizeOrder(order).map((id) => { const module = moduleById(id); return module ? categoryOf(module, plan) : null; }).filter((group): group is string => !!group));
  const ids = [...categories.keys()].filter((id) => named.has(id) || !surfaceBlind(categories.get(id)!));
  // A category some surface cannot show at all (so that surface can never name it) follows its catalog predecessor.
  for (const id of MODULE_GROUPS) {
    if (!categories.has(id) || ids.includes(id)) continue;
    const before = MODULE_GROUPS.slice(0, MODULE_GROUPS.indexOf(id)).reverse().find((group) => ids.includes(group));
    ids.splice(before ? ids.indexOf(before) + 1 : 0, 0, id);
  }
  for (const id of categories.keys()) if (!ids.includes(id)) ids.push(id);
  // Emptied catalog categories (only those with catalog modules), then empty custom ones.
  for (const id of MODULE_GROUPS) if (!categories.has(id) && MODULES.some((module) => module.group === id)) ids.push(id);
  for (const id of customIds) if (!ids.includes(id)) ids.push(id);
  const pinned = plan.order.filter((id) => ids.includes(id));
  const final = pinned.length ? [...pinned, ...ids.filter((id) => !pinned.includes(id))] : ids;
  return final.map((id) => {
    const custom = plan.custom.find((item) => item.id === id);
    const name = custom?.name ?? plan.names[id];
    const category: ModuleCategory = { id, modules: categories.get(id) ?? [] };
    if (custom) category.custom = true;
    if (name) category.name = name;
    return category;
  });
}

const SURFACES: readonly Surface[] = ["web", "app"];
function surfaceBlind(modules: readonly ModuleDefinition[]): boolean {
  return SURFACES.some((surface) => !modules.some((module) => isAvailable(module, surface)));
}

/** The grouped catalog modules in category order, as one list (what a full saved order looks like). */
export function arrangedModules(order: readonly string[] | null | undefined, layout?: SidebarLayout | null): ModuleDefinition[] {
  return arrangeCategories(order, layout).flatMap((category) => category.modules);
}

/** The sidebar by category on this surface: shown, available modules only; empty categories are left out. */
export function sidebarCategories(preferences: ModulePreferences | null | undefined, surface: Surface): ModuleCategory[] {
  return arrangeCategories(preferences?.order, preferences?.layout)
    .map((category) => ({ ...category, modules: category.modules.filter((module) => isInSidebar(module.id, preferences, surface)) }))
    .filter((category) => category.modules.length > 0);
}

/**
 * The sidebar entries on this surface, in the person's order, category by category (Settings is added
 * after them, always). The flat display mode shows exactly this list without headings.
 */
export function sidebarModules(preferences: ModulePreferences | null | undefined, surface: Surface): ModuleDefinition[] {
  return sidebarCategories(preferences, surface).flatMap((category) => category.modules);
}

/** One change to the category structure (Settings › Sidebar customization). */
export type LayoutChange =
  | { type: "create"; id: string; name: string }
  | { type: "rename"; id: string; name: string | null }
  | { type: "delete"; id: string }
  | { type: "move_category"; id: string; index: number }
  | { type: "move_module"; id: string; category: string };

export interface SidebarStructure { order: string[]; layout: SidebarLayout }

/**
 * Applies one structure change and returns the full order and layout to save. A change that is not
 * allowed (unknown id, invalid name, too many categories, deleting a catalog category) returns the
 * structure unchanged. Category order is pinned in the layout while custom categories or moved features
 * exist, and unpinned otherwise. Same rules as ModuleCatalog.change_layout; shared cases replay both.
 *   create        — a new custom category, last;
 *   rename        — a custom category's name, or a catalog category's (an empty name restores its label);
 *   delete        — a custom category; its features return to their catalog categories;
 *   move_category — to position `index` among all categories (arrangeCategories);
 *   move_module   — a feature to the end of another category (back to its own: the reassignment is removed).
 */
export function changeLayout(order: readonly string[] | null | undefined, layout: SidebarLayout | null | undefined, change: LayoutChange): SidebarStructure {
  const plan = normalizeLayout(layout);
  const before = arrangeCategories(order, plan);
  const unchanged = { order: before.flatMap((category) => category.modules.map((module) => module.id as string)), layout: plan };
  const next: SidebarLayout = { custom: plan.custom.map((item) => ({ ...item })), names: { ...plan.names }, assign: { ...plan.assign }, order: plan.order.slice() };
  let ids = before.map((category) => category.id);
  const exists = ids.includes(change.id);
  switch (change.type) {
    case "create": {
      const name = normalizeCategoryName(change.name);
      if (!CUSTOM_CATEGORY_ID.test(change.id) || exists || !name || next.custom.length >= MAX_CUSTOM_CATEGORIES) return unchanged;
      next.custom.push({ id: change.id, name });
      ids = [...ids, change.id];
      break;
    }
    case "rename": {
      if (!exists) return unchanged;
      const custom = next.custom.find((item) => item.id === change.id);
      const name = normalizeCategoryName(change.name);
      if (custom) {
        if (!name) return unchanged;
        custom.name = name;
      } else if (name) next.names[change.id] = name;
      else if (change.name === null || (typeof change.name === "string" && !change.name.trim())) delete next.names[change.id];
      else return unchanged;
      break;
    }
    case "delete": {
      if (!next.custom.some((item) => item.id === change.id)) return unchanged;
      next.custom = next.custom.filter((item) => item.id !== change.id);
      for (const [module, target] of Object.entries(next.assign)) if (target === change.id) delete next.assign[module];
      ids = ids.filter((id) => id !== change.id);
      break;
    }
    case "move_category": {
      if (!exists || !Number.isInteger(change.index)) return unchanged;
      ids = ids.filter((id) => id !== change.id);
      ids.splice(Math.max(0, Math.min(change.index, ids.length)), 0, change.id);
      break;
    }
    case "move_module": {
      const module = moduleById(change.id);
      if (!module?.group || !ids.includes(change.category)) return unchanged;
      if (change.category === module.group) delete next.assign[module.id];
      else next.assign[module.id] = change.category;
      break;
    }
  }
  const structural = next.custom.length > 0 || Object.keys(next.assign).length > 0;
  next.order = structural ? ids : [];
  // The module order: category by category in the new category order; a moved feature goes last in its new category.
  const moved = change.type === "move_module" ? change.id : null;
  const pinned = { ...next, order: ids };
  const arranged = arrangeCategories(unchanged.order.filter((id) => id !== moved).concat(moved ? [moved] : []), pinned);
  return { order: arranged.flatMap((category) => category.modules.map((module) => module.id as string)), layout: next };
}

/** The full order to save after moving category `id` to position `index` among the categories. */
export function moveCategory(order: readonly string[] | null | undefined, id: string, index: number, layout?: SidebarLayout | null): string[] {
  const categories = arrangeCategories(order, layout);
  const from = categories.findIndex((category) => category.id === id);
  if (from < 0) return arrangedModules(order, layout).map((module) => module.id);
  const [moving] = categories.splice(from, 1);
  categories.splice(Math.max(0, Math.min(index, categories.length)), 0, moving);
  return categories.flatMap((category) => category.modules.map((module) => module.id));
}

/**
 * The full order to save after placing module `id` at position `index` inside its category, counted among
 * `among` (e.g. the category's entries on this surface); other modules keep their slots.
 */
export function moveModuleInCategory(order: readonly string[] | null | undefined, id: string, index: number, among?: readonly string[], layout?: SidebarLayout | null): string[] {
  const categories = arrangeCategories(order, layout);
  const category = categories.find((item) => item.modules.some((module) => module.id === id));
  if (!category) return arrangedModules(order, layout).map((module) => module.id);
  const peers = (among ?? category.modules.map((module) => module.id)).filter((peer) => category.modules.some((module) => module.id === peer));
  const without = peers.filter((peer) => peer !== id);
  without.splice(Math.max(0, Math.min(index, without.length)), 0, id);
  // Put the reordered peers back into the slots the peers held; modules outside `among` stay put.
  const slots = category.modules.map((module) => module.id);
  let next = 0;
  category.modules = slots.map((slot) => (peers.includes(slot) ? without[next++] : slot)).map((slotId) => moduleById(slotId)!);
  return categories.flatMap((item) => item.modules.map((module) => module.id));
}

/** How the sidebar shows categories on this device: headings above each category, or one plain list. */
export type SidebarDisplayMode = "grouped" | "flat";
export const DEFAULT_SIDEBAR_DISPLAY_MODE: SidebarDisplayMode = "grouped";

/** Anything but an explicit "flat" (missing, unreadable, unknown) is the default, Grouped. */
export function normalizeDisplayMode(value: unknown): SidebarDisplayMode {
  return value === "flat" ? "flat" : DEFAULT_SIDEBAR_DISPLAY_MODE;
}

/** Ids reserved for planned modules (never shown, stored or routed until built). */
export const PLANNED_MODULE_IDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(catalog.planned_modules).filter(([key]) => !key.startsWith("$")),
) as Record<string, string[]>;

/**
 * A clean saved order: known module ids only, each once, at most one entry per catalog module. Ids
 * of modules not available here are kept (another surface may show them), like stored choices are.
 */
export function normalizeOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const id of value) {
    if (typeof id === "string" && moduleById(id) && !seen.has(id)) seen.add(id);
  }
  return [...seen];
}

/**
 * Saves a new sidebar order (e.g. after a drag). `ids` is the order of the entries the person sees;
 * modules it leaves out keep their place after them. Refuses unknown ids and unavailable modules.
 */
export function setSidebarOrder(preferences: ModulePreferences | null | undefined, ids: readonly string[], surface: Surface): ModulePreferences {
  for (const id of ids) {
    const module = moduleById(id);
    if (!module) throw new ModulePreferenceError("unknown_module");
    if (!isAvailable(module, surface)) throw new ModulePreferenceError("not_available");
  }
  const base = normalizePreferences(preferences);
  return { ...base, order: normalizeOrder(ids) };
}

/** Saves a new order and category structure together (from changeLayout). An empty layout is left out. */
export function setSidebarStructure(preferences: ModulePreferences | null | undefined, structure: SidebarStructure): ModulePreferences {
  const { layout: _previous, ...base } = normalizePreferences(preferences);
  const layout = normalizeLayout(structure.layout);
  const result: ModulePreferences = { ...base, order: normalizeOrder(structure.order) };
  if (!isEmptyLayout(layout)) result.layout = layout;
  return result;
}

/** Available modules that are not in the sidebar: still usable, opened from the Feature Library. */
export function hiddenModules(preferences: ModulePreferences | null | undefined, surface: Surface): ModuleDefinition[] {
  return MODULES.filter((module) => isAvailable(module, surface) && !isInSidebar(module.id, preferences, surface));
}

export class ModulePreferenceError extends Error {
  constructor(readonly code: "unknown_module" | "not_available") {
    super(code);
    this.name = "ModulePreferenceError";
  }
}

/** Records an explicit sidebar choice. Refuses unknown modules and ones that are not available here. */
export function setSidebarVisible(preferences: ModulePreferences | null | undefined, id: string, visible: boolean, surface: Surface, changedAt: string = new Date().toISOString()): ModulePreferences {
  const module = moduleById(id);
  if (!module) throw new ModulePreferenceError("unknown_module");
  if (!isAvailable(module, surface)) throw new ModulePreferenceError("not_available");
  const base = normalizePreferences(preferences);
  return { ...base, modules: { ...base.modules, [id]: { sidebarVisible: visible, changedAt } } };
}

/**
 * Reads stored preferences of any shape safely: wrong or missing data becomes "no choice" (the
 * defaults), never an error that would block the app. Unknown ids are kept untouched. The legacy key
 * `enabled` is read as the sidebar choice it always was.
 */
export function normalizePreferences(value: unknown): ModulePreferences {
  if (!value || typeof value !== "object") return emptyPreferences();
  const raw = value as { format?: unknown; modules?: unknown };
  if (raw.format !== PREFERENCE_FORMAT || !raw.modules || typeof raw.modules !== "object") return emptyPreferences();
  const modules: Record<string, ModuleChoice> = {};
  for (const [id, choice] of Object.entries(raw.modules as Record<string, unknown>)) {
    if (!/^[a-z_]{2,40}$/.test(id) || !choice || typeof choice !== "object") continue;
    const { sidebarVisible, enabled, changedAt } = choice as { sidebarVisible?: unknown; enabled?: unknown; changedAt?: unknown };
    const visible = typeof sidebarVisible === "boolean" ? sidebarVisible : enabled;
    if (typeof visible !== "boolean") continue;
    modules[id] = { sidebarVisible: visible, changedAt: typeof changedAt === "string" ? changedAt : "" };
  }
  const order = normalizeOrder((value as { order?: unknown }).order);
  const layout = normalizeLayout((value as { layout?: unknown }).layout);
  const result: ModulePreferences = { format: PREFERENCE_FORMAT, modules };
  if (order.length) result.order = order;
  if (!isEmptyLayout(layout)) result.layout = layout;
  return result;
}
