// Settings › Features & Sidebar: the Feature Library and the AI & automation links.
import { MODULES } from "@billie/shared-types";
import { useI18n } from "../i18n";
import { FeatureManager } from "../pages/FeatureLibrary";
import type { SectionProps } from "./registry";

export function FeatureLibrarySection({ shell }: SectionProps) {
  return <FeatureManager embedded open={shell?.openModule} />;
}

export function AutomationSection({ shell }: SectionProps) {
  const { m } = useI18n();
  if (!shell) return null;
  const features = MODULES.filter((module) => ["ai_assistant", "categories", "recurring"].includes(module.id) && module.availability.app === "available");
  return (
    <section className="bw-panel" id="settings-automation" aria-labelledby="settings-automation-heading">
      <h2 id="settings-automation-heading">{m.modules.automation}</h2>
      <ul className="bw-inline-links">
        {features.map((module) => (
          <li key={module.id}>
            <button type="button" className="bw-link-button" onClick={() => shell.openModule(module)}>{m.modules.names[module.id]}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
