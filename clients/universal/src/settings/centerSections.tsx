// Settings Center sections that are new with the seven tabs (packages/shared-types/schema/settings-registry.json):
// Features & Sidebar › BillieWeather AI and Feature settings, Language (interface, AI responses,
// reports) and Privacy & Permissions (AI data access, deleting data). What the app cannot change itself
// is shown with its state and a link to the website page that changes it, never as a dead control.
import { moduleById, type ModuleId } from "@billie/shared-types";
import { useEffect, useMemo, useState } from "react";
import { useAccount } from "../hooks/useAccount";
import { useModules } from "../hooks/useModules";
import { LanguageSelect, LOCALES, useI18n } from "../i18n";
import { websiteUrl } from "../services/account";
import { fetchAiStatus, writeAiResponseLocale, writeAskBilliePermission, type AiStatus, type AskBillieState } from "../services/aiStatus";
import { useAskBillieCopy } from "../i18n/askBillie";
import { openExternal } from "../services/session";
import type { SectionProps } from "./registry";

/** The account's AI status (null when signed out or offline, undefined while loading). */
export function useAiStatus(load: typeof fetchAiStatus = fetchAiStatus): AiStatus | null | undefined {
  const { getToken, offline } = useAccount();
  const token = offline ? null : getToken?.() ?? null;
  const session = useMemo(() => Symbol("AI status request"), [token]);
  const [loaded, setLoaded] = useState<{ session: symbol; status: AiStatus | null }>();
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void load(token, undefined, controller.signal).then((status) => { if (!controller.signal.aborted) setLoaded({ session, status }); },
      () => { if (!controller.signal.aborted) setLoaded({ session, status: null }); });
    return () => controller.abort();
  }, [token, session, load]);
  return token ? (loaded?.session === session ? loaded.status : undefined) : null;
}

/** Features & Sidebar › BillieWeather AI: the managed AI every build uses. Nothing to configure. */
export function OfficialAiSection({ load = fetchAiStatus }: { load?: typeof fetchAiStatus }) {
  const { m, locale } = useI18n();
  const x = m.settingsHub.ai;
  const c = m.settingsHub.center.official;
  const status = useAiStatus(load);
  return (
    <section className="bw-panel" id="settings-official-ai" aria-labelledby="settings-official-ai-heading" data-official-ai>
      <h2 id="settings-official-ai-heading">{x.managed}</h2>
      <p className="bw-caption">{c.intro}</p>
      {status === null && <p className="bw-caption" data-ai-offline>{x.offline}</p>}
      {status && <>
        <p className="bw-caption">{status.managed.configured ? x.ready : x.notConfigured} · {x.plan.replace("{plan}", status.managed.plan_name)}</p>
        <p className="bw-caption">{x.usage.replace("{requests}", String(status.usage.requests)).replace("{tokens}", String(status.usage.tokens))}</p>
      </>}
      <button type="button" className="bw-link-button" onClick={() => openExternal(websiteUrl("/app/settings/features", locale) + "#settings-official-ai")}>{c.manage} <span aria-hidden="true">↗</span></button>
    </section>
  );
}

const MODULE_SETTINGS: ModuleId[] = ["accounts", "categories", "budgets", "recurring"];

