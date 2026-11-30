// AI Connections: an optional feature (Settings › Features & Sidebar), its own page and sidebar entry
// while it is on. While it is off this page shows only how to turn it on, whatever opened it (a stale
// link, history, a command), and lists nothing. The server refuses own connections either way.
import { localized, optionalFeature, SETTINGS_TAGLINE } from "@billie/shared-types";
import { PageHeading } from "../components/common";
import { useAiFeature } from "../hooks/useAiFeature";
import { useI18n } from "../i18n";
import { AiAccountsSection } from "../settings/aiSection";

export function AiConnections({ openSettings }: { openSettings: (category: "features" | "privacy") => void }) {
  const { m, locale } = useI18n();
  const c = m.settingsHub.center.aiPage;
  const ai = useAiFeature();
  const title = localized(optionalFeature("ai_connections").label, locale);
  if (!ai.enabled) {
    return (
      <section className="bw-panel bw-module-disabled" id="ai-connections-off" aria-labelledby="ai-connections-off-heading">
        <h1 id="ai-connections-off-heading">{c.offTitle}</h1>
        <p className="bw-caption">{c.offBody}</p>
        <button type="button" className="bw-button bw-button-dark" onClick={() => openSettings("features")}>{c.turnOn}</button>
      </section>
    );
  }
  return (
    <>
      <PageHeading eyebrow={localized(SETTINGS_TAGLINE, locale)} title={title} />
      <p className="bw-caption">{c.intro}</p>
      <div className="bw-settings-panel" data-ai-connections-page>
        <AiAccountsSection />
        <p className="bw-caption"><button type="button" className="bw-link-button" onClick={() => openSettings("privacy")}>{c.privacy}</button></p>
      </div>
    </>
  );
}
