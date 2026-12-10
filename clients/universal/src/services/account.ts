import { DeadlineExceeded, withDeadline } from "./deadline";
// The ONLY module that talks to the network. It sends sign-in details and account
// preferences to the BillieWeather Rails API and receives account information back.
// It must never import financial code or data (enforced by test/privacy.test.ts).

const configured = (import.meta.env.VITE_BILLIE_API_URL as string | undefined)?.trim();
/** Origin of the BillieWeather server, set at build time by scripts/tauri.mjs. Only the Vite dev server and tests fall back to localhost: a production bundle must not contain a localhost address (ops/release-build.sh scans for one). */
export const API_ORIGIN = new URL(configured || (import.meta.env.DEV || import.meta.env.MODE === "test" ? "http://localhost:3000" : "https://unconfigured.invalid")).origin;
const API = `${API_ORIGIN}/api/client/v1`;

export interface Account {
  email: string;
  nickname: string | null;
  locale: string | null;
  timeZone: string | null;
  ianaTimeZone?: string | null;
  usageRegion: string | null;
  registeredAt: string | null;
  badges: string[];
  developmentOperator?: boolean;
  /** The account's immutable id (server `finance_owner_uid`); null from older servers. Binds local databases to this account. */
  ownerId: string | null;
}

export interface AccountPreferences {
  fx?: {base_currency?: string; fx_auto_refresh?: boolean; fx_show_original?: boolean; fx_show_change?: boolean};
  locale?: string;
  nickname?: string;
  time_zone?: string;
}

export type AccountErrorCode = "invalid_credentials" | "locked" | "rate_limited" | "unconfirmed" | "unauthorized" | "invalid"
  | "invalid_assertion" | "assertion_expired" | "google_unavailable"
  | "offline" | "unreachable" | "local_server_down" | "timeout" | "server_error" | "unknown";

/** True when this build talks to a development server on this computer (never a release build; see scripts/tauri.mjs). */
export const USES_LOCAL_SERVER = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(API_ORIGIN);

/**
 * Why a request never got an answer. "offline": this device has no network. "local_server_down": a
 * development build whose server on this computer is not running. "unreachable": the network is up
 * but the BillieWeather server did not answer (down, starting up, or blocked).
 */
export function networkFailure(local: boolean = USES_LOCAL_SERVER): "offline" | "unreachable" | "local_server_down" {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  return local ? "local_server_down" : "unreachable";
}

export const isNetworkFailure = (code: string): boolean => code === "timeout" || code === "offline" || code === "unreachable" || code === "local_server_down";

export class AccountError extends Error {
  constructor(public code: AccountErrorCode, message: string = code, public status?: number) {
    super(message);
    this.name = "AccountError";
  }
}

interface AccountJson {
  email: string; nickname: string | null; locale: string | null; time_zone: string | null; iana_time_zone?: string | null;
  usage_region: string | null; registered_at: string | null; badges?: string[]; development_operator?: boolean; owner_id?: string | null;
}

const toAccount = (json: AccountJson): Account => ({
  email: json.email, nickname: json.nickname, locale: json.locale, timeZone: json.time_zone, ianaTimeZone: json.iana_time_zone,
  usageRegion: json.usage_region, registeredAt: json.registered_at, badges: json.badges ?? [],
  ...(json.development_operator === true ? { developmentOperator: true } : {}),
  ownerId: typeof json.owner_id === "string" && /^[0-9a-f-]{36}$/i.test(json.owner_id) ? json.owner_id.toLowerCase() : null,
});

/** Desktop operating system for the sign-in history (docs/operations/LOGIN_HISTORY.md). Taken from the web view, which
 * always knows it, because some app requests reach the server without a User-Agent. Coarse label only, never the string. */
export function clientPlatform(nav: { userAgent?: string; platform?: string } = globalThis.navigator ?? {}): string {
  const text = `${nav.platform ?? ""} ${nav.userAgent ?? ""}`;
  if (/iPhone|iPad|iPod/i.test(text)) return "ios";
  if (/Android/i.test(text)) return "android";
  if (/Win/i.test(text)) return "windows";
  if (/Mac/i.test(text)) return "macos";
  if (/Linux|X11/i.test(text)) return "linux";
  return "unknown";
}

