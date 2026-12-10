// Pieces shared by the Dev app's AI Connections page and the device route of AI Insight.
// DEVELOPER ONLY: reached only through modules loaded dynamically behind DEVELOPER_AI.
import { localToday, resolvePeriod } from "@billie/finance-core";
import { useEffect, useMemo, useState } from "react";
import "./aiConnections.css";
import type { AiConnectionState, AiErrorCode, AiModel, AiProviderId } from "../../services/ai/contract";
import { sensitive } from "../../services/ai/sensitive";
import { AiProviderError } from "../../services/ai/contract";
import { buildFinancialSummary, formatMinor, summaryText, type BudgetUse } from "../../services/ai/context";
import { PROVIDER_INFO } from "../../services/ai/registry";
import { readDeviceRoute, saveDeviceRoute, subscribeRoute, assignment, FEATURES, conversationTasks, isResearchTask, compatible, type Scope, type Feature, type StoredRoute } from "../../services/ai/router";
import { countedCurrencyLookup, localSources } from "../../overview/local";
import { useAccount } from "../../hooks/useAccount";
import { useFinance } from "../../hooks/useFinance";
import { categoryLabel, useI18n } from "../../i18n";
import { fill, useAiDevCopy, type AiDevMessages } from "../../i18n/aiDev";

/** The key the device route is stored under: the signed-in account. */
export function useRouteAccount(): string | null {
  const { account } = useAccount();
  return account ? account.ownerId ?? `email:${account.email.trim().toLowerCase()}` : null;
}

export function useDeviceRoute(accountId: string | null, feature: Feature = "insight"): StoredRoute | null {
  const [, refresh] = useState(0);
  useEffect(() => subscribeRoute(() => refresh(value => value + 1)), []);
  return readDeviceRoute(accountId, feature);
}

/** The minimized summary of the open book, as text: exactly what a device provider receives. */
export function useFinancialSummary(scope: Scope = "insight", today = localToday()): string {
  const { m } = useI18n();
  const finance = useFinance();
  const { transactions, accounts, statements, currency, store } = finance;
  const [projection, setProjection] = useState<{ store: typeof store; text: string } | null>(null);
  useEffect(() => {
    if (scope !== "forecast") return;
    let live = true;
    const code = currency || "USD";
    const record = (text: string) => {
      if (live) setProjection(previous => previous?.store === store && previous.text === text ? previous : { store, text });
    };
    const source = localSources(finance, { account: "", currency: code, period: resolvePeriod("all_time", { today }) }, today, label => label);
    source.forecast().then(points => {
      if (!live) return;
      const milestones = [0, 30, 90].flatMap(i => points[i] ? [`${points[i].date}: ${formatMinor(points[i].balance)} ${code}`] : []);
      record(milestones.length ? "Device estimate of cash flow from this local book (recent average plus scheduled income, bills and loan payments; not the website's forecast model): " + milestones.join(", ") : "Local forecast unavailable.");
    }, () => record("Local forecast unavailable."));
    return () => { live = false; };
  }, [scope, accounts, transactions, statements, currency, store, today]);
  const [budgets, setBudgets] = useState<{ store: typeof store; values: BudgetUse[] } | null>(null);
  useEffect(() => {
    let live = true;
    const ledger = (store as { ledger?: { budgets?: () => Promise<{ category: string | null; period: string; status: { limitMinor: number; spentMinor: number } }[]> } } | undefined)?.ledger;
    if (ledger?.budgets) {
      ledger.budgets().then((rows) => { if (live) setBudgets({ store, values: rows.map((row) => ({ category: row.category, period: row.period, limitMinor: row.status.limitMinor, spentMinor: row.status.spentMinor })) }); }, () => undefined);
    }
    return () => { live = false; };
  }, [store, transactions]);
  return useMemo(() => {
    const base = currency ?? accounts.find((row) => row.currency)?.currency ?? "USD";
    const currencyOf = countedCurrencyLookup(accounts, statements, base);
    const text = summaryText(buildFinancialSummary({ transactions, currency: base, today, currencyOf, budgets: budgets?.store === store ? budgets?.values : undefined, label: (name) => categoryLabel(m, name) }));
    return scope === "forecast" ? text + "\n" + (projection?.store === store ? projection?.text : "Local forecast unavailable.") : text;
  }, [scope, projection, store, transactions, accounts, statements, currency, budgets, today, m]);
}

