// The Settings Center: seven permanent tabs and the place of every setting, read from
// ../schema/settings-registry.json, which the website reads too (app/models/finance/settings_registry.rb).
// Both sides replay ../fixtures/settings-registry-cases.json, so the tabs, their order, their names and
// where each section lives cannot drift between the website and the apps.
//
// Optional features (today only AI Connections) are switches inside Features & Sidebar, never tabs.
import registry from "../schema/settings-registry.json";
import type { Surface } from "./modules";

export type SettingsCategoryId = "features" | "transactions" | "appearance" | "account" | "data" | "privacy" | "language";
export type SettingsScope = "account" | "ledger" | "device" | "session" | "environment" | "navigation";
export type SettingsSync = "server" | "revisioned" | "last_write" | "ledger" | "none";
export type OptionalFeatureId = "ai_connections";
export type RegistryLocale = "en" | "zh-CN" | "zh-TW" | "ja" | "ko" | "es";
export type Localized = Record<RegistryLocale, string>;

export interface SettingsCategory { id: SettingsCategoryId; order: number; slug: string; label: Localized }
export interface SettingsSectionDefinition {
  id: string;
  category: SettingsCategoryId;
  surfaces: Surface[];
  scope: SettingsScope;
  sync: SettingsSync;
  sensitive: boolean;
  /** The element id of the section's panel. */
  anchor: string;
  /** A Feature Library module the section belongs to: listed only while that module can be used. */
  module?: string;
}
export interface OptionalFeature {
  id: OptionalFeatureId;
  defaultEnabled: boolean;
  scope: SettingsScope;
  sync: SettingsSync;
  /** Modules that this switch must never turn off (AI Insight stays usable either way). */
  neverDisables: string[];
  sidebar: { icon: string; destination: Record<Surface, string> };
  label: Localized;
  description: Localized;
}
export interface AiConnectionGroup { id: "official" | "local_agents" | "local_models" | "cloud_api"; families: string[]; label: Localized }
export type LegacyTarget = { category: SettingsCategoryId } | { feature: OptionalFeatureId };

export const SETTINGS_REGISTRY_VERSION: number = registry.version;
export const SETTINGS_TITLE = registry.title as Localized;
export const SETTINGS_TAGLINE = registry.tagline as Localized;
export const DEFAULT_SETTINGS_CATEGORY = registry.default_category as SettingsCategoryId;

export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = registry.categories
  .map((raw) => ({ id: raw.id as SettingsCategoryId, order: raw.order, slug: raw.slug, label: raw.label as Localized }))
  .sort((a, b) => a.order - b.order);

export const SETTINGS_SECTION_DEFINITIONS: readonly SettingsSectionDefinition[] = registry.sections.map((raw) => ({
  id: raw.id,
  category: raw.category as SettingsCategoryId,
  surfaces: raw.surfaces as Surface[],
  scope: raw.scope as SettingsScope,
  sync: raw.sync as SettingsSync,
  sensitive: raw.sensitive,
  anchor: "anchor" in raw && typeof raw.anchor === "string" ? raw.anchor : `settings-${raw.id.replace(/_/g, "-")}`,
  ...("module" in raw && typeof raw.module === "string" ? { module: raw.module } : {}),
}));

export const OPTIONAL_FEATURES: readonly OptionalFeature[] = registry.optional_features.map((raw) => ({
  id: raw.id as OptionalFeatureId,
  defaultEnabled: raw.default_enabled,
  scope: raw.scope as SettingsScope,
  sync: raw.sync as SettingsSync,
  neverDisables: raw.never_disables,
  sidebar: raw.sidebar as OptionalFeature["sidebar"],
  label: raw.label as Localized,
  description: raw.description as Localized,
}));

export const AI_CONNECTION_GROUPS: readonly AiConnectionGroup[] = registry.ai_connection_groups.map((raw) => ({
  id: raw.id as AiConnectionGroup["id"], families: raw.families, label: raw.label as Localized,
}));

const LEGACY = registry.legacy_anchors as Record<string, LegacyTarget>;

export const isSettingsCategory = (value: unknown): value is SettingsCategoryId =>
  typeof value === "string" && SETTINGS_CATEGORIES.some((category) => category.id === value);

/** A category id, or the default tab for anything else (unknown, missing, a retired area name). */
export function settingsCategory(value: unknown): SettingsCategoryId {
  return isSettingsCategory(value) ? value : DEFAULT_SETTINGS_CATEGORY;
}

/** The section ids of one tab on one surface, in registry order. */
export function sectionsFor(category: SettingsCategoryId, surface: Surface): string[] {
  return SETTINGS_SECTION_DEFINITIONS.filter((section) => section.category === category && section.surfaces.includes(surface)).map((section) => section.id);
}

export function sectionDefinition(id: string): SettingsSectionDefinition | undefined {
  return SETTINGS_SECTION_DEFINITIONS.find((section) => section.id === id);
}

/** Where an anchor used before the seven tabs now lives (null when it is not a Settings anchor). */
export function legacyTarget(anchor: string): LegacyTarget | null {
  return LEGACY[anchor.replace(/^#/, "")] ?? null;
}

export function optionalFeature(id: OptionalFeatureId): OptionalFeature {
  const feature = OPTIONAL_FEATURES.find((entry) => entry.id === id);
  if (!feature) throw new Error(`unknown optional feature ${id}`);
  return feature;
}

/** Which AI connection group a provider family belongs to. */
export function aiConnectionGroupFor(family: string): AiConnectionGroup["id"] | null {
  return AI_CONNECTION_GROUPS.find((group) => group.families.includes(family))?.id ?? null;
}

export function localized(text: Localized, locale: string): string {
  return (text as Record<string, string>)[locale] ?? text.en;
}
