import { useI18n } from "../i18n";
import { websiteUrl } from "../services/account";
import { openExternal } from "../services/session";

export function AiAccountsSection() {
  const { m, locale } = useI18n();
  const { title, intro, manage } = m.settingsHub.ai;

  return (
    <section className="bw-panel" aria-labelledby="ai-accounts-heading">
      <h2 id="ai-accounts-heading">{title}</h2>
      <p className="bw-caption">{intro}</p>
      <button type="button" className="bw-link-button"
        onClick={() => openExternal(websiteUrl("/app/settings", locale) + "#settings-ai-accounts")}>
        {manage} <span aria-hidden="true">↗</span>
      </button>
    </section>
  );
}
