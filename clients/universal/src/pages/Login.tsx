import { AsyncButton, InlineFeedback, SlowFeedback, useInteractionCopy, useOperation } from "../components/Interaction";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { interpolate, LanguageSelect, useI18n } from "../i18n";
import { useAccount } from "../hooks/useAccount";
import { API_ORIGIN, AccountError, websiteUrl } from "../services/account";
import { openExternal } from "../services/session";
import { BrandMark } from "../components/BrandMark";
import { GoogleButton } from "../components/GoogleSignIn";
import { cancelGoogle, fetchIdentityConfig, RegistrationError, type GoogleFlow } from "../services/registration";
import { googleDelivery, stopCarrying } from "../services/googleFlow";
import { GoogleSignInFlow, launchGoogle, useGoogleBrowserReturn } from "./Register";

export function Login({ onCreateAccount, initialEmail = "", back, note }: {
  /** Multi-Account: a way out of the sign-in page (back to the current account or the chooser) and a short explanation. */
  back?: { label: string; onClick: () => void };
  note?: string;
  /** Opens the in-app Create Account screen (pages/Register.tsx). */
  onCreateAccount?: () => void;
  initialEmail?: string;
} = {}) {
  const { m, locale } = useI18n();
  const { signIn } = useAccount();
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const copy = useInteractionCopy();
  const operation = useOperation();
  const busy = operation.active !== null;
  const [error, setError] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // Passwordless "Sign in with Google", offered only when the identity service can sign assertions.
  const [googleReady, setGoogleReady] = useState(false);
  // Back from Google in a plain browser (the "browser" delivery): resume that flow's waiting screen.
  const resumed = useGoogleBrowserReturn();
  const [flow, setFlow] = useState<GoogleFlow | null>(resumed);
  useEffect(() => {
    let cancelled = false;
    fetchIdentityConfig(googleDelivery()).then((config) => { if (!cancelled) setGoogleReady(config.googleSignIn); }, () => undefined);
    return () => { cancelled = true; };
  }, []);

  async function beginGoogle() {
    if (!operation.begin("google")) return;
    setError(null);
    setRejected(false);
    try {
      // Bound to this device: the system browser (never a WebView) on desktop and phones, this tab in a browser.
      setFlow(await launchGoogle(locale));
    } catch (caught) {
      const registerErrors = m.register.errors as Record<string, string>;
      const code = caught instanceof RegistrationError ? caught.code : "unknown";
      setError(interpolate(registerErrors[code] ?? m.register.googleSignIn.failed, { host: new URL(API_ORIGIN).host, seconds: caught instanceof RegistrationError ? caught.retryAfter ?? 60 : 60, remaining: 0 }));
    } finally {
      operation.end();
    }
  }
  // The fields are off while signing in, which drops focus: continue where the problem is.
  useEffect(() => {
    if (error && !busy) form.current?.querySelector<HTMLInputElement>("[type=password]")?.focus();
  }, [error, busy]);
  const ready = Boolean(email.trim() && password);
  const problem = { "aria-describedby": error ? "login-error" : undefined, "aria-invalid": rejected || undefined };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    await attempt(email.trim(), password);
  }

  async function attempt(email: string, password: string) {
    if (!operation.begin("signIn")) return;
    setError(null);
    setRejected(false);
    try {
      await signIn(email, password);
    } catch (caught) {
      const code = caught instanceof AccountError ? caught.code : "unknown";
      setRejected(code === "invalid_credentials");
      const messages: Record<string, string> = {...m.login.errors, invalid_credentials: copy.invalid, timeout: copy.connection};
      setError(interpolate(messages[code] ?? m.login.errors.unknown, { host: new URL(API_ORIGIN).host }));
    } finally {
      operation.end();
    }
  }

  return (
    <main className="bw-login">
      <div className="bw-login-card">
        <div className="bw-login-top">
          <div className="bw-brand"><BrandMark /><span>BillieWeather</span></div>
          <label className="bw-login-language"><span className="bw-visually-hidden">{m.login.language}</span><LanguageSelect id="login-language" /></label>
        </div>
        {flow ? (
          <>
            <button type="button" className="bw-link-button bw-register-back" onClick={() => { void stopCarrying(flow); void cancelGoogle(flow); setFlow(null); }}>
              <span aria-hidden="true">←</span> {m.register.back}
            </button>
            <GoogleSignInFlow flow={flow} passwordless onExit={(message) => { setFlow(null); setError(message); }}
              onSignInInstead={(address) => { setFlow(null); setEmail(address); }} />
          </>
        ) : <>
        {back && <button type="button" className="bw-link-button bw-register-back" disabled={busy} onClick={back.onClick}><span aria-hidden="true">←</span> {back.label}</button>}
        <span className="bw-eyebrow">{m.login.tagline}</span>
        <h1>{m.login.heading}</h1>
        <p className="bw-muted">{note ?? m.login.intro}</p>
        {googleReady && (
          <div className="bw-register-google">
            <GoogleButton pending={operation.active === "google"} loadingLabel={m.register.googleSignIn.signIn} disabled={busy} onClick={() => void beginGoogle()} describedBy="login-google-help">
              {m.register.googleSignIn.signIn}
            </GoogleButton>
            <small id="login-google-help" className="bw-muted">{m.register.googleSignIn.help}</small>
            <p className="bw-register-divider"><span>{m.register.googleSignIn.orEmail}</span></p>
          </div>
        )}
        <form ref={form} onSubmit={submit} className="bw-login-form" noValidate>
          <label className="bw-field"><span>{m.login.email}</span>
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} {...problem} />
          </label>
          <label className="bw-field"><span>{m.login.password}</span>
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} {...problem} />
          </label>
          {error && <InlineFeedback tone="error" id="login-error">{error}</InlineFeedback>}
          <AsyncButton type="submit" className="bw-button bw-button-dark" pending={busy} outcome={error ? "error" : undefined} loadingLabel={copy.signIn} disabled={!ready}>{m.login.submit}</AsyncButton>
          <SlowFeedback pending={busy} label={copy.signIn} />
        </form>
        <div className="bw-login-links">
          {onCreateAccount && <button type="button" className="bw-link-button" disabled={busy} onClick={onCreateAccount}>{m.login.createAccount}</button>}
          <button type="button" className="bw-link-button" onClick={() => openExternal(websiteUrl("/users/password/new", locale))}>{m.login.forgot}</button>
        </div>
        </>}
      </div>
      <p className="bw-login-footer">{m.footer}</p>
    </main>
  );
}
