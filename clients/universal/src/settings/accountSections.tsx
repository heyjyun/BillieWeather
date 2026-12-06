import { AsyncButton, useInteractionCopy, useOperation } from "../components/Interaction";
// Settings › Account Settings (profile, sessions & devices), Appearance & Interface, and Transactions &
// Rules › remembered rules. The interface language is in Settings › Language (settings/centerSections.tsx).
import { useEffect, useState } from "react";
import { InlineDialog } from "../components/common";
import { radioGroupKeys } from "../hooks/useFocus";
import { useAccount } from "../hooks/useAccount";
import { useFinance } from "../hooks/useFinance";
import { categoryLabel, interpolate, useI18n } from "../i18n";
import { displayName, useAccountsCopy } from "../i18n/accounts";
import { avatarInitial } from "../components/AccountMenu";
import { websiteUrl } from "../services/account";
import { NICKNAME_MAX, normalizeNickname, validateNickname, type NicknameProblem } from "../services/profile";
import { regionLabel } from "../services/regions";
import { openExternal } from "../services/session";
import {
  clampSidebarWidth, resetSidebarLayout, savedTheme, saveSidebarLayout, saveSidebarMode, saveSidebarWidth, setTheme, shortcutModifierLabel,
  useSidebarLayout, useSidebarMode, useSidebarWidth, type SidebarMode, type ThemeChoice,
  SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN,
} from "../services/theme";
import type { SectionProps } from "./registry";

function regionName(code: string | null | undefined, locale: string, globalCitizen: string, notSet: string): string {
  if (!code) return notSet;
  if (code === "XG") return globalCitizen;
  return regionLabel(code, locale);
}

export function AccountSection() {
  const { m, locale } = useI18n();
  const { account, offline, savePreferences } = useAccount();
  const op = useOperation();
  const copy = useInteractionCopy();
  const [nickname, setNickname] = useState(account?.nickname ?? "");
  const [accountStatus, setAccountStatus] = useState<"saved" | "saveFailed" | null>(null);
  const [nicknameProblem, setNicknameProblem] = useState<NicknameProblem | null>(null);
  const x = m.settings;
  const n = m.personal.nickname;

  // Any language, not unique; it can be changed but not cleared (the server enforces the same rule).
  function saveNickname() {
    const problem = validateNickname(nickname);
    setNicknameProblem(problem);
    if (problem) return setAccountStatus(null);
    const next = normalizeNickname(nickname)!;
    setNickname(next);
    void save({ nickname: next });
  }

  async function save(preferences: Parameters<typeof savePreferences>[0]) {
    if (!op.begin("save")) return;
    try {
      await savePreferences(preferences);
      setAccountStatus("saved");
    } catch {
      setAccountStatus("saveFailed");
    } finally { op.end(); }
  }

  const memberSince = account?.registeredAt ? new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(account.registeredAt)) : "—";

  return (
    <>
    <section className="bw-panel bw-account" id="settings-profile" aria-labelledby="account-heading">
      <h2 id="account-heading">{x.account}</h2>
      {offline && <p className="bw-message bw-message-warn">{x.offlineAccount}</p>}
      <dl className="bw-account-facts">
        <div><dt>{x.email}</dt><dd>{account?.email}</dd></div>
        <div><dt>{x.memberSince}</dt><dd>{memberSince}</dd></div>
        <div><dt>{x.region}</dt><dd>{regionName(account?.usageRegion, locale, x.globalCitizen, m.register.regionNotSet)}</dd></div>
      </dl>
      <div className="bw-account-form">
        <label className="bw-field"><span>{n.label}<span className="bw-required-mark" aria-hidden="true">*</span><span className="bw-visually-hidden"> ({n.required})</span></span>
          <input value={nickname} maxLength={NICKNAME_MAX} placeholder={n.placeholder} autoComplete="nickname" autoCapitalize="words" spellCheck={false} required
            aria-invalid={nicknameProblem ? true : undefined} aria-describedby={nicknameProblem ? "settings-nickname-help settings-nickname-error" : "settings-nickname-help"}
            onChange={(e) => { setNickname(e.target.value); setNicknameProblem(null); }} />
          <small id="settings-nickname-help">{n.help}</small>
          {nicknameProblem && <small id="settings-nickname-error" className="bw-field-error">{n.errors[nicknameProblem]}</small>}
        </label>
        <AsyncButton type="button" className="bw-button bw-button-outline" disabled={normalizeNickname(nickname) === normalizeNickname(account?.nickname) && nickname.trim() !== ""} onClick={saveNickname} pending={op.active === "save"} outcome={accountStatus ? accountStatus === "saved" ? "success" : "error" : undefined} loadingLabel={copy.save}>{x.save}</AsyncButton>
      </div>
      <p role="status" aria-live="polite" className="bw-sr-status">{accountStatus && x[accountStatus]}</p>
      <p className="bw-caption">{x.accountOnline}</p>
      <div className="bw-account-actions">
        <button type="button" className="bw-link-button" onClick={() => openExternal(websiteUrl("/app/settings/account", locale))}>{x.manageOnline} ↗</button>
      </div>
    </section>
    <DeviceAccountsSection />
    </>
  );
}

