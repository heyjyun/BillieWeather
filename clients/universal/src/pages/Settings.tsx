// Settings: BillieWeather's configuration centre. Seven tabs from the shared registry
// (packages/shared-types/schema/settings-registry.json), in the same order and with the same names as
// the website; only the selected tab's sections are shown (settings/registry.tsx). A tab is a place in
// the app's history (go("settings", tab)), so Back and Forward move between tabs, and a
// #/settings/<tab> link opens one. Settings is always in the sidebar.
import { localized, SETTINGS_CATEGORIES, SETTINGS_TAGLINE, SETTINGS_TITLE, type ModuleDefinition, type SettingsCategoryId } from "@billie/shared-types";
import { Fragment, useRef, useState, type KeyboardEvent } from "react";
import { PageHeading } from "../components/common";
import { useI18n } from "../i18n";
import { categoryForPart, tabId, visibleSections, type Go, type SettingsShell } from "../settings/registry";

export function Settings({ go, openModule, focus }: { go?: Go; openModule?: (module: ModuleDefinition) => void; focus?: string | null } = {}) {
  const { m, locale } = useI18n();
  const shell: SettingsShell | null = go && openModule ? { go, openModule } : null;
  // Without the shell (tests, previews) the tab is kept here; with it, the shell's location holds it.
  const [own, setOwn] = useState<SettingsCategoryId | null>(null);
  const category = shell ? categoryForPart(focus) : own ?? categoryForPart(focus);
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});
  const select = (next: SettingsCategoryId, focusTab = false) => {
    if (shell) shell.go("settings", next);
    else setOwn(next);
    if (focusTab) tabs.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = SETTINGS_CATEGORIES.findIndex((entry) => entry.id === category);
    const last = SETTINGS_CATEGORIES.length - 1;
    const target = event.key === "ArrowRight" ? (index === last ? 0 : index + 1) : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (target === null) return;
    event.preventDefault();
    select(SETTINGS_CATEGORIES[target].id, true);
  };
  const sections = visibleSections(category, shell !== null);
  const label = localized(SETTINGS_CATEGORIES.find((entry) => entry.id === category)!.label, locale);

  return (
    <>
      <PageHeading eyebrow={localized(SETTINGS_TAGLINE, locale)} title={localized(SETTINGS_TITLE, locale)} />
      <div className="bw-tabs bw-settings-tabs" id="settings-tabs" role="tablist" aria-label={m.settingsHub.center.tabsLabel} onKeyDown={onKeyDown}>
        {SETTINGS_CATEGORIES.map((entry) => {
          const active = entry.id === category;
          return (
            <button key={entry.id} ref={(node) => { tabs.current[entry.id] = node; }} type="button" role="tab" id={tabId(entry.id)} aria-selected={active} aria-controls="settings-panel"
              tabIndex={active ? 0 : -1} className={active ? "bw-tab is-active" : "bw-tab"} data-settings-category={entry.id} onClick={() => select(entry.id)}>
              {localized(entry.label, locale)}
            </button>
          );
        })}
      </div>
      <div className="bw-settings-panel" id="settings-panel" role="tabpanel" aria-labelledby={tabId(category)} aria-label={label} data-settings-category={category}>
        {sections.map((section) => <Fragment key={section.id}>{section.render({ shell })}</Fragment>)}
      </div>
    </>
  );
}
