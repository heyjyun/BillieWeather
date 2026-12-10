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
  | "invalid" | "invalid_code" | "registration_expired" | "too_many_attempts" | "email_taken"
  | "resend_too_soon" | "resend_limit" | "already_confirmed" | "not_verified" | "already_completed" | "rate_limited" | "registration_closed" | "mail_unavailable" | "mail_rejected"
  | "google_unavailable" | "flow_not_ready" | "invalid_password" | "google_taken" | "locked"
  | "google_other_account" | "account_unavailable" | "not_found" | "service_not_ready"
  | "email_unavailable" | "sign_in_unavailable" | "assertion_used"
  | "offline" | "unreachable" | "local_server_down" | "unknown";

const KNOWN: readonly RegistrationErrorCode[] = [
  "invalid", "invalid_code", "registration_expired", "too_many_attempts", "email_taken",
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
  financialDeletionGoogle?: boolean;
  /** False when the service has no mail provider (`email_verification: "unavailable"`): only Google can create accounts. */
  emailRegistrationOpen: boolean;
  /** `verification: "link_code"`: the registering client proves the mailbox by typing the emailed 8-digit code
   * (or, on the website, by opening the link in the same browser). An older service says "link": no code. */
  codeVerification: boolean;
}

/** Google is offered only through a flow bound to this device (docs/architecture/google-sign-in-binding.md):
 * `delivery` is this client's way of receiving the code (googleFlow.ts googleDelivery()), and the service must
 * list it in `google.deliveries`. The legacy keys `google_available` / `google_sign_in` describe the unbound flow
 * kept for old builds and are ignored here, so an older service simply shows no Google button. */
export async function fetchIdentityConfig(delivery: GoogleDelivery): Promise<IdentityConfig> {
  const json = await call<{ registration_open: boolean; google_reauthentication?: { purposes?: unknown; deliveries?: unknown }; google?: { deliveries?: unknown; sign_in?: unknown }; email_registration_open?: boolean; email_verification?: string; verification?: string;
    password: { min: number; max: number }; mail_delivery?: MailDelivery }>("/config", "GET");
  const deliveries = Array.isArray(json.google?.deliveries) ? json.google.deliveries : [];
  const googleAvailable = deliveries.includes(delivery);
  const reauth = json.google_reauthentication;
  const financialDeletionGoogle = googleAvailable && delivery !== "browser" &&
    Array.isArray(reauth?.purposes) && reauth.purposes.includes(FINANCIAL_DELETION_PURPOSE) &&
    Array.isArray(reauth.deliveries) && reauth.deliveries.includes(delivery);
  return { registrationOpen: json.registration_open, googleAvailable,
    ...(financialDeletionGoogle ? { financialDeletionGoogle } : {}), passwordMin: json.password.min, passwordMax: json.password.max,
    mailDelivery: json.mail_delivery ?? null, googleSignIn: googleAvailable && json.google?.sign_in === true,
    emailRegistrationOpen: json.registration_open && json.email_registration_open !== false && json.email_verification !== "unavailable",
    codeVerification: json.verification === "link_code" };
}

// --- email + password ------------------------------------------------------------------------

/** Email sign-up asks only for an email and a password; the nickname and region are chosen after the first sign-in. */
export interface SignUpDetails { email: string; password: string; locale: string }

/** Kept in memory only. The secret lets this app poll for, resend or cancel its own registration; alone it cannot
 * verify it. `codeVerification`: the service accepts the emailed code from this client (verifyRegistrationCode);
 * `codeAttemptsRemaining`: wrong codes still allowed before the service ends the registration (null if not told). */
export interface PendingRegistration {
  id: string; secret: string; email: string; resendAvailableAt: string; resendsRemaining: number;
  codeVerification: boolean; codeAttemptsRemaining: number | null;
}

/** Inside the Tauri shell (desktop, iOS, Android) as opposed to the plain web build. Checked here, without
 * importing the platform module, so this file keeps importing nothing but the deadline helper. */
export const isAppClient = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The identity service created the account at once (EMAIL_VERIFICATION_REQUIRED=false there): sign in next. Its address is NOT verified. */
export interface CreatedAccount { email: string; nickname: string | null; emailVerified: boolean }

/** Either the account exists now (`created`) or the emailed link must be opened (`pending`). The server decides, never the app. */
export type RegistrationStart = { kind: "created"; account: CreatedAccount } | { kind: "pending"; pending: PendingRegistration };

type StartResponse =
  | { status: "created"; email: string; nickname: string | null; email_verified: boolean }
  | { status?: undefined; registration_id: string; registration_secret: string; email: string; resend_available_at: string; resends_remaining: number; verification?: string; code_attempts_remaining?: number };

const attempts = (value: unknown): number | null => (typeof value === "number" ? value : null);