/** Refusals that carry a specific reason in `detail` (client and native use the same values). */
const DETAIL_MESSAGES = { sensitive_content: "sensitive_content", config_changed: "config_changed" } as const;
type DetailKey = keyof typeof DETAIL_MESSAGES;
const detailKey = (detail?: string): DetailKey | null => (detail && detail in DETAIL_MESSAGES ? detail as DetailKey : null);

export function errorText(x: AiDevMessages, error: unknown): string {
  const code: AiErrorCode = error instanceof AiProviderError ? error.code : "unknown";
  const special = error instanceof AiProviderError ? detailKey(error.detail) : null;
  if (special) return x.refusals[special];
  return x.errors[code] ?? x.errors.unknown;
}

export function ErrorDetail({ code, detail }: { code?: AiErrorCode; detail?: string }) {
  const x = useAiDevCopy();
  if (!code && !detail) return null;
  const visibleCode = code && Object.hasOwn(x.errors, code) ? code : "unknown";
  const visibleDetail = detail && !sensitive(detail) ? detail.slice(0, 200) : undefined;
  return (
    <p className="bw-caption" role="alert" data-ai-error={visibleCode}>
      {detailKey(detail) ? x.refusals[detailKey(detail)!] : <>
        {code && <>{x.errors[visibleCode]} {fill(x.common.code, { code: visibleCode })}</>}
        {visibleDetail && <> · {fill(x.common.detail, { detail: visibleDetail })}</>}
      </>}
    </p>
  );
}

export function StateBadge({ state }: { state: AiConnectionState }) {
  const x = useAiDevCopy();
  return <span className={`bw-ai-state is-${state}`} data-ai-state={state}>{x.states[state]}</span>;
}

/** Who receives the prompt, as shown in the consent sentence. */
export function recipientFor(id: AiProviderId, endpoint?: string): string {
  const meta = PROVIDER_INFO[id];
  if (meta.destination !== "custom" && meta.destination !== "gateway") return meta.recipient;
  let host = "";
  try { host = endpoint ? new URL(endpoint).host : ""; } catch { host = ""; }
  return host ? `${meta.name} (${host})` : meta.name;
}

/** Collapsible preview of exactly what will be sent. */
export function SummaryPreview({ text }: { text: string }) {
  const x = useAiDevCopy();
  return (
    <details className="bw-ai-preview" data-ai-preview>
      <summary>{x.consent.preview}</summary>
      <p className="bw-caption">{x.consent.previewNote}</p>
      <pre>{text}</pre>
    </details>
  );
}

export interface Tested { state: AiConnectionState; verifiedAt?: string }

/**
 * "Use for AI Insight": offered only after a successful real test. Saving needs explicit consent that
 * names the data destination; router.saveDeviceRoute refuses anything else.
 */
/**
 * `endpoint` and `configRevision` must be the provider's SAVED configuration as the native layer reported
 * it: the consent sentence names that endpoint and the route binds to both.
 */
