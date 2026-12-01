import { AsyncButton, InlineFeedback, SlowFeedback, useInteractionCopy, useOperation } from "../components/Interaction";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { interpolate, LanguageSelect, useI18n } from "../i18n";
import { useAccount } from "../hooks/useAccount";
import { API_ORIGIN, AccountError, websiteUrl } from "../services/account";
import { openExternal } from "../services/session";
import { BrandMark } from "../components/BrandMark";
import { GoogleButton } from "../components/GoogleSignIn";
import { cancelGoogle, fetchIdentityConfig, RegistrationError, startGoogle, type GoogleFlow } from "../services/registration";
import { GoogleSignInFlow } from "./Register";

export function Login({ onCreateAccount, initialEmail = "" }: {
  /** Opens the in-app Create Account screen (pages/Register.tsx). */
  onCreateAccount?: () => void;
  initialEmail?: string;
} = {}) {
  const { m, locale } = useI18n();
  const { signIn } = useAccount();
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [needsOtp, setNeedsOtp] = useState(false);
  const copy = useInteractionCopy();
  const operation = useOperation();
  const busy = operation.active !== null;
  const [error, setError] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // Passwordless "Sign in with Google", offered only when the identity service can sign assertions.
  const [googleReady, setGoogleReady] = useState(false);
  const [flow, setFlow] = useState<GoogleFlow | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchIdentityConfig().then((config) => { if (!cancelled) setGoogleReady(config.googleSignIn); }, () => undefined);
    return () => { cancelled = true; };
  }, []);

  async function beginGoogle() {
    if (!operation.begin("google")) return;
    setError(null);
    setRejected(false);
    try {
      const started = await startGoogle(locale);
      await openExternal(started.authorizationUrl); // the system browser, never a WebView
      setFlow(started);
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
    if (error && !busy) form.current?.querySelector<HTMLInputElement>(needsOtp ? "[autocomplete=one-time-code]" : "[type=password]")?.focus();
  }, [error, busy, needsOtp]);
  // Leaves the code step and starts over; the password is not kept.
  function restart() {
    setNeedsOtp(false);
    setOtp("");
    setPassword("");
    setError(null);
    setRejected(false);
  }
  const ready = Boolean(email.trim() && password && (!needsOtp || otp.trim()));
  const problem = { "aria-describedby": error ? "login-error" : undefined, "aria-invalid": rejected || undefined };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    await attempt(email.trim(), password, needsOtp ? otp.trim() : undefined);
  }

  async function attempt(email: string, password: string, otpAttempt?: string) {
    if (!operation.begin("signIn")) return;
    setError(null);
    setRejected(false);
    try {
      await signIn(email, password, otpAttempt);
    } catch (caught) {
      const code = caught instanceof AccountError ? caught.code : "unknown";
      // A correct password for an account with two-factor turned on: continue to the separate code step.
      if (code === "otp_required" && !needsOtp) { setNeedsOtp(true); setOtp(""); return; }
      setRejected(code === "invalid_credentials" || code === "invalid_otp");
      const messages: Record<string, string> = {...m.login.errors, invalid_credentials: copy.invalid, timeout: copy.connection};
      setError(interpolate(messages[code] ?? m.login.errors.unknown, { host: new URL(API_ORIGIN).host }));
      setPassword(code === "otp_required" || code === "invalid_otp" ? password : "");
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
            <button type="button" className="bw-link-button bw-register-back" onClick={() => { void cancelGoogle(flow); setFlow(null); }}>
              <span aria-hidden="true">←</span> {m.register.back}
            </button>
            <GoogleSignInFlow flow={flow} passwordless onExit={(message) => { setFlow(null); setError(message); }}
              onSignInInstead={(address) => { setFlow(null); setEmail(address); }} />
          </>
        ) : <>
        {needsOtp ? (
          <>
            <button type="button" className="bw-link-button bw-register-back" disabled={busy} onClick={restart}>
              <span aria-hidden="true">←</span> {m.login.otpBack}
            </button>
            <h1>{m.login.otpHeading}</h1>
            <p className="bw-muted">{interpolate(m.login.otpIntro, { email: email.trim() })}</p>
            <form ref={form} onSubmit={submit} className="bw-login-form" noValidate>
              <label className="bw-field"><span>{m.login.otp}</span>
                <input inputMode="numeric" autoComplete="one-time-code" value={otp} onChange={(e) => setOtp(e.target.value)} disabled={busy} autoFocus {...problem} />
                <small>{m.login.otpHelp}</small>
              </label>
              {error && <InlineFeedback tone="error" id="login-error">{error}</InlineFeedback>}
              <AsyncButton type="submit" className="bw-button bw-button-dark" pending={busy} outcome={error ? "error" : undefined} loadingLabel={copy.signIn} disabled={!ready}>{m.login.otpSubmit}</AsyncButton>
              <SlowFeedback pending={busy} label={copy.signIn} />
            </form>
          </>
        ) : <>
        <span className="bw-eyebrow">{m.login.tagline}</span>
        <h1>{m.login.heading}</h1>
        <p className="bw-muted">{m.login.intro}</p>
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
        </>}
      </div>
      <p className="bw-login-footer">{m.footer}</p>
    </main>
  );
}
