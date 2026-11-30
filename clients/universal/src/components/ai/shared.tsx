// Pieces shared by the Dev app's AI Connections page and the device route of AI Insight.
// DEVELOPER ONLY: reached only through modules loaded dynamically behind DEVELOPER_AI.
import { useEffect, useMemo, useState } from "react";
import "./aiConnections.css";
import type { AiConnectionState, AiErrorCode, AiModel, AiProviderId } from "../../services/ai/contract";
import { AiProviderError } from "../../services/ai/contract";
import { buildFinancialSummary, summaryText, type BudgetUse } from "../../services/ai/context";
import { PROVIDER_INFO } from "../../services/ai/registry";
import { readDeviceRoute, saveDeviceRoute, subscribeRoute, type StoredRoute } from "../../services/ai/router";
import { currencyLookup } from "../../overview/local";
import { useAccount } from "../../hooks/useAccount";
import { useFinance } from "../../hooks/useFinance";
import { categoryLabel, useI18n } from "../../i18n";
import { fill, useAiDevCopy, type AiDevMessages } from "../../i18n/aiDev";

/** The key the device route is stored under: the signed-in account. */
export function useRouteAccount(): string | null {
  const { account } = useAccount();
  return account ? account.ownerId ?? `email:${account.email.trim().toLowerCase()}` : null;
}

export function useDeviceRoute(accountId: string | null): StoredRoute | null {
  const [route, setRoute] = useState(() => readDeviceRoute(accountId));
  useEffect(() => {
    setRoute(readDeviceRoute(accountId));
    return subscribeRoute(() => setRoute(readDeviceRoute(accountId)));
  }, [accountId]);
  return route;
}

/** The minimized summary of the open book, as text: exactly what a device provider receives. */
export function useFinancialSummary(today = new Date().toISOString().slice(0, 10)): string {
  const { m } = useI18n();
  const { transactions, accounts, statements, currency, store } = useFinance();
  const [budgets, setBudgets] = useState<BudgetUse[]>([]);
  useEffect(() => {
    let live = true;
    const ledger = (store as { ledger?: { budgets?: () => Promise<{ category: string | null; period: string; status: { limitMinor: number; spentMinor: number } }[]> } } | undefined)?.ledger;
    if (ledger?.budgets) {
      ledger.budgets().then((rows) => { if (live) setBudgets(rows.map((row) => ({ category: row.category, period: row.period, limitMinor: row.status.limitMinor, spentMinor: row.status.spentMinor }))); }, () => undefined);
    }
    return () => { live = false; };
  }, [store, transactions]);
  return useMemo(() => {
    const base = currency ?? accounts.find((row) => row.currency)?.currency ?? "USD";
    const currencyOf = currencyLookup(accounts, statements, base);
    return summaryText(buildFinancialSummary({ transactions, currency: base, today, currencyOf, budgets, label: (name) => categoryLabel(m, name) }));
  }, [transactions, accounts, statements, currency, budgets, today, m]);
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
  return (
    <p className="bw-caption" role="alert" data-ai-error={code ?? "unknown"}>
      {detailKey(detail) ? x.refusals[detailKey(detail)!] : <>
        {code && <>{x.errors[code] ?? x.errors.unknown} {fill(x.common.code, { code })}</>}
        {detail && <> · {fill(x.common.detail, { detail })}</>}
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
  const route = useDeviceRoute(accountId);
  const summary = useFinancialSummary();
  const [open, setOpen] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const meta = PROVIDER_INFO[id];
  const needsEndpoint = meta.destination === "custom" || meta.destination === "gateway";
  const ready = tested.state === "connected" && Boolean(tested.verifiedAt) && Boolean(model) && (!needsEndpoint || Boolean(endpoint));
  if (!ready || !accountId) return null;
  if (route && route.provider === id && route.model === model && route.endpoint === endpoint && route.configRevision === configRevision) return <p className="bw-caption" data-ai-route-active={id}><strong>{x.common.inUse}</strong></p>;
  const sentence = meta.destination === "on_device" ? fill(x.consent.device, { provider: meta.name }) : fill(x.consent.cloud, { destination: recipientFor(id, endpoint) });
  function confirm() {
    try {
      saveDeviceRoute(accountId!, { provider: id, model, tested, endpoint, configRevision, consent: { accepted: agreed, destination: meta.destination } });
      setOpen(false); setAgreed(false); setError(null);
    } catch (failure) {
      setError(errorText(x, failure));
    }
  }
  if (!open) return <button type="button" className="bw-button bw-button-outline bw-button-small" data-ai-use={id} onClick={() => setOpen(true)}>{x.common.useForInsight}</button>;
  return (
    <div className="bw-ai-consent" role="group" aria-labelledby={`ai-consent-${id}`} data-ai-consent={id}>
      <h4 id={`ai-consent-${id}`}>{fill(x.consent.title, { provider: meta.name })}</h4>
      <p data-ai-consent-sentence>{sentence}</p>
      <SummaryPreview text={summary} />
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
  if (models.length === 0) return <p className="bw-caption" data-ai-no-models>{x.common.noModels}</p>;
  return (
    <label className="bw-field"><span>{x.common.model}</span>
      <select id={`ai-model-${id}`} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} data-ai-models={id}>
        <option value="" disabled>{x.common.chooseModel}</option>
        {models.map((model) => <option key={model.id} value={model.id}>{model.displayName || model.id}</option>)}
      </select>
    </label>
  );
}
