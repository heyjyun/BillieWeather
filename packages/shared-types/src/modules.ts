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
  | "fixed_assets" | "reports" | "recurring" | "goals" | "household" | "forecast" | "multi_currency" | "tax_preparation";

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
 * still) is the person's saved sidebar order; absent or empty means catalog order.
 */
export interface ModulePreferences { format: 1; modules: Partial<Record<string, ModuleChoice>>; order?: string[] }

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

/** A category of the Feature Library and the sidebar: a catalog group and its modules, in the person's order. */
export interface ModuleCategory { id: string; modules: ModuleDefinition[] }

/**
 * Every grouped catalog module arranged by category: categories in the order their first module takes in
 * `order`, modules in that order inside each category (modules it does not name follow in catalog order).
 * Categories the order does not name follow the named ones in catalog order, except a category that some
 * surface cannot show at all (Tax is website-only today): a surface saves only the modules it can show, so
 * such a category, when not named, follows its catalog predecessor instead of dropping to the end.
 * Independent of surface and of sidebar choices, so hiding a module never moves a category.
 */
export function arrangeCategories(order: readonly string[] | null | undefined): ModuleCategory[] {
  const categories = new Map<string, ModuleDefinition[]>();
  for (const module of orderSidebar(MODULES.filter((item) => item.group), order)) {
    const group = module.group as string;
    if (!categories.has(group)) categories.set(group, []);
    categories.get(group)!.push(module);
  }
  const named = new Set(normalizeOrder(order).map((id) => moduleById(id)?.group).filter((group): group is string => !!group));
  const ids = [...categories.keys()].filter((id) => named.has(id) || !surfaceBlind(categories.get(id)!));
  // A category some surface cannot show at all (so that surface can never name it) follows its catalog predecessor.
  for (const id of MODULE_GROUPS) {
    if (!categories.has(id) || ids.includes(id)) continue;
    const before = MODULE_GROUPS.slice(0, MODULE_GROUPS.indexOf(id)).reverse().find((group) => ids.includes(group));
    ids.splice(before ? ids.indexOf(before) + 1 : 0, 0, id);
  }
  return ids.map((id) => ({ id, modules: categories.get(id)! }));
}

const SURFACES: readonly Surface[] = ["web", "app"];
function surfaceBlind(modules: readonly ModuleDefinition[]): boolean {
  return SURFACES.some((surface) => !modules.some((module) => isAvailable(module, surface)));
}

/** The grouped catalog modules in category order, as one list (what a full saved order looks like). */
export function arrangedModules(order: readonly string[] | null | undefined): ModuleDefinition[] {
  return arrangeCategories(order).flatMap((category) => category.modules);
}

/** The sidebar by category on this surface: shown, available modules only; empty categories are left out. */
export function sidebarCategories(preferences: ModulePreferences | null | undefined, surface: Surface): ModuleCategory[] {
  return arrangeCategories(preferences?.order)
    .map((category) => ({ id: category.id, modules: category.modules.filter((module) => isInSidebar(module.id, preferences, surface)) }))
    .filter((category) => category.modules.length > 0);
}

/**
 * The sidebar entries on this surface, in the person's order, category by category (Settings is added
 * after them, always). The flat display mode shows exactly this list without headings.
 */
export function sidebarModules(preferences: ModulePreferences | null | undefined, surface: Surface): ModuleDefinition[] {
  return sidebarCategories(preferences, surface).flatMap((category) => category.modules);
}

/** The full order to save after moving category `id` to position `index` among the categories. */
export function moveCategory(order: readonly string[] | null | undefined, id: string, index: number): string[] {
  const categories = arrangeCategories(order);
  const from = categories.findIndex((category) => category.id === id);
  if (from < 0) return arrangedModules(order).map((module) => module.id);
  const [moving] = categories.splice(from, 1);
  categories.splice(Math.max(0, Math.min(index, categories.length)), 0, moving);
  return categories.flatMap((category) => category.modules.map((module) => module.id));
}

/**
 * The full order to save after placing module `id` at position `index` inside its category, counted among
 * `among` (e.g. the category's entries on this surface); other modules keep their slots.
 */
export function moveModuleInCategory(order: readonly string[] | null | undefined, id: string, index: number, among?: readonly string[]): string[] {
  const categories = arrangeCategories(order);
  const category = categories.find((item) => item.modules.some((module) => module.id === id));
  if (!category) return arrangedModules(order).map((module) => module.id);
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
  return order.length ? { format: PREFERENCE_FORMAT, modules, order } : { format: PREFERENCE_FORMAT, modules };
}
