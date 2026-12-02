import { DeadlineExceeded, withDeadline } from "./deadline";
// Creating an account in the app. Talks ONLY to the BillieWeather identity service
// (services/identity-api), never to the Rails website, and sends only sign-up details: email,
// password, nickname, region and language. It must never import financial code or data
// (enforced by test/privacy.test.ts). Signing in afterwards uses the existing account service.

const configured = (import.meta.env.VITE_BILLIE_IDENTITY_URL as string | undefined)?.trim();
/** Origin of the identity service, set at build time by scripts/tauri.mjs (BILLIE_IDENTITY_URL). No localhost fallback in production bundles. */
export const IDENTITY_ORIGIN = new URL(configured || (import.meta.env.DEV || import.meta.env.MODE === "test" ? "http://localhost:8100" : "https://unconfigured.invalid")).origin;
const API = `${IDENTITY_ORIGIN}/v1`;
/** A development build pointing at the identity service on this computer (scripts/tauri.mjs refuses this for release builds). */
export const IDENTITY_IS_LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(IDENTITY_ORIGIN);

export type RegistrationErrorCode =
  | "invalid" | "registration_expired" | "too_many_attempts" | "email_taken"
  | "resend_too_soon" | "resend_limit" | "already_confirmed" | "not_verified" | "already_completed" | "rate_limited" | "registration_closed" | "mail_unavailable" | "mail_rejected"
  | "google_unavailable" | "flow_not_ready" | "invalid_password" | "google_taken" | "locked"
  | "google_other_account" | "account_unavailable" | "not_found" | "service_not_ready"
  | "email_unavailable" | "sign_in_unavailable" | "assertion_used"
  | "offline" | "unreachable" | "local_server_down" | "unknown";

const KNOWN: readonly RegistrationErrorCode[] = [
  "invalid", "registration_expired", "too_many_attempts", "email_taken",
  "resend_too_soon", "resend_limit", "already_confirmed", "not_verified", "already_completed", "rate_limited", "registration_closed", "mail_unavailable", "mail_rejected",
  "google_unavailable", "flow_not_ready", "invalid_password", "google_taken", "locked",
  "google_other_account", "account_unavailable", "not_found", "service_not_ready",
  "email_unavailable", "sign_in_unavailable", "assertion_used",
];

export class RegistrationError extends Error {
  constructor(
    public code: RegistrationErrorCode,
    public fields: Record<string, string[]> = {},
    public retryAfter: number | null = null,
    public attemptsRemaining: number | null = null,
  ) {
    super(code);
    this.name = "RegistrationError";
  }
}