/** Account Settings › Sessions & devices: sign out here, or sign every other app and browser out. */
export function SessionsSection() {
  const { m } = useI18n();
  const op = useOperation();
  const copy = useInteractionCopy();
  const { signOut, signOutOthers } = useAccount();
  const [askOthers, setAskOthers] = useState(false);
  const [othersStatus, setOthersStatus] = useState<string | null>(null);
  const x = m.settings;

  async function endOtherSessions() {
    setAskOthers(false);
    try {
      await signOutOthers();
      setOthersStatus(x.othersDone);
    } catch {
      setOthersStatus(x.othersFailed);
    }
  }

  return (
    <section className="bw-panel" id="settings-sessions" aria-labelledby="settings-sessions-heading">
      <h2 id="settings-sessions-heading">{m.settingsHub.center.sessions.title}</h2>
      <div className="bw-account-actions">
        <AsyncButton type="button" className="bw-button bw-button-outline" onClick={async () => { if (!op.begin("signOut")) return; try { await signOut(); } finally { op.end(); } }} pending={op.active === "signOut"} loadingLabel={copy.signOut}>{x.signOut}</AsyncButton>
        <button type="button" className="bw-link-button" onClick={() => { setOthersStatus(null); setAskOthers(true); }}>{x.signOutOthers}</button>
      </div>
      <p role="status" aria-live="polite" className="bw-sr-status">{othersStatus}</p>
      {askOthers && (
        <InlineDialog className="bw-confirm" role="alertdialog" label={x.othersQuestion} onCancel={() => setAskOthers(false)}>
          <p>{x.othersQuestion}</p>
          <button type="button" className="bw-button bw-button-outline" onClick={() => void endOtherSessions()}>{x.signOutOthers}</button>
          <button type="button" className="bw-link-button" onClick={() => setAskOthers(false)}>{m.ledger.common.cancel}</button>
        </InlineDialog>
      )}
    </section>
  );
}

export function AppearanceSection() {
  const { m } = useI18n();
  const [theme, setThemeState] = useState<ThemeChoice>(savedTheme);
  const x = m.settings;
  return (
    <section className="bw-panel" id="settings-appearance" aria-labelledby="appearance-heading">
      <h2 id="appearance-heading">{x.appearance}</h2>
      <div className="bw-segmented" role="radiogroup" aria-label={x.theme} onKeyDown={radioGroupKeys}>
        {(["system", "light", "dark"] as const).map((choice) => (
          <button key={choice} type="button" role="radio" aria-checked={theme === choice} className={theme === choice ? "is-active" : ""}
            onClick={() => { setTheme(choice); setThemeState(choice); }}>
            {choice === "system" ? x.themeSystem : choice === "light" ? x.themeLight : x.themeDark}
          </button>
        ))}
      </div>
      <p className="bw-caption bw-section-gap">{x.themeHelp}</p>
      <SidebarLayoutChoice />
      <SidebarAppearanceChoice />
      <p className="bw-caption">{m.settingsHub.center.appearanceDevice}</p>
    </section>
  );
}

/**
 * Settings › Appearance › Sidebar Appearance: Expanded / Icons Only / Hidden, a width control (Expanded
 * only), and Reset Sidebar Layout. Kept on this device (services/theme.ts) and applied at once, like the
 * theme and the sidebar layout above. Never touches Feature Library visibility, categories or order.
 */
