import { AsyncButton, InlineFeedback, SlowFeedback, useInteractionCopy, useOperation } from "../components/Interaction";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { interpolate, LanguageSelect, useI18n } from "../i18n";
import { useAccount } from "../hooks/useAccount";
import { API_ORIGIN, AccountError, websiteUrl } from "../services/account";
import { openExternal } from "../services/session";
import { BrandMark } from "../components/BrandMark";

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
  // The fields are off while signing in, which drops focus: continue where the problem is.
  useEffect(() => {
    if (error && !busy) form.current?.querySelector<HTMLInputElement>(needsOtp ? "[autocomplete=one-time-code]" : "[type=password]")?.focus();
  }, [error, busy, needsOtp]);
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
      if (code === "otp_required") setNeedsOtp(true);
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
        <span className="bw-eyebrow">{m.login.tagline}</span>
        <h1>{m.login.heading}</h1>
        <p className="bw-muted">{m.login.intro}</p>
        <form ref={form} onSubmit={submit} className="bw-login-form" noValidate>
          <label className="bw-field"><span>{m.login.email}</span>
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} {...problem} />
          </label>
          <label className="bw-field"><span>{m.login.password}</span>
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} {...problem} />
          </label>
          {needsOtp && (
            <label className="bw-field"><span>{m.login.otp}</span>
              <input inputMode="numeric" autoComplete="one-time-code" value={otp} onChange={(e) => setOtp(e.target.value)} disabled={busy} autoFocus {...problem} />
              <small>{m.login.otpHelp}</small>
            </label>
          )}
          {error && <InlineFeedback tone="error" id="login-error">{error}</InlineFeedback>}
          <AsyncButton type="submit" className="bw-button bw-button-dark" pending={busy} outcome={error ? "error" : undefined} loadingLabel={copy.signIn} disabled={!ready}>{m.login.submit}</AsyncButton>
          <SlowFeedback pending={busy} label={copy.signIn} />
        </form>
        <div className="bw-login-links">
          {onCreateAccount && <button type="button" className="bw-link-button" disabled={busy} onClick={onCreateAccount}>{m.login.createAccount}</button>}
          <button type="button" className="bw-link-button" onClick={() => openExternal(websiteUrl("/users/password/new", locale))}>{m.login.forgot}</button>
        </div>
      </div>
      <p className="bw-login-footer">{m.footer}</p>
    </main>
  );
}