/** Features & Sidebar › Feature settings: where each feature is set up. Works whether or not it is in the sidebar. */
export function ModuleSettingsGroup({ shell }: SectionProps) {
  const { m } = useI18n();
  const { usable } = useModules();
  if (!shell) return null;
  const modules = MODULE_SETTINGS.filter((id) => usable(id)).map((id) => moduleById(id)).filter((module) => module !== undefined);
  if (modules.length === 0) return null;
  return (
    <section className="bw-panel" id="settings-module-settings" aria-labelledby="settings-module-settings-heading">
      <h2 id="settings-module-settings-heading">{m.settingsHub.areas.modules}</h2>
      <p className="bw-caption">{m.settingsHub.modules.intro}</p>
      <div className="bw-settings-module-grid">
        {modules.map((module) => {
          const id = module.id as "accounts" | "categories" | "budgets" | "recurring";
          return (
            <div className="bw-settings-module" key={id} data-settings-module={id}>
              <h3>{m.modules.names[id]}</h3>
              <p className="bw-caption">{m.settingsHub.modules[id].body}</p>
              <button type="button" className="bw-button bw-button-outline bw-button-small" onClick={() => shell.openModule(module)}>{m.settingsHub.modules[id].action}</button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Language › Interface language. Saved to the account (the website uses it too). */
export function InterfaceLanguageSection() {
  const { m } = useI18n();
  const { savePreferences, account } = useAccount();
  const x = m.settingsHub.center.language;
  // The key, not the text: after a language change the message is shown in the new language.
  const [status, setStatus] = useState<"saved" | "failed" | null>(null);
  return (
    <section className="bw-panel" id="settings-language" aria-labelledby="settings-language-heading">
      <h2 id="settings-language-heading">{x.interface}</h2>
      <label className="bw-field"><span>{x.interface}</span>
        <LanguageSelect id="settings-language-select" onChange={(next) => {
          if (!account) return;
          void savePreferences({ locale: next }).then(() => setStatus("saved"), () => setStatus("failed"));
        }} />
      </label>
      <p className="bw-caption">{x.interfaceHelp}</p>
      <p role="status" aria-live="polite" className="bw-sr-status">{status && x[status]}</p>
    </section>
  );
}

/** Language › AI responses. Blank follows the interface language. Saved to the account on the server. */
export function AiLanguageSection({ load = fetchAiStatus, write = writeAiResponseLocale }: { load?: typeof fetchAiStatus; write?: typeof writeAiResponseLocale }) {
  const { m } = useI18n();
  const { getToken, offline } = useAccount();
  const x = m.settingsHub.center.language;
  const status = useAiStatus(load);
  const [choice, setChoice] = useState<string | null | undefined>(undefined);
  const [message, setMessage] = useState<string | null>(null);
  const current = choice !== undefined ? choice : status?.preferences.response_locale ?? null;
  const token = offline ? null : getToken?.() ?? null;
  const names: Record<string, string> = { en: "English", "zh-CN": "简体中文", "zh-TW": "繁體中文", ja: "日本語", ko: "한국어", es: "Español" };
  async function change(next: string | null) {
    if (!token) return setMessage(x.offline);
    const previous = current;
    setChoice(next);
    if (await write(token, next)) setMessage(x.saved);
    else { setChoice(previous); setMessage(x.failed); }
  }
  return (
    <section className="bw-panel" id="settings-ai-language" aria-labelledby="settings-ai-language-heading">
      <h2 id="settings-ai-language-heading">{x.ai}</h2>
      <label className="bw-field"><span className="bw-visually-hidden">{x.ai}</span>
        <select id="ai-response-locale" value={current ?? ""} disabled={!token || !status} aria-describedby="ai-response-locale-help" onChange={(event) => void change(event.target.value || null)}>
          <option value="">{x.followInterface}</option>
          {LOCALES.map((code) => <option key={code} value={code} lang={code}>{names[code]}</option>)}
        </select>
        <small id="ai-response-locale-help">{x.aiHelp}</small>
      </label>
      {!token && <p className="bw-caption">{x.offline}</p>}
      <p role="status" aria-live="polite" className="bw-sr-status">{message}</p>
    </section>
  );
}

/** Language › Reports: they use the interface language. Said plainly; there is no control yet. */
export function ReportLanguageSection() {
  const { m, locale } = useI18n();
  const x = m.settingsHub.center.language;
  const names: Record<string, string> = { en: "English", "zh-CN": "简体中文", "zh-TW": "繁體中文", ja: "日本語", ko: "한국어", es: "Español" };
  return (
    <section className="bw-panel" id="settings-report-language" aria-labelledby="settings-report-language-heading">
      <h2 id="settings-report-language-heading">{x.report}</h2>
      <p className="bw-caption">{x.reportHelp.replace("{language}", names[locale] ?? locale)}</p>
    </section>
  );
}

/** Privacy & Permissions › AI data access: the account's switches (changed on the website). */
export function AiPrivacySection({ load = fetchAiStatus }: { load?: typeof fetchAiStatus }) {
  const { m, locale } = useI18n();
  const x = m.settingsHub.center.privacy;
  const status = useAiStatus(load);
  const rows: Array<[string, boolean]> = status ? [
    // Local-only and cloud-provider switches were retired with AI Connections (2026-11-30): public AI is managed only.
    [x.managed, status.preferences.managed_ai_enabled], [x.readOnly, status.preferences.agent_read_only],
  ] : [];
  return (
    <section className="bw-panel" id="settings-ai-privacy" aria-labelledby="settings-ai-privacy-heading" data-ai-privacy>
      <h2 id="settings-ai-privacy-heading">{x.aiTitle}</h2>
      <p className="bw-caption">{x.aiIntro}</p>
      {status === null && <p className="bw-caption">{x.offline}</p>}
      {status && (
        <dl className="bw-db-facts">
          {rows.map(([label, on]) => <div key={label}><dt>{label}</dt><dd>{on ? x.on : x.off}</dd></div>)}
        </dl>
      )}
      <button type="button" className="bw-link-button" onClick={() => openExternal(websiteUrl("/app/settings/privacy", locale) + "#settings-ai-privacy")}>{x.manage} <span aria-hidden="true">↗</span></button>
      {status?.askBillie && <AskBilliePermissionSetting initial={status.askBillie} />}
    </section>
  );
}

/** Privacy & Permissions › Ask Billie: the account's financial-data permission, shared with the website and other apps. */
function AskBilliePermissionSetting({ initial, write = writeAskBilliePermission }: { initial: AskBillieState; write?: typeof writeAskBilliePermission }) {
  const t = useAskBillieCopy().settings;
  const { getToken, offline } = useAccount();
  const [state, setState] = useState(initial.permission);
  const [choice, setChoice] = useState<"allowed" | "denied" | null>(initial.permission === "not_configured" ? null : initial.permission);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const token = offline ? null : getToken?.();
    if (!choice || !token || busy) return;
    setBusy(true);
    const saved = await write(token, choice);
    setBusy(false);
    if (saved) { setState(saved.permission); setMessage({ ok: true, text: t.saved }); } else setMessage({ ok: false, text: t.error });
  }
  return (
    <form className="bw-form" id="settings-ask-billie" aria-labelledby="settings-ask-billie-heading" data-ask-billie-permission={state} onSubmit={save}>
      <h3 id="settings-ask-billie-heading">{t.title}</h3>
      <p className="bw-caption">{t.intro}</p>
      <p><strong>{t.current.replace("{state}", t.states[state])}</strong></p>
      <fieldset className="bw-fieldset">
        <legend className="bw-sr-only">{t.title}</legend>
        {(["allowed", "denied"] as const).map((option) => (
          <label key={option} className="bw-checkbox-inline">
            <input type="radio" name="ask-billie-permission" value={option} checked={choice === option} onChange={() => { setChoice(option); setMessage(null); }} />
            <span>{t[option]}</span>
          </label>
        ))}
      </fieldset>
      <p className="bw-caption">{t.revokeNote}</p>
      <button type="submit" className="bw-button bw-button-dark" disabled={!choice || busy || choice === state}>{t.save}</button>
      {message && <p className={message.ok ? "bw-message bw-message-ok" : "bw-message bw-message-error"} role={message.ok ? "status" : "alert"}>{message.text}</p>}
    </form>
  );
}

/** Privacy & Permissions › Delete data or account: done on the website after an email confirmation. */
export function DataDeletionSection() {
  const { m, locale } = useI18n();
  const x = m.settingsHub.center.privacy;
  return (
    <section className="bw-panel bw-panel-danger" id="settings-privacy" aria-labelledby="settings-privacy-heading">
      <h2 id="settings-privacy-heading">{x.deletionTitle}</h2>
      <p className="bw-caption">{x.deletionBody}</p>
      <button type="button" className="bw-link-button" onClick={() => openExternal(websiteUrl("/app/settings/privacy", locale) + "#settings-privacy")}>{x.deletionAction} <span aria-hidden="true">↗</span></button>
    </section>
  );
}
