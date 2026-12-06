// Where the sign-in token and the cached account details live on this device.
// Token: system keychain (via Rust commands) in the app; sessionStorage in the browser preview.
// Account details (email, nickname, language…) are cached so the app works offline.
import type { Account } from "./account";
import { DEVELOPER_AI, developerAiLedgerSwitchKey } from "./ai/contract";
import { isTauri } from "./platform";

const ACCOUNT_KEY = "billie.account";

/** Fired in this window whenever the saved token changes (sign-in, account switch, sign-out, expiry). */
export const SESSION_EVENT = "billie:session-changed";
let epoch = 0;
/** Increases on every token save or clear, so anything cached for the previous session can tell it is stale. */
export const sessionEpoch = (): number => epoch;
function sessionChanged() {
  epoch += 1;
  try { window.dispatchEvent(new Event(SESSION_EVENT)); } catch { /* no window (tests, workers) */ }
}

export async function loadToken(): Promise<string | null> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<string | null>("session_load")) ?? null;
  }
  return sessionStorage.getItem("billie.token");
}

export async function saveToken(token: string): Promise<void> {
  try {
    if (isTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("session_save", { token });
      return;
    }
    sessionStorage.setItem("billie.token", token);
  } finally {
    sessionChanged();
  }
}

/**
 * Developer AI Ledger Access (Mac Dev app only; this block is dropped from public builds) is off again for every
 * account after a sign-out or an account switch, so the next session (this account or another) starts default-off.
 */
export function resetDeveloperAiSwitches(): void {
  if (!DEVELOPER_AI) return;
  try {
    const prefix = `${developerAiLedgerSwitchKey}:`;
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
    for (const key of keys) if (key?.startsWith(prefix)) localStorage.removeItem(key);
  } catch {
    // storage unavailable
  }
}

export async function clearSession(): Promise<void> {
  try {
    if (isTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("session_clear");
    } else {
      sessionStorage.removeItem("billie.token");
    }
  } finally {
    // Even when the keychain could not be cleared: Developer AI Ledger Access is off again after a sign-out.
    resetDeveloperAiSwitches();
    sessionChanged();
  }
  try {
    localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // storage unavailable
  }
}

export function loadCachedAccount(): Account | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY);
    return raw ? (JSON.parse(raw) as Account) : null;
  } catch {
    return null;
  }
}

export function cacheAccount(account: Account): void {
  try {
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  } catch {
    // storage unavailable
  }
}

export async function openExternal(url: string): Promise<void> {
  if (isTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}