async function request<T>(path: string, init: { method: string; token?: string; body?: unknown }): Promise<T> {
  let result;
  try {
    result = await withDeadline(async signal => {
      const response = await fetch(`${API}${path}`, {
        signal,
        method: init.method,
        headers: {
          Accept: "application/json",
          "X-Billie-Client-Platform": clientPlatform(),
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
      });
      const json = response.status === 204 ? {} : await response.json().catch(error => {
        if (signal.aborted) throw error;
        return {};
      });
      return {response, json: json as Record<string, unknown>};
    });
  } catch (error) {
    throw new AccountError(error instanceof DeadlineExceeded ? "timeout" : networkFailure());
  }
  const {response, json} = result;
  if (response.status === 503 && json.error === "google_unavailable") throw new AccountError("google_unavailable", "google_unavailable", 503);
  if (response.status >= 500) throw new AccountError("server_error");
  if (response.status === 204) return undefined as T;
  if (!response.ok) {
    const known: AccountErrorCode[] = ["invalid_credentials", "locked", "rate_limited", "unconfirmed", "unauthorized", "invalid",
      "invalid_assertion", "assertion_expired"];
    const code: AccountErrorCode = known.find((candidate) => candidate === json.error) ?? (response.status === 401 ? "unauthorized" : "unknown");
    throw new AccountError(code, typeof json.message === "string" ? json.message : code, response.status);
  }
  return json as T;
}

/** Restricted transport for modules compiled into the Mac Development app. */
export function developmentRequest<T>(path: string, init: { method: string; token: string; body?: unknown }) {
  const origin = new URL(API_ORIGIN);
  const learningPath = init.method === "GET" ? /^\/learning\?scope=(tenant|global)$/.test(path)
    : init.method === "POST" && /^\/learning\/(start|heartbeat|complete|cancel|configure|rollback)$/.test(path);
  if (import.meta.env.VITE_BILLIE_DEVELOPER_AI !== "1" ||
      (origin.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) ||
      !learningPath && !/^\/(intelligence(?:\/evaluate)?|credential_registry(?:\/(?:S[123]|layers\/S[123]))?)$/.test(path)) throw new AccountError("unauthorized");
  return request<T>(path, init);
}

export async function signIn(email: string, password: string): Promise<{ token: string; expiresAt: string; account: Account }> {
  const json = await request<{ token: string; expires_at: string; account: AccountJson }>("/session", {
    method: "POST",
    body: { email, password },
  });
  return { token: json.token, expiresAt: json.expires_at, account: toAccount(json.account) };
}

/** Passwordless "Sign in with Google": exchanges the identity service's single-use assertion for the same session token. */
export async function signInWithGoogle(assertion: string): Promise<{ token: string; expiresAt: string; account: Account }> {
  const json = await request<{ token: string; expires_at: string; account: AccountJson }>("/session/google", { method: "POST", body: { assertion } });
  return { token: json.token, expiresAt: json.expires_at, account: toAccount(json.account) };
}

function fetchAccountSummary(token: string) {
  return request<{ account: AccountJson; google_reauthentication?: { purposes?: unknown } }>("/account", { method: "GET", token });
}

export async function fetchAccount(token: string): Promise<Account> {
  return toAccount((await fetchAccountSummary(token)).account);
}

export async function supportsGoogleReauthentication(token: string, purpose: string): Promise<boolean> {
  const json = await fetchAccountSummary(token);
  const purposes = json.google_reauthentication?.purposes;
  return Array.isArray(purposes) && purposes.includes(purpose);
}

export async function updateAccount(token: string, preferences: AccountPreferences): Promise<Account> {
  return toAccount((await request<{ account: AccountJson }>("/account", { method: "PATCH", token, body: { account: preferences } })).account);
}

/** Ends this session on the server; true once the server has confirmed it. The token is discarded locally either way. */
export async function signOutRemote(token: string): Promise<boolean> {
  return request<void>("/session", { method: "DELETE", token }).then(() => true, () => false);
}

/** Ends a session whose token this device no longer has (see services/signOut.ts); true once confirmed. */
export async function revokeByDigest(digest: string): Promise<boolean> {
  return request<void>("/session/revocations", { method: "POST", body: { token_digest: digest } }).then(() => true, () => false);
}

/** Signs every other app and browser out of this account; this app stays signed in. Returns how many sessions ended. */
export async function signOutOthers(token: string): Promise<number> {
  return (await request<{ revoked: number }>("/sessions", { method: "DELETE", token })).revoked;
}

/** Pages on the BillieWeather website (password reset, account settings, website-only features). Sign-up happens in the app (pages/Register.tsx). */
export type WebsitePath = "/users/password/new" | "/app/settings" | `/app/settings/${string}` | "/app/ai-connections" | "/app/insights" | "/app/forecast" | "/app/fixed-assets" | "/app/tax" | "/app/financing" | "/app/reports" | "/app/accounts" | "/app/budgets";

export function websiteUrl(path: WebsitePath, locale?: string): string {
  const url = new URL(path, API_ORIGIN);
  if (locale) url.searchParams.set("locale", locale);
  return url.toString();
}