/** `client: "app"` (Tauri only; absent on the web build) is a label: the service uses it to name the starting
 * device as the BillieWeather app in the email and on the link page. It grants nothing. */
export async function startRegistration(details: SignUpDetails): Promise<RegistrationStart> {
  const json = await call<StartResponse>("/registrations", "POST", { email: details.email, password: details.password, locale: details.locale, client: isAppClient() ? "app" : undefined });
  if (json.status === "created") return { kind: "created", account: { email: json.email, nickname: json.nickname, emailVerified: json.email_verified === true } };
  return { kind: "pending", pending: { id: json.registration_id, secret: json.registration_secret, email: json.email, resendAvailableAt: json.resend_available_at, resendsRemaining: json.resends_remaining,
    codeVerification: json.verification === "link_code", codeAttemptsRemaining: attempts(json.code_attempts_remaining) } };
}

const segment = (id: string) => encodeURIComponent(id);

/** "pending" until the registering client itself proves the mailbox: the emailed code typed here
 * (verifyRegistrationCode) or, on the website, the link opened in the same browser. The link opened anywhere
 * else verifies nothing (an older "link" service still accepts it). Then "verified" — ownership is
 * proven, but nothing is created yet, so the Sign Up button only becomes enabled here; "completed" once this
 * app (or another tab holding the same secret) has clicked Sign Up; "expired" once it can no longer complete. */
export type RegistrationState =
  | { status: "pending"; resendAvailableAt: string; resendsRemaining: number; codeAttemptsRemaining: number | null }
  | { status: "verified" | "completed" | "expired" };

export async function registrationStatus(pending: PendingRegistration): Promise<RegistrationState> {
  const json = await call<{ status: "pending" | "verified" | "completed" | "expired"; resend_available_at?: string; resends_remaining?: number; code_attempts_remaining?: number }>(
    `/registrations/${segment(pending.id)}/status`, "POST", { registration_secret: pending.secret });
  if (json.status === "pending") return { status: "pending", resendAvailableAt: json.resend_available_at ?? pending.resendAvailableAt, resendsRemaining: json.resends_remaining ?? pending.resendsRemaining,
    codeAttemptsRemaining: attempts(json.code_attempts_remaining) ?? pending.codeAttemptsRemaining };
  return { status: json.status };
}

/** The 8 digits of a typed or pasted code ("1234 5678", "1234-5678", full-width digits), or null when it is not one. */
export function normalizeRegistrationCode(input: string): string | null {
  const digits = input.replace(/[\uFF10-\uFF19]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0)).replace(/[\s-]+/g, "");
  return /^[0-9]{8}$/.test(digits) ? digits : null;
}

/** Proves the mailbox from the registering client: the code from the newest email. "verified" enables Sign Up
 * (also answered again for a registration already verified); "completed" means the account already exists.
 * A wrong code throws `invalid_code` with `attemptsRemaining`; the last allowed wrong one throws
 * `too_many_attempts` and the service ends the registration. A malformed code is refused here, unsent. */
export async function verifyRegistrationCode(pending: PendingRegistration, code: string): Promise<"verified" | "completed"> {
  const digits = normalizeRegistrationCode(code);
  if (!digits) throw new RegistrationError("invalid", { code: ["invalid"] });
  const json = await call<{ status: "verified" | "completed" }>(`/registrations/${segment(pending.id)}/verify-code`, "POST", { registration_secret: pending.secret, code: digits });
  return json.status === "completed" ? "completed" : "verified";
}

/** A new link and a new code (only the newest work; wrong codes already tried stay counted). */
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

// --- Google (PKCE verifier held only by this app; the code returns to this device) ---------------
// docs/architecture/google-sign-in-binding.md. Google gets this app's own S256 challenge, so the code it hands
// out is worth nothing without the verifier kept here. How the code comes back (loopback listener, app link,
// browser round trip) lives in services/googleFlow.ts, which the pages wire to startGoogle / redeemGoogle /
// cancelGoogle; this file does not import it (test/privacy.test.ts pins its imports).

/** How the authorization code returns to this client (the same values as googleFlow.ts GoogleDelivery). */
export const FINANCIAL_DELETION_PURPOSE = "financial_data_deletion";

export type GoogleDelivery = "loopback" | "app" | "browser";
/** Where the code should return, prepared before the flow is created (googleFlow.ts prepareDelivery). */
export interface GoogleDestination { delivery: GoogleDelivery; loopbackPort?: number; returnTo?: string }

/** Kept in memory (and, for the browser round trip only, in the tab's session storage by googleFlow.ts).
 * `authorizationUrl` + `pageUrl`: loopback and app; `beginUrl`: browser. */