function SidebarAppearanceChoice() {
  const { m, t } = useI18n();
  const x = m.modules.appearance;
  const mode = useSidebarMode();
  const width = useSidebarWidth();
  const [widthInput, setWidthInput] = useState(String(width));
  const [status, setStatus] = useState("");
  const mac = shortcutModifierLabel() === "⌘";
  const toggleCombo = mac ? "⌘B" : "Ctrl+B";
  const hideCombo = mac ? "⌘⇧B" : "Ctrl+Shift+B";

  function changeMode(next: SidebarMode) {
    saveSidebarMode(next);
    setStatus(next === "expanded" ? x.mode_expanded : next === "compact" ? x.mode_compact : x.mode_hidden);
  }
  function commitWidth(raw: string) {
    const next = clampSidebarWidth(Number(raw));
    saveSidebarWidth(next);
    setWidthInput(String(next));
  }
  function reset() {
    resetSidebarLayout();
    setWidthInput(String(SIDEBAR_WIDTH_DEFAULT));
    setStatus(x.reset_done);
  }

  return (
    <fieldset className="bw-layout-choice bw-section-gap" id="settings-sidebar-appearance">
      <legend>{x.title}</legend>
      <div className="bw-segmented" role="radiogroup" aria-label={x.mode_label} onKeyDown={radioGroupKeys}>
        {(["expanded", "compact", "hidden"] as const).map((choice) => (
          <button key={choice} type="button" role="radio" aria-checked={mode === choice} className={mode === choice ? "is-active" : ""} onClick={() => changeMode(choice)}>
            {choice === "expanded" ? x.mode_expanded : choice === "compact" ? x.mode_compact : x.mode_hidden}
          </button>
        ))}
      </div>
      <p className="bw-caption bw-section-gap">{x.mode_help}</p>
      <label className="bw-field bw-section-gap">
        <span>{x.width_label}</span>
        <input type="range" min={SIDEBAR_WIDTH_MIN} max={SIDEBAR_WIDTH_MAX} step={4} value={mode === "expanded" ? width : SIDEBAR_WIDTH_DEFAULT} disabled={mode !== "expanded"}
          aria-describedby="sidebar-width-help" onChange={(e) => { setWidthInput(e.target.value); commitWidth(e.target.value); }} />
        <input type="number" min={SIDEBAR_WIDTH_MIN} max={SIDEBAR_WIDTH_MAX} step={4} value={widthInput} disabled={mode !== "expanded"} aria-describedby="sidebar-width-help"
          onChange={(e) => setWidthInput(e.target.value)} onBlur={(e) => commitWidth(e.target.value)} />
      </label>
      <p className="bw-caption" id="sidebar-width-help">{x.width_help}</p>
      <div className="bw-account-actions bw-section-gap">
        <button type="button" className="bw-button bw-button-outline" onClick={reset}>{x.reset}</button>
      </div>
      <p className="bw-caption bw-section-gap"><strong>{x.shortcuts_title}:</strong> {t("modules.appearance.shortcuts_toggle", { shortcut: toggleCombo })}</p>
      <p className="bw-caption">{t("modules.appearance.shortcuts_hide", { shortcut: hideCombo })}</p>
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
    </fieldset>
  );
}

/**
 * Settings › Appearance › Sidebar layout: Grouped (default, small category headings) or Flat (no headings).
 * Kept on this device (services/theme.ts) and applied at once. Only the headings change: which features are
 * shown, their categories and their order stay as they are. Same choice as on the website.
 */