async function call<T>(path: string, method: "GET" | "POST", body?: Record<string, unknown>): Promise<T> {
  let result;
  try {
    result = await withDeadline(async signal => {
      const response = await fetch(`${API}${path}`, {
        signal,
        method,
        headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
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
    if (error instanceof DeadlineExceeded) throw new RegistrationError("unreachable");
    // No answer at all. Say which: no network on this device, a local dev service that is not
    // running, or a server that is down — not always "check your internet".
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    throw new RegistrationError(offline ? "offline" : IDENTITY_IS_LOCAL ? "local_server_down" : "unreachable");
  }
  const {response, json} = result;
  if (response.status === 204) return undefined as T;
  if (!response.ok) {
    const code = KNOWN.find((known) => known === json.error) ?? "unknown";
    const fields = json.fields && typeof json.fields === "object" ? (json.fields as Record<string, string[]>) : {};
    const retry = typeof json.retry_after === "number" ? json.retry_after : Number(response.headers.get("Retry-After")) || null;
    const remaining = typeof json.attempts_remaining === "number" ? json.attempts_remaining : null;
    throw new RegistrationError(code, fields, retry, remaining);
  }
  return json as T;
}

/** How the identity service delivers verification links: "postmark" really emails; "outbox"/"memory" (development) never do. */
export type MailDelivery = "postmark" | "outbox" | "memory";
export interface IdentityConfig {
  registrationOpen: boolean; googleAvailable: boolean; passwordMin: number; passwordMax: number; mailDelivery: MailDelivery | null;
  /** Passwordless "Sign in with Google": the identity service signs assertions that Rails exchanges for a session. */
  googleSignIn: boolean;
  /** False when the service has no mail provider (`email_verification: "unavailable"`): only Google can create accounts. */
  emailRegistrationOpen: boolean;
}

export async function fetchIdentityConfig(): Promise<IdentityConfig> {
  const json = await call<{ registration_open: boolean; google_available: boolean; google_sign_in?: boolean; email_registration_open?: boolean; email_verification?: string;
    password: { min: number; max: number }; mail_delivery?: MailDelivery }>("/config", "GET");
  return { registrationOpen: json.registration_open, googleAvailable: json.google_available, passwordMin: json.password.min, passwordMax: json.password.max,
    mailDelivery: json.mail_delivery ?? null, googleSignIn: json.google_available && json.google_sign_in === true,
    emailRegistrationOpen: json.registration_open && json.email_registration_open !== false && json.email_verification !== "unavailable" };
}

// --- email + password ------------------------------------------------------------------------

/** Email sign-up asks only for an email and a password; the nickname and region are chosen after the first sign-in. */
export interface SignUpDetails { email: string; password: string; locale: string }

/** Kept in memory only. The secret lets this app poll for, resend or cancel its own registration; it cannot verify it. */
export interface PendingRegistration { id: string; secret: string; email: string; resendAvailableAt: string; resendsRemaining: number }

/** The identity service created the account at once (EMAIL_VERIFICATION_REQUIRED=false there): sign in next. Its address is NOT verified. */
export interface CreatedAccount { email: string; nickname: string | null; emailVerified: boolean }

/** Either the account exists now (`created`) or the emailed link must be opened (`pending`). The server decides, never the app. */
export type RegistrationStart = { kind: "created"; account: CreatedAccount } | { kind: "pending"; pending: PendingRegistration };

type StartResponse =
  | { status: "created"; email: string; nickname: string | null; email_verified: boolean }
  | { status?: undefined; registration_id: string; registration_secret: string; email: string; resend_available_at: string; resends_remaining: number };

export async function startRegistration(details: SignUpDetails): Promise<RegistrationStart> {
  const json = await call<StartResponse>("/registrations", "POST", { email: details.email, password: details.password, locale: details.locale });
  if (json.status === "created") return { kind: "created", account: { email: json.email, nickname: json.nickname, emailVerified: json.email_verified === true } };
  return { kind: "pending", pending: { id: json.registration_id, secret: json.registration_secret, email: json.email, resendAvailableAt: json.resend_available_at, resendsRemaining: json.resends_remaining } };
}

const segment = (id: string) => encodeURIComponent(id);

/** "pending" until the emailed link is used (in any browser, on any device); then "verified" — ownership is
 * proven, but nothing is created yet, so the Sign Up button only becomes enabled here; "completed" once this
 * app (or another tab holding the same secret) has clicked Sign Up; "expired" once it can no longer complete. */
export type RegistrationState =
  | { status: "pending"; resendAvailableAt: string; resendsRemaining: number }
  | { status: "verified" | "completed" | "expired" };

export async function registrationStatus(pending: PendingRegistration): Promise<RegistrationState> {
  const json = await call<{ status: "pending" | "verified" | "completed" | "expired"; resend_available_at?: string; resends_remaining?: number }>(
    `/registrations/${segment(pending.id)}/status`, "POST", { registration_secret: pending.secret });
  if (json.status === "pending") return { status: "pending", resendAvailableAt: json.resend_available_at ?? pending.resendAvailableAt, resendsRemaining: json.resends_remaining ?? pending.resendsRemaining };
  return { status: json.status };
}

/** A new link (only the newest one works). */
export async function resendLink(pending: PendingRegistration): Promise<{ resendAvailableAt: string; resendsRemaining: number }> {
  const json = await call<{ resend_available_at: string; resends_remaining: number }>(`/registrations/${segment(pending.id)}/resend`, "POST", { registration_secret: pending.secret });
  return { resendAvailableAt: json.resend_available_at, resendsRemaining: json.resends_remaining };
}

/** "Change email": ends this registration (verified or not) so its emailed link stops working. Best effort. */
export async function cancelRegistration(pending: PendingRegistration): Promise<void> {
  await call<void>(`/registrations/${segment(pending.id)}/cancel`, "POST", { registration_secret: pending.secret }).catch(() => undefined);
}

/** The registering app's own explicit "Sign Up" action: creates the account. Only valid once the address is
 * verified (never automatic, and never reachable from the emailed link page itself). */
export async function completeRegistration(pending: PendingRegistration): Promise<{ email: string }> {
  const json = await call<{ status: "completed"; email: string }>(`/registrations/${segment(pending.id)}/complete`, "POST", { registration_secret: pending.secret });
  return { email: json.email };
}

// --- Google (system browser + PKCE-style verifier held only by this app) ------------------------

export interface GoogleFlow { id: string; verifier: string; authorizationUrl: string }
export type GoogleOutcome = "new_account" | "link_required" | "already_linked" | "unavailable";
export interface GoogleStatus {
  status: "started" | "verified" | "cancelled" | "failed" | "completed" | "expired"; outcome?: GoogleOutcome; email?: string; failure?: string;
  /** For an already linked identity: whether this service can sign a sign-in assertion. */
  sign_in_available?: boolean;
}

/** What /complete, /link and /assertion return. `assertion` (60 s, single use) is absent when the service has no signing key. */
export interface GoogleResult { email: string; assertion?: string }

const toResult = (json: { email: string; assertion?: unknown }): GoogleResult =>
  ({ email: json.email, ...(typeof json.assertion === "string" && json.assertion ? { assertion: json.assertion } : {}) });

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function startGoogle(locale: string): Promise<GoogleFlow> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const json = await call<{ flow_id: string; authorization_url: string }>("/google/flows", "POST", { code_challenge: challenge, code_challenge_method: "S256", locale });
  if (!json.authorization_url.startsWith("https://accounts.google.com/")) throw new RegistrationError("google_unavailable");
  return { id: json.flow_id, verifier, authorizationUrl: json.authorization_url };
}

export async function googleStatus(flow: GoogleFlow): Promise<GoogleStatus> {
  return call<GoogleStatus>(`/google/flows/${segment(flow.id)}/status`, "POST", { code_verifier: flow.verifier });
}

/** Creates the account. Without a password (passwordless Google sign-in) the keys are undefined, so not sent, and the service sets a random one nobody knows. */
export async function completeGoogle(flow: GoogleFlow, details: { usageRegion: string; nickname: string; password?: string; passwordConfirmation?: string }): Promise<GoogleResult> {
  return toResult(await call<{ email: string; assertion?: string }>(`/google/flows/${segment(flow.id)}/complete`, "POST", {
    code_verifier: flow.verifier, usage_region: details.usageRegion, nickname: details.nickname,
    password: details.password || undefined, password_confirmation: details.password ? details.passwordConfirmation ?? "" : undefined,
  }));
}

export async function linkGoogle(flow: GoogleFlow, password: string): Promise<GoogleResult> {
  return toResult(await call<{ email: string; assertion?: string }>(`/google/flows/${segment(flow.id)}/link`, "POST", { code_verifier: flow.verifier, password }));
}

/** The sign-in assertion for a Google identity already linked to an account (once per flow). */
export async function googleAssertion(flow: GoogleFlow): Promise<GoogleResult & { assertion: string }> {
  const json = toResult(await call<{ email: string; assertion?: string }>(`/google/flows/${segment(flow.id)}/assertion`, "POST", { code_verifier: flow.verifier }));
  if (!json.assertion) throw new RegistrationError("sign_in_unavailable");
  return json as GoogleResult & { assertion: string };
}

export async function cancelGoogle(flow: GoogleFlow): Promise<void> {
  await call<void>(`/google/flows/${segment(flow.id)}/cancel`, "POST", { code_verifier: flow.verifier }).catch(() => undefined);
}
