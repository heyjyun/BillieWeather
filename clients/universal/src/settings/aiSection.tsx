// AI Connections in the apps (pages/AiConnections.tsx): the same providers and statuses as the website,
// in the registry's groups (official hosted AI, local CLI agents, local models, cloud API providers),
// read-only. Managing connections (and typing any AI key) happens on the website only; local models are
// reached from the computer that runs the website, never from this device.
import { AI_CONNECTION_GROUPS, localized } from "@billie/shared-types";
import { useI18n } from "../i18n";
import { fetchAiStatus } from "../services/aiStatus";
import { openExternal } from "../services/session";
import { websiteUrl } from "../services/account";
import { useAiStatus } from "./centerSections";

export function AiAccountsSection({ load = fetchAiStatus }: { load?: typeof fetchAiStatus }) {
  const { m, locale } = useI18n();
  const x = m.settingsHub.ai;
  const c = m.settingsHub.center.aiPage;
  const status = useAiStatus(load);

  return (
    <section className="bw-panel" id="settings-ai-accounts" aria-labelledby="settings-ai-accounts-heading" data-ai-accounts>
      <h2 id="settings-ai-accounts-heading">{x.title}</h2>
      <p className="bw-caption">{x.intro}</p>
      {status === null && <p className="bw-caption" data-ai-offline>{x.offline}</p>}
      {status && (
        <>
          {AI_CONNECTION_GROUPS.map((group) => {
            const providers = status.providers.filter((provider) => group.id === "official" ? provider.key === "billieweather" : provider.key !== "billieweather" && group.families.includes(provider.family));
            return (
              <div className="bw-ai-group" key={group.id} data-ai-group={group.id}>
                <h3>{localized(group.label, locale)}</h3>
                <ul className="bw-settings-capabilities" data-ai-providers>
                  {group.id === "official" && (
                    <li data-ai-provider="billieweather">
                      <span><strong>{x.managed}</strong> · {status.managed.configured ? x.ready : x.notConfigured} · {x.plan.replace("{plan}", status.managed.plan_name)}</span>
                    </li>
                  )}
                  {group.id !== "official" && providers.map((provider) => (
                    <li key={provider.key} data-ai-provider={provider.key}>
                      <span><strong>{provider.name}</strong>{provider.availability === "unavailable" || !provider.connectable ? ` · ${x.unavailable}` : provider.availability === "experimental" ? ` · ${x.experimental}` : ""}</span>
                    </li>
                  ))}
                </ul>
                {group.id === "local_agents" && <p className="bw-caption">{c.cliNote}</p>}
                {group.id === "local_models" && <p className="bw-caption">{c.localNote}</p>}
              </div>
            );
          })}
          {status.connections.length === 0 ? <p className="bw-caption">{x.none}</p> : (
            <ul className="bw-settings-capabilities" data-ai-connections>
              {status.connections.map((connection) => (
                <li key={connection.id} data-ai-connection={connection.id}><span><strong>{connection.name}</strong> · {x.status[connection.status]}{connection.model ? ` · ${connection.model}` : ""}</span></li>
              ))}
            </ul>
          )}
          <p className="bw-caption">{x.usage.replace("{requests}", String(status.usage.requests)).replace("{tokens}", String(status.usage.tokens))}</p>
          {status.preferences.local_only && <p className="bw-caption" data-ai-local-only>{x.localOnly}</p>}
        </>
      )}
      <button type="button" className="bw-link-button" onClick={() => openExternal(websiteUrl("/app/ai-connections", locale) + "#settings-ai-accounts")}>{c.manage} <span aria-hidden="true">↗</span></button>
    </section>
  );
}