function SidebarLayoutChoice() {
  const { m } = useI18n();
  const x = m.modules.layout;
  const mode = useSidebarLayout();
  const [status, setStatus] = useState("");
  return (
    <fieldset className="bw-layout-choice" id="settings-sidebar-layout">
      <legend>{x.title}</legend>
      <div className="bw-layout-options">
        {(["grouped", "flat"] as const).map((choice) => (
          <label key={choice} className="bw-layout-option">
            <input type="radio" name="sidebar_layout" value={choice} checked={mode === choice} aria-describedby={`sidebar-layout-${choice}-help`}
              onChange={() => { saveSidebarLayout(choice); setStatus(choice === "flat" ? x.saved_flat : x.saved_grouped); }} />
            <span className={`bw-layout-preview bw-layout-preview-${choice}`} aria-hidden="true">
              {[0, 1].map((block) => (
                <span key={block} className="bw-layout-preview-block">
                  {choice === "grouped" && <span className="bw-layout-preview-heading" />}
                  <span className="bw-layout-preview-item" /><span className="bw-layout-preview-item" />
                </span>
              ))}
            </span>
            <span className="bw-layout-option-text">
              <strong>{x[choice]}{choice === "grouped" && <> <span className="bw-caption">({x.default})</span></>}</strong>
              <span className="bw-caption" id={`sidebar-layout-${choice}-help`}>{choice === "grouped" ? x.grouped_help : x.flat_help}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="bw-caption">{x.note}</p>
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
    </fieldset>
  );
}

export function RulesSection({ shell }: SectionProps) {
  const { m } = useI18n();
  const { store, refresh, rules } = useFinance();
  const x = m.settings;
  return (
    <section className="bw-panel" aria-labelledby="rules-heading" id="settings-rules">
      <h2 id="rules-heading">{x.rulesTitle}</h2>
      <p className="bw-caption">{m.settingsHub.rules.intro}</p>
      {(rules ?? []).length === 0 ? <p className="bw-muted">{x.rulesEmpty}</p> : (
        <ul className="bw-simple-list">
          {rules.map((rule) => (
            <li key={`${rule.merchantKey}-${rule.income}`}>
              <strong>{rule.merchantKey}</strong>
              <small>{rule.income ? x.moneyIn : x.moneyOut} → {categoryLabel(m, rule.category)}</small>
              <button className="bw-link-button" onClick={async () => { await store.deleteRule(rule); await refresh(); }}>{x.forget}</button>
            </li>
          ))}
        </ul>
      )}
      {shell && <div className="bw-db-actions"><button type="button" className="bw-button bw-button-outline" onClick={() => shell.go("categories")}>{m.settingsHub.rules.categories}</button></div>}
    </section>
  );
}

/** Settings › Account › Accounts on this device (Multi-Account): status, sign in again, sign out one, remove, sign out all. */
export function DeviceAccountsSection() {
  const t = useAccountsCopy();
  const { accounts = [], removeAccount, signOutAll, beginAddAccount, refreshAccounts } = useAccount();
  const [ask, setAsk] = useState<{ kind: "all" } | { kind: "remove"; key: string; name: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { void refreshAccounts?.(); }, [refreshAccounts]);
  if (accounts.length === 0) return null;
  return (
    <section className="bw-panel" id="settings-device-accounts" aria-labelledby="device-accounts-heading">
      <h2 id="device-accounts-heading">{t.manageAccounts}</h2>
      <p className="bw-caption">{t.manageHint}</p>
      <ul className="bw-account-list">
        {accounts.map((item) => {
          const label = displayName(item);
          return (
            <li key={item.key} className="bw-account-row">
              <span className="bw-avatar" aria-hidden="true">{avatarInitial(label)}</span>
              <span className="bw-account-item-text"><strong>{label}</strong><small>{item.email} · {item.current ? t.current : item.status === "signedOut" ? t.signedOut : t.statusSignedIn}</small></span>
              <span className="bw-account-row-actions">
                {item.status === "signedOut" && <button type="button" className="bw-link-button" onClick={() => beginAddAccount(item.email)}>{t.signInAgain}</button>}
                <button type="button" className="bw-link-button" aria-label={`${t.remove}: ${label}`} onClick={() => setAsk({ kind: "remove", key: item.key, name: label })}>{t.remove}</button>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="bw-account-actions">
        <button type="button" className="bw-button bw-button-outline" onClick={() => { if (!beginAddAccount()) setProblem(interpolate(t.limitReached, { max: 10 })); }}>{t.addAccount}</button>
        <button type="button" className="bw-link-button" onClick={() => setAsk({ kind: "all" })}>{t.signOutAll}</button>
      </div>
      {problem && <p role="alert" className="bw-message bw-message-warn">{problem}</p>}
      {ask && (
        <InlineDialog className="bw-confirm" role="alertdialog" label={ask.kind === "all" ? t.confirmAll : interpolate(t.confirmRemove, { name: ask.name })} onCancel={() => setAsk(null)}>
          <p>{ask.kind === "all" ? t.confirmAll : interpolate(t.confirmRemove, { name: ask.name })}</p>
          <div>
            <button type="button" className="bw-button bw-button-outline" onClick={() => { const current = ask; setAsk(null); void (current.kind === "all" ? signOutAll() : removeAccount(current.key)); }}>{ask.kind === "all" ? t.signOutAll : t.remove}</button>
            <button type="button" className="bw-link-button" onClick={() => setAsk(null)}>{t.cancel}</button>
          </div>
        </InlineDialog>
      )}
    </section>
  );
}
