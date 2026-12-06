// Multi-Account on this device (docs/architecture/multi-account.md §3).
// Tokens of every remembered account: system keychain entry `accounts` in the app (Rust commands
// session_accounts_*), sessionStorage in the browser preview. Never localStorage.
// Display data (key, email, nickname, last used, status) holds no secret and lives in localStorage
// `billie.accounts.v1` so the chooser can be drawn before anything is verified.
import { isTauri } from "./platform";

export const MAX_DEVICE_ACCOUNTS = 10;
const MAX_TOKEN = 4096;
const MAX_KEY = 200;
const META_KEY = "billie.accounts.v1";
const PREVIEW_TOKENS_KEY = "billie.tokens";

export interface RememberedToken { key: string; token: string }
export interface DeviceAccountMeta {
  key: string;
  email: string;
  nickname: string | null;
  /** Milliseconds since the epoch when this account was last the active one. */
  lastUsed: number;
  status: "signedIn" | "signedOut";
}

/** Same rules as the Rust side: nothing is kept that the keychain command would refuse. */
export function validRemembered(list: unknown): list is RememberedToken[] {
  if (!Array.isArray(list) || list.length > MAX_DEVICE_ACCOUNTS) return false;
  const keys = new Set<string>();
  for (const item of list) {
    if (!item || typeof item.key !== "string" || typeof item.token !== "string") return false;
    if (!item.token || item.token.length > MAX_TOKEN || !item.key || item.key.length > MAX_KEY || keys.has(item.key)) return false;
    keys.add(item.key);
  }
  return true;
}

export async function loadRemembered(): Promise<RememberedToken[]> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const list = await invoke<unknown>("session_accounts_load");
    return validRemembered(list) ? list : [];
  }
  try {
    const list: unknown = JSON.parse(sessionStorage.getItem(PREVIEW_TOKENS_KEY) ?? "[]");
    return validRemembered(list) ? list : [];
  } catch {
    return [];
  }
}

export async function saveRemembered(list: RememberedToken[]): Promise<void> {
  if (!validRemembered(list)) throw new Error("invalid accounts");
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("session_accounts_save", { accounts: list });
    return;
  }
  if (list.length) sessionStorage.setItem(PREVIEW_TOKENS_KEY, JSON.stringify(list));
  else sessionStorage.removeItem(PREVIEW_TOKENS_KEY);
}

export async function clearRemembered(): Promise<void> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("session_accounts_clear");
    return;
  }
  sessionStorage.removeItem(PREVIEW_TOKENS_KEY);
}

export function loadMeta(): DeviceAccountMeta[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(META_KEY) ?? "[]");
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    return list.flatMap((item): DeviceAccountMeta[] => {
      if (!item || typeof item.key !== "string" || typeof item.email !== "string" || seen.has(item.key)) return [];
      seen.add(item.key);
      return [{
        key: item.key, email: item.email, nickname: typeof item.nickname === "string" ? item.nickname : null,
        lastUsed: typeof item.lastUsed === "number" ? item.lastUsed : 0, status: item.status === "signedOut" ? "signedOut" : "signedIn",
      }];
    }).slice(0, MAX_DEVICE_ACCOUNTS);
  } catch {
    return [];
  }
}

export function saveMeta(list: DeviceAccountMeta[]): void {
  try {
    if (list.length) localStorage.setItem(META_KEY, JSON.stringify(list.slice(0, MAX_DEVICE_ACCOUNTS).map(({ key, email, nickname, lastUsed, status }) => ({ key, email, nickname, lastUsed, status }))));
    else localStorage.removeItem(META_KEY);
  } catch {
    // storage unavailable
  }
}

export const clearMeta = (): void => saveMeta([]);
