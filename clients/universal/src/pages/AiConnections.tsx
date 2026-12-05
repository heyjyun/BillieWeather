// AI Connections: a developer-only page of BillieWeather Mac Dev App (docs/architecture/ai-architecture-v2.md).
// App.tsx imports this module dynamically only when DEVELOPER_AI is true, so public builds (Web, Stable,
// Windows, mobile) do not contain it. Authenticated Development operators manage the backend here.
// The device-local switch independently controls personal connections and model overrides.
import { useEffect, useMemo, useState } from "react";
import "../components/ai/aiConnections.css";
import { LearningControlCenter } from "../components/ai/LearningControlCenter";
import { FeatureRouting } from "../components/ai/FeatureRouting";
import { CredentialRegistry } from "../components/ai/CredentialRegistry";
import { IntelligenceDashboard } from "../components/ai/IntelligenceDashboard";
import { PageHeading } from "../components/common";
import { ChatgptCard } from "../components/ai/ChatgptCard";
import { CloudCard } from "../components/ai/CloudCard";
import { LocalCard } from "../components/ai/LocalCard";
import DeviceAsk from "../components/ai/DeviceAsk";
import { useDeveloperAiLedgerSwitch, useDeveloperAiSwitch } from "../components/ai/devSwitch";
import { ErrorDetail, useDeviceRoute, useRouteAccount } from "../components/ai/shared";
import { openAskBillie } from "../components/AskBilliePanel";
import { useAccount } from "../hooks/useAccount";
import { useAskBillieCopy } from "../i18n/askBillie";
import { fill, useAiDevCopy } from "../i18n/aiDev";
import { AiProviderError, type AiProviderStatus, type NativeCloudProvider, type NativeLocalProvider } from "../services/ai/contract";
import { CLOUD_API_IDS, cloudApi, LOCAL_AGENT_IDS, LOCAL_MODEL_IDS, localAi, PROVIDER_INFO, type LocalId } from "../services/ai/registry";
import { selectPolicy, resolveFeature } from "../services/ai/router";
import { serverProvider } from "../services/ai/serverProvider";

type Loaded<T> = { rows: T[] } | { error: AiProviderError } | null;
const asError = (error: unknown) => (error instanceof AiProviderError ? error : new AiProviderError("unknown"));

function BuiltinCard() {
  const x = useAiDevCopy();
  const { getToken, offline } = useAccount();
  const accountId = useRouteAccount();
  const route = useDeviceRoute(accountId);
  const token = offline ? null : getToken?.() ?? null;
  const provider = useMemo(() => serverProvider(() => token), [token]);
  const [status, setStatus] = useState<AiProviderStatus | null>(null);
  useEffect(() => {
    let live = true;
    setStatus(null);
    provider.status().then((next) => { if (live) setStatus(next); }, () => { if (live) setStatus({ id: "billieweather", state: "failed" }); });
    return () => { live = false; };
  }, [provider]);
  return (
    <section className="bw-panel" id="ai-builtin" aria-labelledby="ai-builtin-heading" data-ai-section="builtin">
      <h2 id="ai-builtin-heading">{x.builtin.title}</h2>
      <article className="bw-ai-card" data-ai-provider="billieweather">
        <header className="bw-ai-card-head"><h4>{x.builtin.name}</h4></header>
        <p className="bw-caption">{x.builtin.body}</p>
        <p className="bw-caption" data-ai-builtin-state={status?.state ?? "checking"}>
          {!token ? x.builtin.offline : !status ? x.builtin.checking : status.state === "connected" ? x.builtin.ready : x.builtin.notReady}
          {status?.detail && ` · ${fill(x.builtin.plan, { plan: status.detail })}`}
        </p>
      </article>
      <p data-ai-current-route={route ? route.provider : "billieweather"}>
        <strong>{route ? fill(x.builtin.usesDevice, { provider: PROVIDER_INFO[route.provider].name, model: route.model }) : resolveFeature(accountId, "insight") === "disabled" ? "AI Insight is disabled." : x.builtin.usesBuiltin}</strong>
      </p>
      {route && accountId && <button type="button" className="bw-button bw-button-outline bw-button-small" onClick={() => selectPolicy(accountId, "insight", "managed")}>{x.builtin.useBuiltin}</button>}
    </section>
  );
}

function Section({ id, children }: { id: "accounts" | "local_agents" | "local_models" | "cloud_apis" | "advanced"; children: React.ReactNode }) {
  const x = useAiDevCopy();
  return (
    <section className="bw-panel" id={`ai-section-${id}`} aria-labelledby={`ai-section-${id}-heading`} data-ai-section={id}>
      <h2 id={`ai-section-${id}-heading`}>{x.sections[id]}</h2>
      <p className="bw-caption">{x.sectionIntro[id]}</p>
      <div className="bw-ai-cards">{children}</div>
    </section>
  );
}

const missingLocal = (id: LocalId): NativeLocalProvider => ({ id, installed: false, execution: "unavailable", state: "not_installed" });

