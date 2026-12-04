// The Settings Center in the apps. The tabs, their order and names, and which sections each tab holds
// come from the shared registry (packages/shared-types/schema/settings-registry.json), the same one the
// website renders (app/models/finance/settings_registry.rb). This file only says how the app renders
// each section id; test/settingsCenter.test.tsx checks every app section in the registry has a renderer.
//
// - `module` (from the registry) ties a section to a Feature Library module: it is listed while that
//   module can be used in the app, whether or not the module is in the sidebar.
// - `needsShell` sections link to other pages; they are left out when Settings is rendered on its own
//   (tests, previews) without the app shell's navigation.
import { isModuleEnabled, legacyTarget, sectionDefinition, sectionsFor, settingsCategory, isSettingsCategory, type ModuleDefinition, type SettingsCategoryId } from "@billie/shared-types";
import type { ReactNode } from "react";
import type { Page, TransactionIntent } from "../App";
import { DEVELOPER_AI } from "../services/ai/contract";
import { AboutSection } from "./AboutSection";
import { AccountSection, AppearanceSection, RulesSection, SessionsSection } from "./accountSections";
import { AiLanguageSection, AiPrivacySection, DataDeletionSection, InterfaceLanguageSection, OfficialAiSection, ReportLanguageSection } from "./centerSections";
import { CurrencySection } from "./CurrencySection";
import { DataSection, DatabaseSection, SyncSection } from "./dataSections";
import { AccountCategoriesSection } from "./AccountCategoriesSection";
import { AccountTagsSection } from "./AccountTagsSection";
import { DeveloperAiSettings, FeatureLibrarySection } from "./featureSections";
import { FinancialInstitutionsSection } from "./FinancialInstitutionsSection";
import { MarketDataSection } from "./MarketDataSection";
import { PlanCreditsSection } from "./PlanCreditsSection";
import { SidebarCustomizationSection } from "./SidebarCustomization";

export type Go = (page: Page, part?: string | null, filter?: undefined, intent?: TransactionIntent) => void;

export interface SettingsShell {
  go: Go;
  openModule: (module: ModuleDefinition) => void;
}

export interface SectionProps {
  /** The app shell's navigation; absent when Settings is rendered on its own. */
  shell: SettingsShell | null;
}

export interface SectionRenderer {
  needsShell?: boolean;
  render: (props: SectionProps) => ReactNode;
}

/** How the app renders each section id of the shared registry (surface "app"). */
export const SECTION_RENDERERS: Readonly<Record<string, SectionRenderer>> = {
  feature_library: { render: (props) => <FeatureLibrarySection {...props} /> },
  official_ai: { render: () => <OfficialAiSection /> },
  sidebar: { render: (props) => <SidebarCustomizationSection {...props} /> },
  rules: { render: (props) => <RulesSection {...props} /> },
  currency: { needsShell: true, render: () => <CurrencySection /> },
  appearance: { render: () => <AppearanceSection /> },
  profile: { render: () => <AccountSection /> },
  sessions: { render: () => <SessionsSection /> },
  about: { render: () => <AboutSection /> },
  data_tools: { needsShell: true, render: (props) => <DataSection {...props} /> },
  sync_backup: { render: (props) => <SyncSection {...props} /> },
  database: { render: (props) => <DatabaseSection {...props} /> },
  ai_privacy: { render: () => <AiPrivacySection /> },
  data_deletion: { render: () => <DataDeletionSection /> },
  interface_language: { render: () => <InterfaceLanguageSection /> },
  ai_language: { render: () => <AiLanguageSection /> },
  report_language: { render: () => <ReportLanguageSection /> },
  market_data: { render: () => <MarketDataSection /> },
  account_tags: { render: () => <AccountTagsSection /> },
  financial_institutions: { render: () => <FinancialInstitutionsSection /> },
  account_categories: { render: () => <AccountCategoriesSection /> },
};

/** Section ids the app still renders (as nothing) while the shared registry lists them. */
export const RETIRED_SECTIONS: readonly string[] = [];

/** BillieWeather Mac Dev App only, not in the shared registry: shown at the end of Features & Sidebar. */
export const DEVELOPER_SECTION = { id: "developer_ai", category: "features" as SettingsCategoryId, render: (props: SectionProps) => <DeveloperAiSettings {...props} /> };

/** Plan & Credits, at the end of Account Settings. Not in the shared registry (owned by another session);
 *  it renders nothing unless the server has Billie Credits turned on. */
export const PLAN_CREDITS_SECTION = { id: "plan_credits", category: "account" as SettingsCategoryId, render: () => <PlanCreditsSection /> };

export interface VisibleSection { id: string; render: SectionRenderer["render"] }

/** The sections of one tab in registry order, without those that need the shell when there is none. */
export function visibleSections(category: SettingsCategoryId, hasShell: boolean): VisibleSection[] {
  const sections = sectionsFor(category, "app").flatMap((id) => {
    const renderer = SECTION_RENDERERS[id];
    const module = sectionDefinition(id)?.module;
    if (!renderer || RETIRED_SECTIONS.includes(id) || (renderer.needsShell && !hasShell) || (module && !isModuleEnabled(module, "app"))) return [];
    return [{ id, render: renderer.render }];
  });
  if (category === PLAN_CREDITS_SECTION.category) sections.push({ id: PLAN_CREDITS_SECTION.id, render: PLAN_CREDITS_SECTION.render });
  if (DEVELOPER_AI && category === DEVELOPER_SECTION.category) sections.push({ id: DEVELOPER_SECTION.id, render: DEVELOPER_SECTION.render });
  return sections;
}

// Settings parts used before the seven tabs (the old areas), so existing go("settings", part) calls still land well.
const LEGACY_AREAS: Record<string, SettingsCategoryId> = {
  ai: "features", modules: "features", rules: "transactions", database: "data", sync: "data",
};

/** The tab a Settings `part` opens: a tab id, a retired area name or an old section anchor. */
export function categoryForPart(part: string | null | undefined): SettingsCategoryId {
  if (!part) return settingsCategory(null);
  if (isSettingsCategory(part)) return part;
  if (LEGACY_AREAS[part]) return LEGACY_AREAS[part];
  const target = legacyTarget(part);
  if (target && "category" in target) return target.category;
  return settingsCategory(null);
}

export const tabId = (category: SettingsCategoryId) => `settings-tab-${category}`;
