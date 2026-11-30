// The Settings Center registry contract on the app side (packages/shared-types/src/settings.ts). The
// website replays the same cases (test/models/finance/settings_registry_test.rb).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  aiConnectionGroupFor, DEFAULT_SETTINGS_CATEGORY, legacyTarget, localized, optionalFeature, sectionDefinition, sectionsFor, SETTINGS_CATEGORIES,
  SETTINGS_SECTION_DEFINITIONS, SETTINGS_TAGLINE, SETTINGS_TITLE, settingsCategory, type SettingsCategoryId, type Surface,
} from "@billie/shared-types";
import { LOCALES } from "../src/i18n";

const CASES = JSON.parse(readFileSync(join(__dirname, "../../../packages/shared-types/fixtures/settings-registry-cases.json"), "utf8")) as {
  category_order: SettingsCategoryId[];
  labels: Record<string, string[]>;
  title: Record<string, string>;
  tagline: Record<string, string>;
  default_category: SettingsCategoryId;
  sections: Record<Surface, Record<SettingsCategoryId, string[]>>;
  optional_features: { ai_connections: { default_enabled: boolean; never_disables: string[]; destination: Record<Surface, string> } };
  scopes: Record<string, string>;
  legacy: Record<string, unknown>;
  ai_groups: Record<string, string>;
};

describe("settings registry", () => {
  it("has seven permanent tabs in the approved order and names", () => {
    expect(SETTINGS_CATEGORIES.map((category) => category.id)).toEqual(CASES.category_order);
    for (const [locale, labels] of Object.entries(CASES.labels)) {
      expect(SETTINGS_CATEGORIES.map((category) => localized(category.label, locale))).toEqual(labels);
    }
    for (const [locale, title] of Object.entries(CASES.title)) expect(localized(SETTINGS_TITLE, locale)).toBe(title);
    for (const [locale, tagline] of Object.entries(CASES.tagline)) expect(localized(SETTINGS_TAGLINE, locale)).toBe(tagline);
    expect(DEFAULT_SETTINGS_CATEGORY).toBe(CASES.default_category);
    expect(settingsCategory("ai")).toBe("features");
    expect(settingsCategory("language")).toBe("language");
  });

  it("translates every tab into every app language", () => {
    for (const category of SETTINGS_CATEGORIES) for (const locale of LOCALES) expect(category.label[locale], `${category.id} ${locale}`).toBeTruthy();
    const feature = optionalFeature("ai_connections");
    for (const locale of LOCALES) {
      expect(feature.label[locale]).toBeTruthy();
      expect(feature.description[locale]).toBeTruthy();
      expect(SETTINGS_TITLE[locale]).toBeTruthy();
    }
  });

  it("places each section in the expected tab on each surface", () => {
    for (const [surface, categories] of Object.entries(CASES.sections) as Array<[Surface, Record<SettingsCategoryId, string[]>]>) {
      for (const [category, ids] of Object.entries(categories) as Array<[SettingsCategoryId, string[]]>) {
        expect(sectionsFor(category, surface), `${surface} ${category}`).toEqual(ids);
      }
    }
    const ids = SETTINGS_SECTION_DEFINITIONS.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps Language out of Appearance and AI Connections out of the tabs", () => {
    expect(sectionsFor("appearance", "app")).not.toContain("interface_language");
    expect(SETTINGS_CATEGORIES.map((category) => category.id)).not.toContain("ai_connections");
    const feature = optionalFeature("ai_connections");
    expect(feature.defaultEnabled).toBe(CASES.optional_features.ai_connections.default_enabled);
    expect(feature.neverDisables).toEqual(CASES.optional_features.ai_connections.never_disables);
    expect(feature.sidebar.destination).toEqual(CASES.optional_features.ai_connections.destination);
  });

  it("scopes device settings to the device", () => {
    for (const [id, scope] of Object.entries(CASES.scopes)) expect(sectionDefinition(id)?.scope, id).toBe(scope);
  });

  it("sends every legacy Settings anchor to its new home", () => {
    for (const [anchor, target] of Object.entries(CASES.legacy)) expect(legacyTarget(anchor), anchor).toEqual(target);
    expect(legacyTarget("#settings-currency")).toEqual({ category: "transactions" });
  });

  it("groups AI providers by family", () => {
    for (const [family, group] of Object.entries(CASES.ai_groups)) expect(aiConnectionGroupFor(family)).toBe(group);
  });
});