export interface GoogleFlow {
  id: string; verifier: string; state: string; delivery: GoogleDelivery;
  authorizationUrl?: string; pageUrl?: string; beginUrl?: string; loopbackPort?: number;
}
export type GoogleOutcome = "new_account" | "link_required" | "already_linked" | "unavailable";
export interface GoogleStatus {
  status: "started" | "verified" | "cancelled" | "failed" | "completed" | "expired"; outcome?: GoogleOutcome; email?: string; failure?: string;
  /** For an already linked identity: whether this service can sign a sign-in assertion. */
  sign_in_available?: boolean;
  reauth_purpose?: string;
  confirmation_available?: boolean;
}

/** What /complete, /link and /assertion return. `assertion` (60 s, single use) is absent when the service has no signing key. */
export interface GoogleResult { email: string; assertion?: string }

const toResult = (json: { email: string; assertion?: unknown }): GoogleResult =>
  ({ email: json.email, ...(typeof json.assertion === "string" && json.assertion ? { assertion: json.assertion } : {}) });

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
/** An address of the identity service itself: https, or this build's own (development) identity origin. */
const serviceUrl = (value: unknown): value is string => {
  if (!text(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.origin === IDENTITY_ORIGIN;
  } catch {
    return false;
  }
};

/** Starts a flow bound to this device. `where` comes from googleFlow.ts prepareDelivery(); the caller releases it
 * (abandonDelivery) when this throws. Anything but a complete device-bound answer (an older service answers without
 * `state`) is `google_unavailable`: the unbound flow is never used. */
export async function startGoogle(locale: string, where: GoogleDestination, purpose?: typeof FINANCIAL_DELETION_PURPOSE): Promise<GoogleFlow> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const json = await call<{ flow_id?: unknown; state?: unknown; delivery?: unknown; authorization_url?: unknown; page_url?: unknown; begin_url?: unknown; reauth_purpose?: unknown }>("/google/flows", "POST", {
    code_challenge: challenge, code_challenge_method: "S256", locale, delivery: where.delivery, loopback_port: where.loopbackPort, return_to: where.returnTo, reauth_purpose: purpose });
  if (!text(json.flow_id) || !text(json.state) || json.delivery !== where.delivery || (purpose && json.reauth_purpose !== purpose)) throw new RegistrationError("google_unavailable");
  const flow: GoogleFlow = { id: json.flow_id, verifier, state: json.state, delivery: where.delivery };
  if (where.delivery === "browser") {
    if (!serviceUrl(json.begin_url)) throw new RegistrationError("google_unavailable");
    return { ...flow, beginUrl: json.begin_url };
  }
  if (!text(json.authorization_url) || !json.authorization_url.startsWith("https://accounts.google.com/") || !serviceUrl(json.page_url)) throw new RegistrationError("google_unavailable");
  // Google must receive THIS app's challenge and the flow's state; otherwise the code could not be bound to this app.
  const sent = new URL(json.authorization_url).searchParams;
  if (sent.get("code_challenge") !== challenge || sent.get("state") !== json.state) throw new RegistrationError("google_unavailable");
  return { ...flow, authorizationUrl: json.authorization_url, pageUrl: json.page_url, ...(where.delivery === "loopback" ? { loopbackPort: where.loopbackPort } : {}) };
}

/** The binding check: the code that reached this device, with this app's verifier and the flow's state. Answers the
 * flow's status (`verified` with the outcome once Google accepted the code). */
export async function redeemGoogle(flow: GoogleFlow, state: string, code: string): Promise<GoogleStatus> {
  return call<GoogleStatus>(`/google/flows/${segment(flow.id)}/code`, "POST", { code_verifier: flow.verifier, state, code });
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

function requestGoogleAssertion(flow: GoogleFlow) {
  return call<{ email: string; status?: unknown; reauth_purpose?: unknown; assertion?: unknown }>(
    `/google/flows/${segment(flow.id)}/assertion`, "POST", { code_verifier: flow.verifier });
}

/** The sign-in assertion for a Google identity already linked to an account (once per flow). */
export async function googleAssertion(flow: GoogleFlow): Promise<GoogleResult & { assertion: string }> {
  const json = toResult(await requestGoogleAssertion(flow));
  if (!json.assertion) throw new RegistrationError("sign_in_unavailable");
  return json as GoogleResult & { assertion: string };
}

export async function financialDeletionGoogleAssertion(flow: GoogleFlow): Promise<string> {
  const json = await requestGoogleAssertion(flow);
  if (json.status !== "confirmed" || json.reauth_purpose !== FINANCIAL_DELETION_PURPOSE || !text(json.assertion)) {
    throw new RegistrationError("google_unavailable");
  }
  return json.assertion;
}

export async function cancelGoogle(flow: GoogleFlow): Promise<void> {
  await call<void>(`/google/flows/${segment(flow.id)}/cancel`, "POST", { code_verifier: flow.verifier }).catch(() => undefined);
}