export function AiConnections({ openSettings }: { openSettings: (category: "features" | "privacy") => void }) {
  const x = useAiDevCopy();
  const [on] = useDeveloperAiSwitch();
  const { account, offline, getToken } = useAccount();
  const operator = account?.developmentOperator && !offline;
  const isAdmin = Boolean(operator);
  const token = operator ? getToken() : null;
  const [local, setLocal] = useState<Loaded<NativeLocalProvider>>(null);
  const [cloud, setCloud] = useState<Loaded<NativeCloudProvider>>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!on) return;
    let live = true;
    setLocal(null); setCloud(null);
    localAi.detect().then((rows) => { if (live) setLocal({ rows }); }, (error) => { if (live) setLocal({ error: asError(error) }); });
    cloudApi.list().then((rows) => { if (live) setCloud({ rows }); }, (error) => { if (live) setCloud({ error: asError(error) }); });
    return () => { live = false; };
  }, [on, round]);

  const localRow = (id: LocalId) => (local && "rows" in local ? local.rows.find((row) => row.id === id) ?? missingLocal(id) : null);
  const localCards = (ids: readonly LocalId[]) => {
    if (!local) return <p className="bw-caption">{x.common.loading}</p>;
    if ("error" in local) return <ErrorDetail code={local.error.code} detail={local.error.detail} />;
    return ids.map((id) => <LocalCard key={`${id}-${round}`} row={localRow(id)!} />);
  };

  return (
    <div data-ai-connections-page>
      <PageHeading eyebrow={x.page.eyebrow} title={x.nav} />
      <p className="bw-message" data-developer-only><strong>{x.badge}</strong></p>
      {token && <>
        <CredentialRegistry showMacKeychain={on} />
        <LearningControlCenter key={token} token={token} />
        <IntelligenceDashboard />
      </>}
      {on ? <>
        <p className="bw-caption">{x.page.intro}</p>
        <button type="button" className="bw-link-button" onClick={() => setRound((value) => value + 1)}>{x.local.detect}</button>

        <BuiltinCard />
        <FeatureRouting />

        <Section id="accounts">
          <ChatgptCard />
          <article className="bw-ai-card" data-ai-provider="claude_ai" aria-labelledby="ai-claude_ai-name">
            <header className="bw-ai-card-head"><h4 id="ai-claude_ai-name">{x.claudeAi.name}</h4></header>
            <p className="bw-caption">{x.claudeAi.body}</p>
            <p className="bw-caption">{x.claudeAi.separate}</p>
          </article>
        </Section>

        <Section id="local_agents">{localCards(LOCAL_AGENT_IDS)}</Section>
        <Section id="local_models">{localCards(LOCAL_MODEL_IDS)}</Section>

        <Section id="cloud_apis">
          {!cloud ? <p className="bw-caption">{x.common.loading}</p>
            : "error" in cloud ? <ErrorDetail code={cloud.error.code} detail={cloud.error.detail} />
            : CLOUD_API_IDS.map((id) => <CloudCard key={`${id}-${round}`} row={cloud.rows.find((row) => row.id === id) ?? { id, hasKey: false, state: "not_connected" }} />)}
        </Section>

        <Section id="advanced">
          <details data-ai-advanced>
            <summary>{x.advanced.show}</summary>
            <p className="bw-caption">{x.advanced.openclaw}</p>
            {localCards(["openclaw"])}
          </details>
        </Section>

        {isAdmin && <LedgerAccessSection isAdmin={isAdmin} />}
      </> : <section className="bw-panel bw-module-disabled" id="ai-connections-off" aria-labelledby="ai-connections-off-heading">
        <h2 id="ai-connections-off-heading">{x.page.offTitle}</h2>
        <p className="bw-caption">{x.page.offBody}</p>
        <button type="button" className="bw-button bw-button-dark" onClick={() => openSettings("features")}>{x.page.turnOn}</button>
      </section>}
    </div>
  );
}

/** AI Insight 2.0 §5: the three-condition gate (Development.app via this module's own dynamic-import
 * boundary + DEVELOPER_AI, Development operator via `isAdmin`, and this dedicated switch) for the
 * local-device "ask about your ledger" conversation that used to live, unrestricted beyond
 * DEVELOPER_AI, on the AI Insight page. Renders nothing (not even the switch) for a non-admin — the
 * caller only mounts this component at all when `isAdmin` is true, and the switch itself refuses to
 * turn on for anyone else regardless. */
function LedgerAccessSection({ isAdmin }: { isAdmin: boolean }) {
  const x = useAiDevCopy();
  const accountId = useRouteAccount();
  const [ledgerOn, setLedgerOn] = useDeveloperAiLedgerSwitch(isAdmin, accountId);
  return (
    <section className="bw-panel" id="ai-section-ledger" aria-labelledby="ai-section-ledger-heading" data-ai-section="ledger">
      <h2 id="ai-section-ledger-heading">{x.ledger.title}</h2>
      <p className="bw-caption">{x.ledger.body}</p>
      <ul className="bw-settings-capabilities">
        <li data-enabled={ledgerOn}>
          <div>
            <strong id="ledger-switch-name">{x.ledger.title}</strong>
            <p className="bw-caption" id="ledger-switch-desc">{x.ledger.adminOnly}</p>
          </div>
          <button type="button" className={`bw-switch${ledgerOn ? " is-on" : ""}`} role="switch" aria-checked={ledgerOn}
            aria-labelledby="ledger-switch-name" aria-describedby="ledger-switch-desc" onClick={() => setLedgerOn(!ledgerOn)}>
            <span className="bw-switch-track" aria-hidden="true"><span className="bw-switch-thumb" /></span>
          </button>
        </li>
      </ul>
      {ledgerOn && <div data-ai-ledger-chat>
        <h3>{x.ledger.chatTitle}</h3>
        <DeviceAsk server={<LedgerServerFallback />} requireAdmin isAdmin={isAdmin} />
      </div>}
    </section>
  );
}

function LedgerServerFallback() {
  const { offline, getToken } = useAccount();
  const t = useAskBillieCopy();
  const online = !offline && Boolean(getToken?.());
  return online
    ? <button type="button" className="bw-button bw-button-outline" onClick={openAskBillie}>{t.launcher}</button>
    : <p className="bw-caption">{t.offline}</p>;
}
