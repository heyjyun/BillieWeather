// Settings › Connected AI Accounts in the apps: the same providers and statuses as the website,
// read-only. Managing connections (and typing any AI key) happens on the website only.
import { useEffect, useState } from "react";
import { useAccount } from "../hooks/useAccount";
import { useI18n } from "../i18n";
import { fetchAiStatus, type AiStatus } from "../services/aiStatus";
import { openExternal } from "../services/session";
import { websiteUrl } from "../services/account";

export function AiAccountsSection({ load = fetchAiStatus }: { load?: typeof fetchAiStatus }) {
  const { m, locale } = useI18n();
  const x = m.settingsHub.ai;
  const { getToken, offline } = useAccount();
  const [status, setStatus] = useState<AiStatus | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    // No token (signed out, offline, or a host without one) means no request at all.
    void load(offline || typeof getToken !== "function" ? null : getToken()).then((result) => { if (!cancelled) setStatus(result); });
    return () => { cancelled = true; };
  }, [getToken, offline, load]);

  return (
    <section className="bw-panel" id="settings-ai-accounts" aria-labelledby="settings-ai-accounts-heading" data-ai-accounts>
      <h2 id="settings-ai-accounts-heading">{x.title}</h2>
      <p className="bw-caption">{x.intro}</p>
      {status === null && <p className="bw-caption" data-ai-offline>{x.offline}</p>}
      {status && (
        <>
          <ul className="bw-settings-capabilities" data-ai-providers>
            <li data-ai-provider="billieweather">
              <span><strong>{x.managed}</strong> · {status.managed.configured ? x.ready : x.notConfigured} · {x.plan.replace("{plan}", status.managed.plan_name)}</span>
            </li>
            {status.providers.filter((provider) => provider.key !== "billieweather").map((provider) => (
              <li key={provider.key} data-ai-provider={provider.key}>
                <span><strong>{provider.name}</strong>{provider.availability === "unavailable" || !provider.connectable ? ` · ${x.unavailable}` : provider.availability === "experimental" ? ` · ${x.experimental}` : ""}</span>
              </li>
            ))}
          </ul>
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
      <button type="button" className="bw-link-button" onClick={() => openExternal(websiteUrl("/app/settings", locale) + "#settings-ai-accounts")}>{x.manage} ↗</button>
    </section>
  );
}