export function UseForInsight({ id, model, tested, endpoint, configRevision }: { id: AiProviderId; model: string; tested: Tested; endpoint?: string; configRevision?: string }) {
  const x = useAiDevCopy();
  const accountId = useRouteAccount();
  const [scope, setScope] = useState<Scope>(compatible(id, "insight") ? "insight" : "evaluation");
  const [, refresh] = useState(0);
  useEffect(() => subscribeRoute(() => refresh(v => v + 1)), []);
  const assigned = accountId && assignment(accountId, scope);
  const selected = typeof assigned === "object" ? assigned : null;
  const summary = useFinancialSummary(scope);
  const [open, setOpen] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const meta = PROVIDER_INFO[id];
  const needsEndpoint = meta.destination === "custom" || meta.destination === "gateway";
  const ready = (id !== "chatgpt" || Boolean(configRevision)) && tested.state === "connected" && Boolean(tested.verifiedAt) && Boolean(model) && (!needsEndpoint || Boolean(endpoint));
  if (!ready || !accountId) return null;
  const conversational = (conversationTasks as readonly string[]).includes(scope);
  const sentence = !conversational ? `Destination · ${recipientFor(id, endpoint)} (${model})` : meta.destination === "on_device" ? fill(x.consent.device, { provider: meta.name }) : fill(x.consent.cloud, { destination: recipientFor(id, endpoint) });
  function confirm() {
    try {
      saveDeviceRoute(accountId!, { provider: id, model, tested, endpoint, configRevision, consent: { accepted: agreed, destination: meta.destination } }, new Date(), scope);
      setOpen(false); setAgreed(false); setError(null);
    } catch (failure) {
      setError(errorText(x, failure));
    }
  }
  if (!open) {
    const active = selected?.provider === id && selected.model === model && selected.configRevision === configRevision && selected.endpoint === endpoint;
    return <>
      {active && <small data-ai-route-active={id}>{scope === "insight" ? x.common.inUse : `Assigned · ${scope === "global" ? "Global developer default" : FEATURES[scope]}`}</small>}
      <button type="button" className="bw-button bw-button-outline bw-button-small" data-ai-use={id} onClick={() => setOpen(true)}>{x.common.useForInsight}</button>
    </>;
  }
  return (
    <div className="bw-ai-consent" role="group" aria-labelledby={`ai-consent-${id}`} data-ai-consent={id}>
      <h4 id={`ai-consent-${id}`}>{fill(x.consent.title, { provider: meta.name })}</h4>
      <p data-ai-consent-sentence>{sentence}</p>
      <label>Assignment
        <select value={scope} onChange={event => { setScope(event.target.value as Scope); setAgreed(false); }}>
          {(["global", ...Object.keys(FEATURES)] as Scope[]).filter(item => compatible(id, item)).map(item =>
            <option key={item} value={item}>{item === "global" ? "Global developer default" : FEATURES[item]}</option>)}
        </select>
      </label>
      <p className="bw-caption">{isResearchTask(scope) ? "Only the built-in synthetic research fixture is sent." : scope === "classification"
        ? "Sends cleaned merchant descriptions, directions and category names after batch confirmation." : scope === "global"
        ? "Applies to eligible features without their own selection. Each operation uses its displayed input scope." :
        "The selected feature sends the data displayed in its request preview."}</p>
      {(["global", ...conversationTasks] as readonly string[]).includes(scope) && <SummaryPreview text={summary} />}
      <label><input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} /> {x.consent.agree}</label>
      <div className="bw-db-actions">
        <button type="button" className="bw-button bw-button-small" disabled={!agreed} onClick={confirm}>{fill(x.consent.confirm, { provider: meta.name })}</button>
        <button type="button" className="bw-link-button" onClick={() => { setOpen(false); setAgreed(false); }}>{x.consent.cancel}</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

/** Model picker (from the provider's own list) and a real test. */
export function ModelPicker({ id, models, value, onChange, disabled }: { id: string; models: AiModel[]; value: string; onChange: (model: string) => void; disabled?: boolean }) {
  const x = useAiDevCopy();
  const personalGpt = ["chatgpt", "codex"].includes(id) || id.startsWith("openai");
  const isPreferred = (model: AiModel) => [model.id, model.displayName].some(name => name?.toLowerCase().replace(/[^a-z0-9]/g, "") === "gpt62sol");
  if (models.length === 0) return <p className="bw-caption" data-ai-no-models>{x.common.noModels}</p>;
  return (
    <label className="bw-field"><span>{x.common.model}</span>
      <select id={`ai-model-${id}`} aria-label={x.common.model} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} data-ai-models={id}>
        <option value="" disabled>{x.common.chooseModel}</option>
        {models.map((model) => <option key={model.id} value={model.id}>{model.displayName || model.id}{personalGpt && isPreferred(model) ? " (preferred)" : ""}</option>)}
      </select>
      {personalGpt && !models.some(isPreferred) && <small>GPT-6.2-Sol is unavailable in the returned model list.</small>}
    </label>
  );
}
