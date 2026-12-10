import { AnimatedLoading, AsyncButton, InlineFeedback, useInteractionCopy, useOperation } from "../components/Interaction";
// Create an account inside the app (macOS, Windows, iOS, Android: one implementation).
// Talks to the identity service (services/registration.ts) and then signs in through the existing
// account flow (useAccount().signIn / signInWithGoogle), so the account-bound local database logic is
// unchanged: a new account gets its own owner key and never opens another account's financial data.
// Nothing financial is read or sent here. GoogleSignInFlow is shared with the sign-in page (Login.tsx).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { BrandMark } from "../components/BrandMark";
import { SearchableSelect } from "../components/SearchableSelect";
import { GoogleButton } from "../components/GoogleSignIn";
import { useAccount } from "../hooks/useAccount";
import { AccountError } from "../services/account";
import { interpolate, LanguageSelect, useI18n } from "../i18n";
import { GLOBAL_CITIZEN, OTHER, regionOptions, REGION_CODES } from "../services/regions";
import {
  cancelGoogle, cancelRegistration, completeGoogle, completeRegistration, fetchIdentityConfig, googleAssertion, googleStatus, IDENTITY_ORIGIN, isAppClient, linkGoogle, type MailDelivery, normalizeRegistrationCode, RegistrationError,
  redeemGoogle, registrationStatus, resendLink, startGoogle, startRegistration, verifyRegistrationCode, type GoogleFlow, type GoogleStatus, type PendingRegistration,
} from "../services/registration";
import { abandonDelivery, carryBrowserReturn, carryReturn, googleDelivery, openGoogle, prepareDelivery, stopCarrying, takeBrowserReturn } from "../services/googleFlow";
import { openExternal } from "../services/session";
import { NICKNAME_MAX, normalizeNickname, validateNickname } from "../services/profile";
import "./Register.css";

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
const RESEND_SECONDS = 60;
const POLL_MS = 2000;
const STATUS_POLL_MS = 3000;
const WEBSITE = "https://billieweather.com";
// The same rule as Devise (config.email_regexp); the server re-checks everything.
const EMAIL = /^[^@ \t\r\n\f\v]+@[^@ \t\r\n\f\v]+$/;

export type FieldErrors = Record<string, string[]>;

export interface SignUpValues { nickname: string; region: string; email: string; password: string; confirmation: string }

/** Client-side checks mirroring the server, so most mistakes are caught before anything is sent. */
export function validateSignUp(values: SignUpValues, { email = true, password = true }: { email?: boolean; password?: boolean } = {}): FieldErrors {
  const errors: FieldErrors = {};
  if (email) {
    const address = values.email.trim();
    if (!address) errors.email = ["blank"];
    else if (address.length > 254 || !EMAIL.test(address)) errors.email = ["invalid"];
  }
  if (password) {
    if (!values.password) errors.password = ["blank"];
    else if ([...values.password].length < PASSWORD_MIN) errors.password = ["too_short"];
    else if ([...values.password].length > PASSWORD_MAX) errors.password = ["too_long"];
    if (values.confirmation !== values.password) errors.password_confirmation = ["mismatch"];
  }
  // Country / Region is optional ("" = Not set); only an unknown code is rejected.
  if (values.region && values.region !== GLOBAL_CITIZEN && values.region !== OTHER && !REGION_CODES.includes(values.region)) errors.usage_region = ["inclusion"];
  // Required for every new account (email and Google alike); any language, not unique.
  const nickname = validateNickname(values.nickname);
  if (nickname) errors.nickname = [nickname];
  return errors;
}

/** Email sign-up: only an email and a password (the nickname and region are chosen after the first sign-in). */
export function validateEmailSignUp(values: Pick<SignUpValues, "email" | "password">): FieldErrors {
  const errors: FieldErrors = {};
  const address = values.email.trim();
  if (!address) errors.email = ["blank"];
  else if (address.length > 254 || !EMAIL.test(address)) errors.email = ["invalid"];
  if (!values.password) errors.password = ["blank"];
  else if ([...values.password].length < PASSWORD_MIN) errors.password = ["too_short"];
  else if ([...values.password].length > PASSWORD_MAX) errors.password = ["too_long"];
  return errors;
}

type Step =
  | { kind: "form" }
  | { kind: "google"; flow: GoogleFlow }
  | { kind: "signing-in"; email: string }
  | { kind: "created"; email: string };

/** Email ownership, tracked inline on the "form" step rather than as a separate screen: the Verify
 * Email button starts it, the person types the emailed code here (the registering client must prove the
 * mailbox itself: a link opened on some other device proves nothing), the client also polls in the
 * background (website: the link opened in this same browser), and only "verified" enables Sign Up —
 * nothing here creates an account or signs anyone in. "expired" with `reason: "attempts"`: the
 * service ended the registration after too many wrong codes. */
type EmailVerification =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "pending"; pending: PendingRegistration }
  | { kind: "verified"; pending: PendingRegistration }
  | { kind: "expired"; reason?: "attempts" };

/** What the code field keeps: no spaces or hyphens ("1234 5678" and "1234-5678" paste as 8 digits), at most 8 characters. */
const CODE_LENGTH = 8;
const typedCode = (value: string) => value.replace(/[\s-]+/g, "").slice(0, CODE_LENGTH);

const FIELD_ORDER = ["nickname", "usage_region", "email", "password", "password_confirmation"];

export function Register({ onBack }: { onBack: (email?: string) => void }) {
  const { m, locale } = useI18n();
  const r = m.register;
  const { signIn } = useAccount();
  // Back from Google in a plain browser (the "browser" delivery): resume that flow's waiting screen.
  const resumed = useGoogleBrowserReturn();
  const [step, setStep] = useState<Step>(() => (resumed ? { kind: "google", flow: resumed } : { kind: "form" }));
  const [verification, setVerification] = useState<EmailVerification>({ kind: "idle" });
  const [values, setValues] = useState<SignUpValues>({ nickname: "", region: "", email: "", password: "", confirmation: "" });
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const copy = useInteractionCopy();
  const op = useOperation();
  const busy = op.active !== null;
  const [google, setGoogle] = useState(false);
  const [passwordless, setPasswordless] = useState(false);
  const [closed, setClosed] = useState(false);
  const [emailClosed, setEmailClosed] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [resendsLeft, setResendsLeft] = useState(4);
  const [now, setNow] = useState(() => Date.now());
  // The emailed code (identity service with `verification: "link_code"`). Never persisted.
  const [codeVerification, setCodeVerification] = useState(false);
  const [code, setCode] = useState("");
  const [codeProblem, setCodeProblem] = useState<string | null>(null);
  const codeId = useId();
  const codeInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const firstRender = useRef(true);

  const set = (name: keyof SignUpValues) => (value: string) => setValues((current) => ({ ...current, [name]: value }));

  // Whether the account service answers. When it doesn't, say why (and offer a retry) before the
  // person fills in the form; the form still works and re-checks on submit.
  const [service, setService] = useState<"checking" | "ready" | RegistrationError>("checking");
  // "outbox"/"memory" only on a development identity service: the link is NOT emailed, so say so.
  const [delivery, setDelivery] = useState<MailDelivery | null>(null);
  const checkService = useCallback(() => {
    let cancelled = false;
    setService("checking");
    fetchIdentityConfig(googleDelivery()).then((config) => {
      if (cancelled) return;
      setGoogle(config.googleAvailable);
      setPasswordless(config.googleSignIn);
      setClosed(!config.registrationOpen);
      setEmailClosed(!config.emailRegistrationOpen);
      setDelivery(config.mailDelivery);
      setCodeVerification(config.codeVerification);
      setService("ready");
    }).catch((caught: unknown) => {
      if (!cancelled) setService(caught instanceof RegistrationError ? caught : new RegistrationError("unknown"));
    });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => checkService(), [checkService]);

  // Move focus to the new screen's heading, so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    heading.current?.focus();
  }, [step.kind]);

  useEffect(() => {
    if (verification.kind !== "pending") return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [verification.kind]);

  // Waits for the service to report the address verified, then shows the checkmark and enables Sign Up.
  // With codes that happens through confirmCode below or, on the website, when the link is opened in this
  // same browser; an older service verifies when the link is opened anywhere. Never creates the account or
  // signs anyone in by itself — only an explicit Sign Up click (submitForm) does that, through completeRegistration.
  useEffect(() => {
    if (verification.kind !== "pending") return;
    const pending = verification.pending;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const state = await registrationStatus(pending);
        if (stopped) return;
        if (state.status === "verified") { stopped = true; setVerification({ kind: "verified", pending }); return; }
        if (state.status === "completed") { stopped = true; void finish(pending.email, values.password); return; }
        if (state.status === "pending") setResendsLeft(state.resendsRemaining);
        else { stopped = true; setVerification({ kind: "expired" }); return; }
      } catch (caught) {
        if (stopped) return;
        if (caught instanceof RegistrationError && caught.code === "not_found") { stopped = true; setVerification({ kind: "expired" }); return; }
      }
      if (!stopped) timer = setTimeout(() => void poll(), STATUS_POLL_MS);
    };
    timer = setTimeout(() => void poll(), STATUS_POLL_MS);
    const onFocus = () => { clearTimeout(timer); void poll(); };
    window.addEventListener("focus", onFocus);
    return () => { stopped = true; clearTimeout(timer); window.removeEventListener("focus", onFocus); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verification]);

  const errorText = useCallback((caught: unknown): string => {
    const failure = caught instanceof RegistrationError ? caught : new RegistrationError("unknown");
    const table = r.errors as Record<string, string>;
    const text = table[failure.code] ?? r.errors.unknown;
    return interpolate(text, { remaining: failure.attemptsRemaining ?? 0, seconds: failure.retryAfter ?? RESEND_SECONDS, host: new URL(IDENTITY_ORIGIN).host });
  }, [r]);

  const fieldText = (field: string, problem: string) => {
    if (field === "nickname") return (m.personal.nickname.errors as Record<string, string>)[problem] ?? r.fix;
    const table = r.fields as Record<string, string>;
    return interpolate(table[`${field}_${problem}`] ?? r.fix, { min: PASSWORD_MIN, max: PASSWORD_MAX });
  };

  /** Shows field errors and moves focus to the first one. */
  const showFields = (errors: FieldErrors) => {
    setFieldErrors(errors);
    const first = FIELD_ORDER.find((field) => errors[field]?.length);
    if (first) {
      setError(r.fix);
      setTimeout(() => formRef.current?.querySelector<HTMLElement>(`[data-field="${first}"]`)?.focus(), 0);
    }
  };

  const handleFailure = (caught: unknown) => {
    if (caught instanceof RegistrationError && caught.code === "invalid" && Object.keys(caught.fields).length) {
      showFields(caught.fields);
      return;
    }
    setError(errorText(caught));
  };

  const reset = () => { setError(null); setNotice(null); setFieldErrors({}); };

  /** The account exists: sign in through the existing account flow (Rails session token). */
  const finish = async (email: string, password: string) => {
    setStep({ kind: "signing-in", email });
    try {
      await signIn(email, password);
      // Signed in: the app replaces this screen. The password is dropped with this component.
    } catch {
      setValues((current) => ({ ...current, password: "", confirmation: "" }));
      setStep({ kind: "created", email });
    }
  };

  // --- email + password ------------------------------------------------------------------------

  /** The "Verify Email" button: starts (or restarts) proving ownership of the current address.
   * Never enables Sign Up by itself — only a later "verified" status from polling does that. */
  async function verifyEmail() {
    reset();
    const errors = validateEmailSignUp(values);
    if (Object.keys(errors).length) return showFields(errors);
    if (!op.begin("verify")) return;
    setVerification({ kind: "sending" });
    try {
      const started = await startRegistration({ email: values.email.trim(), password: values.password, locale });
      if (started.kind === "created") {
        // Development bypass (EMAIL_VERIFICATION_REQUIRED=false): the account exists already; sign in.
        await finish(started.account.email, values.password);
        return;
      }
      setResendAt(Date.parse(started.pending.resendAvailableAt) || Date.now() + RESEND_SECONDS * 1000);
      setResendsLeft(started.pending.resendsRemaining);
      setCode("");
      setCodeProblem(null);
      setVerification({ kind: "pending", pending: started.pending });
    } catch (caught) {
      setVerification({ kind: "idle" });
      if (caught instanceof RegistrationError && caught.code === "mail_rejected") showFields({ email: ["rejected"] });
      handleFailure(caught);
    } finally {
      op.end();
    }
  }

  /** The Sign Up button: only reachable once `verification.kind === "verified"`. Creates the account
   * through the registering client's own explicit action, then signs in exactly as any sign-in does. */
  async function submitForm(event: FormEvent) {
    event.preventDefault();
    reset();
    if (verification.kind !== "verified") return; // the button is disabled until then; defensive only
    const pending = verification.pending;
    const errors = validateEmailSignUp(values);
    if (Object.keys(errors).length) return showFields(errors);
    if (!op.begin("register")) return;
    try {
      await completeRegistration(pending);
      await finish(pending.email, values.password);
    } catch (caught) {
      // Another tab/device with the same secret already clicked Sign Up: the account exists, sign in to it.
      if (caught instanceof RegistrationError && caught.code === "already_completed") { await finish(pending.email, values.password); return; }
      handleFailure(caught);
    } finally {
      op.end();
    }
  }

  /** "Confirm code" (or Enter in the code field): this client proves the mailbox with the emailed code.
   * A wrong code keeps the registration and says how many attempts are left; the service ends it after
   * too many. An address that already has an account behaves like any wrong code: nothing here tells them apart. */
  async function confirmCode() {
    if (verification.kind !== "pending") return;
    const pending = verification.pending;
    reset();
    const refocus = () => setTimeout(() => { codeInput.current?.focus(); codeInput.current?.select(); }, 0);
    if (!normalizeRegistrationCode(code)) { setCodeProblem(r.check.codeInvalid); refocus(); return; }
    if (!op.begin("code")) return;
    setCodeProblem(null);
    // Only while this registration is still the pending one (the status poll may have moved on meanwhile).
    const settle = (next: EmailVerification) => setVerification((current) => (current.kind === "pending" && current.pending === pending ? next : current));
    try {
      const outcome = await verifyRegistrationCode(pending, code);
      setCode("");
      if (outcome === "completed") { await finish(pending.email, values.password); return; }
      settle({ kind: "verified", pending });
    } catch (caught) {
      const failure = caught instanceof RegistrationError ? caught : new RegistrationError("unknown");
      if (failure.code === "invalid_code") {
        setCode("");
        setCodeProblem(failure.attemptsRemaining === null ? r.check.codeWrong : `${r.check.codeWrong} ${interpolate(r.check.codeAttempts, { remaining: failure.attemptsRemaining })}`);
        refocus();
      } else if (failure.code === "invalid") { setCodeProblem(r.check.codeInvalid); refocus(); }
      else if (failure.code === "too_many_attempts") { setCode(""); settle({ kind: "expired", reason: "attempts" }); }
      else if (failure.code === "registration_expired" || failure.code === "not_found") { setCode(""); settle({ kind: "expired" }); }
      else setError(errorText(failure));
    } finally {
      op.end();
    }
  }

  async function resend() {
    if (verification.kind !== "pending") return;
    const pending = verification.pending;
    reset();
    if (!op.begin("resend")) return;
    try {
      const next = await resendLink(pending);
      setResendAt(Date.parse(next.resendAvailableAt) || Date.now() + RESEND_SECONDS * 1000);
      setResendsLeft(next.resendsRemaining);
      // The code from the earlier email stopped working with it.
      setCode("");
      setCodeProblem(null);
      setNotice(codes ? r.check.resentCode : r.check.resent);
    } catch (caught) {
      const code = caught instanceof RegistrationError ? caught.code : "unknown";
      if (code === "already_confirmed") { setVerification({ kind: "verified", pending }); return; }
      if (code === "registration_expired" || code === "not_found") { setVerification({ kind: "expired" }); return; }
      if (code === "resend_too_soon" && caught instanceof RegistrationError && caught.retryAfter) { setResendAt(Date.now() + caught.retryAfter * 1000); return; }
      if (code === "resend_limit") { setResendsLeft(0); setError(r.check.resendLimit); return; }
      setError(errorText(caught));
    } finally {
      op.end();
    }
  }

  /** "Change email" (or the user editing the email field after a verification started): invalidates
   * whatever was pending or already verified for the old address. The new address needs its own. */
  const invalidateVerification = () => {
    if (verification.kind === "pending" || verification.kind === "verified") void cancelRegistration(verification.pending);
    if (verification.kind !== "idle") setVerification({ kind: "idle" });
  };

  const changeEmail = () => {
    invalidateVerification();
    reset();
    setValues((current) => ({ ...current, password: "", confirmation: "" }));
  };

  const onEmailChange = (value: string) => {
    if (verification.kind !== "idle" && verification.kind !== "sending") invalidateVerification();
    set("email")(value);
  };

  /** The registration row's password hash was fixed when "Verify Email" was sent (register()); editing
   * the field afterward must not let Sign Up complete with that old hash while signing in with this new
   * value. Mirrors onEmailChange: invalidate whatever was pending or verified, the same as changeEmail(). */
  const onPasswordChange = (value: string) => {
    if (verification.kind !== "idle" && verification.kind !== "sending") invalidateVerification();
    set("password")(value);
  };

  // --- Google ----------------------------------------------------------------------------------

  async function beginGoogle() {
    reset();
    if (!op.begin("google")) return;
    try {
      const flow = await launchGoogle(locale);
      setStep({ kind: "google", flow });
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      op.end();
    }
  }

  const backToForm = (message: string | null) => {
    setStep({ kind: "form" });
    setFieldErrors({});
    setNotice(null);
    setError(message);
  };

  // --- rendering -------------------------------------------------------------------------------

  const messages = (
    <>
      {error && <InlineFeedback tone="error">{error}</InlineFeedback>}
      {notice && <InlineFeedback tone="success">{notice}</InlineFeedback>}
    </>
  );
  const fieldProps = (field: string) => ({ field, errors: (fieldErrors[field] ?? []).map((problem) => fieldText(field, problem)) });
  const backButton = (
    <button type="button" className="bw-link-button bw-register-back" disabled={busy} onClick={() => {
      if (step.kind === "google") { void stopCarrying(step.flow); void cancelGoogle(step.flow); }
      onBack(step.kind === "created" ? step.email : undefined);
    }}>
      <span aria-hidden="true">←</span> {r.back}
    </button>
  );

  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  // The service said it takes codes: in its configuration, or in its answer to this registration.
  const codes = verification.kind === "pending" && (codeVerification || verification.pending.codeVerification);
  const verifyDisabled = busy || closed || emailClosed || verification.kind === "pending" || verification.kind === "verified";

  let body: ReactNode;
  if (step.kind === "form") {
    body = (
      <>
        <h1 ref={heading} tabIndex={-1}>{r.heading}</h1>
        <p className="bw-muted">{r.intro}</p>
        {google && (
          <div className="bw-register-google">
            <GoogleButton pending={op.active === "google"} loadingLabel={copy.google} disabled={busy || closed} onClick={() => void beginGoogle()} describedBy="register-google-help">
              {r.googleButton}
            </GoogleButton>
            <small id="register-google-help" className="bw-muted">{passwordless ? r.googleSignIn.help : r.googleHelp}</small>
            {!emailClosed && <p className="bw-register-divider"><span>{r.or}</span></p>}
          </div>
        )}
        <form ref={formRef} onSubmit={submitForm} className="bw-login-form" noValidate aria-describedby="register-privacy">
          {messages}
          {closed && <p className="bw-message bw-message-warn" role="status">{r.errors.registration_closed}</p>}
          {!closed && emailClosed && <p className="bw-message bw-message-warn" role="status">{google ? r.errors.email_unavailable : r.errors.registration_closed}</p>}
          {service instanceof RegistrationError && !error && (
            <p className="bw-message bw-message-warn" role="status">
              {errorText(service)}{" "}
              <button type="button" className="bw-link-button" onClick={() => { checkService(); }}>{r.retry}</button>
            </p>
          )}
          <div className="bw-register-email-row">
            <TextField label={r.email} type="email" value={values.email} onChange={onEmailChange} autoComplete="email" inputMode="email" placeholder={r.emailPlaceholder} required
              disabled={busy || emailClosed || verification.kind === "verified"} {...fieldProps("email")} />
            <AsyncButton type="button" className="bw-button bw-button-outline bw-register-verify-button" disabled={verifyDisabled} pending={verification.kind === "sending"}
              loadingLabel={r.verifyingEmail} onClick={() => void verifyEmail()}>
              {r.verifyEmail}
            </AsyncButton>
          </div>
          {verification.kind === "verified" && (
            <p className="bw-register-verified bw-message bw-message-ok" role="status" aria-live="polite">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
              {" "}{r.emailVerified}
            </p>
          )}
          {verification.kind === "pending" && (
            <div className="bw-register-pending">
              <div role="status" aria-live="polite">
                <p className="bw-muted">{r.check.sentTo} {verification.pending.email}</p>
                <p className="bw-muted bw-register-progress"><AnimatedLoading /> {!codes ? r.check.instructions : isAppClient() ? r.check.instructionsCodeApp : r.check.instructionsCode}</p>
              </div>
              {codes && (
                <div className="bw-field bw-register-code">
                  <label htmlFor={codeId}>{r.check.codeLabel}</label>
                  <div className="bw-register-code-row">
                    {/* Enter confirms the code; it must not submit the surrounding sign-up form. */}
                    <input ref={codeInput} id={codeId} data-field="code" className="bw-code-input" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*"
                      value={code} onChange={(event) => { setCode(typedCode(event.target.value)); setCodeProblem(null); }}
                      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void confirmCode(); } }}
                      disabled={busy} spellCheck={false} autoCapitalize="none" autoCorrect="off"
                      aria-invalid={codeProblem !== null || undefined} aria-describedby={`${codeId}-status`} />
                    <AsyncButton type="button" className="bw-button bw-button-dark" disabled={busy} pending={op.active === "code"} loadingLabel={r.check.confirmingCode} onClick={() => void confirmCode()}>
                      {r.check.confirmCode}
                    </AsyncButton>
                  </div>
                  <small id={`${codeId}-status`} className={codeProblem ? "bw-field-error" : undefined} role="status" aria-live="polite">{codeProblem}</small>
                </div>
              )}
              {(delivery === "outbox" || delivery === "memory") && <p className="bw-register-dev-notice" role="note">{r.check.devOutbox}</p>}
              <div className="bw-register-actions">
                <AsyncButton type="button" pending={op.active === "resend"} loadingLabel={copy.resend} className="bw-button bw-button-outline" disabled={busy || wait > 0 || resendsLeft <= 0} onClick={() => void resend()}>
                  {wait > 0 ? interpolate(r.check.resendIn, { seconds: wait }) : r.check.resend}
                </AsyncButton>
              </div>
              <p className="bw-muted bw-register-note">{r.check.spam}</p>
            </div>
          )}
          {verification.kind === "expired" && (
            <p className="bw-message bw-message-warn" role="status" aria-live="polite">
              {verification.reason === "attempts" ? r.check.codeEnded : r.check.expired}{" "}
              <button type="button" className="bw-link-button" disabled={busy} onClick={() => setVerification({ kind: "idle" })}>{r.check.startAgain}</button>
            </p>
          )}
          {(verification.kind === "pending" || verification.kind === "verified") && (
            <button type="button" className="bw-link-button" disabled={busy} onClick={changeEmail}>{r.check.changeEmail}</button>
          )}
          <PasswordField label={r.password} help={interpolate(r.passwordHelp, { min: PASSWORD_MIN })} placeholder={r.passwordPlaceholder} value={values.password} onChange={onPasswordChange} autoComplete="new-password" disabled={busy || emailClosed} {...fieldProps("password")} />
          <AsyncButton type="submit" className="bw-button bw-button-dark" disabled={busy || closed || emailClosed || verification.kind !== "verified"} pending={op.active === "register"} loadingLabel={copy.register}>{r.submit}</AsyncButton>
          <p className="bw-muted bw-register-legal"><LegalText template={r.legal} terms={r.terms} privacy={r.privacyPolicy} /></p>
        </form>
        <p className="bw-muted bw-register-privacy" id="register-privacy">{r.privacy}</p>
        <p className="bw-register-switch">{r.haveAccount} <button type="button" className="bw-link-button" onClick={() => onBack(values.email.trim() || undefined)}>{r.signIn}</button></p>
      </>
    );
  } else if (step.kind === "google") {
    body = <GoogleSignInFlow flow={step.flow} passwordless={passwordless} initialNickname={values.nickname} initialRegion={values.region}
      onExit={backToForm} onSignInInstead={(email) => onBack(email)} />;
  } else if (step.kind === "signing-in") {
    body = (
      <>
        <div className="bw-register-icon bw-register-icon-ok" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
        </div>
        <h1 ref={heading} tabIndex={-1}>{r.done.heading}</h1>
        <p className="bw-muted">{r.done.body}</p>
        <p className="bw-register-progress" role="status"><AnimatedLoading /> {r.done.signingIn}</p>
      </>
    );
  } else {
    body = (
      <>
        <h1 ref={heading} tabIndex={-1}>{r.done.heading}</h1>
        <p className="bw-message bw-message-ok" role="status">{r.done.signInFailed}</p>
        <button type="button" className="bw-button bw-button-dark" onClick={() => onBack(step.email)}>{r.done.signIn}</button>
      </>
    );
  }

  return (
    <main className="bw-login bw-register">
      <div className="bw-login-card">
        <div className="bw-login-top">
          <div className="bw-brand"><BrandMark /><span>BillieWeather</span></div>
          <label className="bw-login-language"><span className="bw-visually-hidden">{m.login.language}</span><LanguageSelect id="register-language" /></label>
        </div>
        {step.kind !== "signing-in" && backButton}
        {body}
      </div>
      <p className="bw-login-footer">{m.footer}</p>
    </main>
  );
}

/** "By creating an account, you agree to our {terms} and {privacy}." with both opening in the system browser. */
function LegalText({ template, terms, privacy }: { template: string; terms: string; privacy: string }) {
  const parts = template.split(/(\{terms\}|\{privacy\})/);
  return (
    <>
      {parts.map((part, index) => part === "{terms}"
        ? <a key={index} href={`${WEBSITE}/terms`} onClick={(event) => { event.preventDefault(); void openExternal(`${WEBSITE}/terms`); }}>{terms}</a>
        : part === "{privacy}"
          ? <a key={index} href={`${WEBSITE}/privacy`} onClick={(event) => { event.preventDefault(); void openExternal(`${WEBSITE}/privacy`); }}>{privacy}</a>
          : part)}
    </>
  );
}

// --- fields ------------------------------------------------------------------------------------

interface FieldBase { label: string; value: string; onChange: (value: string) => void; field: string; errors: string[]; help?: string; disabled?: boolean }

function describedBy(id: string, help?: string, errors: string[] = []) {
  return [help ? `${id}-help` : "", errors.length ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
}

function FieldMessages({ id, help, errors }: { id: string; help?: string; errors: string[] }) {
  return (
    <>
      {help && <small id={`${id}-help`}>{help}</small>}
      {errors.length > 0 && <small id={`${id}-error`} className="bw-field-error">{errors.join(" ")}</small>}
    </>
  );
}

function TextField({ label, value, onChange, field, errors, help, disabled, type = "text", autoComplete, inputMode, maxLength, required, requiredLabel, placeholder, autoCapitalize = "none", className, autoFocus }: FieldBase & {
  type?: string; autoComplete?: string; inputMode?: "email" | "numeric" | "text"; maxLength?: number; required?: boolean; className?: string; autoFocus?: boolean;
  /** Shows a visual required marker, announced to screen readers as this text. */
  requiredLabel?: string; placeholder?: string; autoCapitalize?: "none" | "words";
}) {
  const id = useId();
  return (
    <div className="bw-field">
      <label htmlFor={id}>{label}{requiredLabel && <><span className="bw-required-mark" aria-hidden="true">*</span><span className="bw-visually-hidden"> ({requiredLabel})</span></>}</label>
      <input id={id} data-field={field} type={type} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete} inputMode={inputMode}
        maxLength={maxLength} required={required} disabled={disabled} className={className} autoFocus={autoFocus} spellCheck={false} autoCapitalize={autoCapitalize} placeholder={placeholder}
        aria-invalid={errors.length > 0 || undefined} aria-describedby={describedBy(id, help, errors)} />
      <FieldMessages id={id} help={help} errors={errors} />
    </div>
  );
}

/** The required nickname, with the same copy on every sign-up path. */
function NicknameField({ value, onChange, field, errors, disabled }: Omit<FieldBase, "label" | "help">) {
  const { m } = useI18n();
  const n = m.personal.nickname;
  return (
    <TextField label={n.label} requiredLabel={n.required} help={n.help} placeholder={n.placeholder} value={value} onChange={onChange} autoComplete="nickname"
      autoCapitalize="words" maxLength={NICKNAME_MAX} required disabled={disabled} field={field} errors={errors} />
  );
}

function PasswordField({ label, value, onChange, field, errors, help, disabled, autoComplete, placeholder }: FieldBase & { autoComplete: string; placeholder?: string }) {
  const { m } = useI18n();
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="bw-field">
      <label htmlFor={id}>{label}</label>
      <div className="bw-password">
        <input id={id} data-field={field} type={visible ? "text" : "password"} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete}
          maxLength={PASSWORD_MAX + 1} disabled={disabled} spellCheck={false} autoCapitalize="none" autoCorrect="off" placeholder={placeholder}
          aria-invalid={errors.length > 0 || undefined} aria-describedby={describedBy(id, help, errors)} />
        <button type="button" className="bw-password-toggle" aria-controls={id} aria-pressed={visible} aria-label={visible ? m.register.hide : m.register.show}
          title={visible ? m.register.hide : m.register.show} onClick={() => setVisible((shown) => !shown)} disabled={disabled}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />{visible && <path d="M3 3l18 18" />}
          </svg>
        </button>
      </div>
      <FieldMessages id={id} help={help} errors={errors} />
    </div>
  );
}

function RegionField({ value, onChange, field, errors, disabled }: Omit<FieldBase, "label" | "help">) {
  const { m, locale } = useI18n();
  const r = m.register;
  const id = useId();
  const options = useMemo(() => [{ value: "", label: r.regionNotSet }, ...regionOptions(locale, r.globalCitizen)
    .map(({ code, label }) => ({ value: code, label }))], [locale, r.globalCitizen, r.regionNotSet]);
  return (
    <div className="bw-field">
      <label htmlFor={id}>{r.region}</label>
      <SearchableSelect id={id} kind="region" options={options} data-field={field} value={value} onChange={onChange} autoComplete="country"
        disabled={disabled} aria-invalid={errors.length > 0 || undefined} aria-describedby={describedBy(id, r.regionHelp, errors)} />
      <FieldMessages id={id} help={r.regionHelp} errors={errors} />
    </div>
  );
}

// --- Google (shared with the sign-in page) --------------------------------------------------------

/** What googleFlow.ts does with a code that reached this device: redeem it (the binding check), or cancel the flow
 * when Google returned a refusal. The waiting screen (GoogleSignInFlow) reads the outcome from /status either way. */
const googleCarrier = (flow: GoogleFlow) => ({ redeem: (state: string, code: string) => redeemGoogle(flow, state, code), cancel: () => cancelGoogle(flow) });

/**
 * Starts a Google flow bound to this device (docs/architecture/google-sign-in-binding.md) and opens Google:
 * desktop and phones wait in the background for the code (loopback listener, app link) and open the system
 * browser; a plain browser leaves this page for Google through the identity service and comes back to it
 * (useGoogleBrowserReturn). Never falls back to an unbound flow: an older service is `google_unavailable`.
 */
export async function launchGoogle(locale: string): Promise<GoogleFlow> {
  const prepared = await prepareDelivery().catch(() => { throw new RegistrationError("google_unavailable"); });
  let flow: GoogleFlow;
  try {
    flow = await startGoogle(locale, prepared);
  } catch (caught) {
    await abandonDelivery(prepared);
    throw caught;
  }
  try {
    void carryReturn(flow, googleCarrier(flow));
    await openGoogle(flow);
  } catch {
    await stopCarrying(flow);
    void cancelGoogle(flow);
    throw new RegistrationError("google_unavailable");
  }
  return flow;
}

type BrowserReturn = NonNullable<ReturnType<typeof takeBrowserReturn>>;
// Read once per return (takeBrowserReturn removes it from the address and the tab's storage), kept here across
// React's development double render, and released once handed to the identity service.
let browserReturn: BrowserReturn | null = null;

/** A plain browser that just came back from Google for a flow this tab started: that flow (its code is redeemed in
 * the background), or null. Used by the Create Account and Sign In pages, whichever the app shows on return. */
export function useGoogleBrowserReturn(): GoogleFlow | null {
  if (!browserReturn) browserReturn = takeBrowserReturn();
  const [taken] = useState(browserReturn);
  useEffect(() => {
    if (!taken || browserReturn !== taken) return;
    browserReturn = null; // single use: later screens start fresh
    const flow = asGoogleFlow(taken.flow);
    if (flow) void carryBrowserReturn(taken, googleCarrier(flow));
  }, [taken]);
  return taken ? asGoogleFlow(taken.flow) : null;
}

/** The flow as openGoogle stored it in this tab (its verifier included), or null when the stored copy is unusable. */
function asGoogleFlow(stored: BrowserReturn["flow"]): GoogleFlow | null {
  return typeof stored.id === "string" && typeof stored.verifier === "string" && stored.id && stored.verifier ? stored : null;
}

type FlowStep =
  | { kind: "wait" }
  | { kind: "new"; email: string }
  | { kind: "link"; email: string }
  | { kind: "info"; email: string; message: string }
  | { kind: "signing-in" };

/**
 * After the system browser has opened Google: polls the identity service, then finishes for the outcome.
 * Passwordless (the identity service signs assertions): an already linked account signs in at once, a new
 * account only chooses its nickname and region, and an existing email account enters its password once to
 * connect Google. Each path ends with useAccount().signInWithGoogle (the same session as a password sign-in).
 * Without assertions (older service), the previous password-based flow is used.
 */
export function GoogleSignInFlow({ flow, passwordless, initialNickname = "", initialRegion = "", onExit, onSignInInstead }: {
  flow: GoogleFlow; passwordless: boolean; initialNickname?: string; initialRegion?: string;
  /** The flow ended without signing in (cancelled, expired, failed); the message explains why. */
  onExit: (message: string | null) => void;
  /** The person should sign in another way (two-factor account, existing link without assertions). */
  onSignInInstead: (email: string) => void;
}) {
  const { m } = useI18n();
  const r = m.register;
  const g = r.googleFlow as Record<string, string>;
  const gs = r.googleSignIn;
  const { signIn, signInWithGoogle } = useAccount();
  const copy = useInteractionCopy();
  const op = useOperation();
  const busy = op.active !== null;
  const [step, setStep] = useState<FlowStep>({ kind: "wait" });
  const [values, setValues] = useState<SignUpValues>({ nickname: initialNickname, region: initialRegion, email: "", password: "", confirmation: "" });
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const firstStep = useRef(true);
  const set = (name: keyof SignUpValues) => (value: string) => setValues((current) => ({ ...current, [name]: value }));

  useEffect(() => {
    if (firstStep.current) { firstStep.current = false; return; }
    heading.current?.focus();
  }, [step.kind]);

  const errorText = useCallback((caught: unknown): string => {
    const failure = caught instanceof RegistrationError ? caught : new RegistrationError("unknown");
    const text = (r.errors as Record<string, string>)[failure.code] ?? r.errors.unknown;
    return interpolate(text, { remaining: failure.attemptsRemaining ?? 0, seconds: failure.retryAfter ?? RESEND_SECONDS, host: new URL(IDENTITY_ORIGIN).host });
  }, [r]);

  /** Why Rails refused the assertion, in words. */
  const sessionText = useCallback((caught: unknown, created: boolean): string => {
    const code = caught instanceof AccountError ? caught.code : "unknown";
    if (code === "google_unavailable") return created ? gs.createdNoSession : gs.unavailable;
    if (code === "assertion_expired") return gs.assertionExpired;
    if (code === "locked") return g.locked;
    if (created) return gs.createdNoSession;
    if (code === "invalid_assertion") return gs.failed;
    return (m.login.errors as Record<string, string>)[code] ?? m.login.errors.unknown;
  }, [g, gs, m]);

  const withAssertion = useCallback(async (email: string, assertion: string, created: boolean) => {
    setStep({ kind: "signing-in" });
    try {
      await signInWithGoogle(assertion); // signed in: the app replaces this screen
    } catch (caught) {
      setStep({ kind: "info", email, message: sessionText(caught, created) });
    }
  }, [signInWithGoogle, sessionText]);

  const withPassword = useCallback(async (email: string, password: string) => {
    setStep({ kind: "signing-in" });
    try {
      await signIn(email, password);
    } catch {
      setStep({ kind: "info", email, message: r.done.signInFailed });
    }
  }, [signIn, r]);

  const onStatus = useCallback(async (status: GoogleStatus): Promise<boolean> => {
    if (status.status === "started") return false;
    if (status.status === "verified" && status.email) {
      const email = status.email;
      if (status.outcome === "new_account") setStep({ kind: "new", email });
      else if (status.outcome === "link_required") setStep({ kind: "link", email });
      else if (status.outcome === "already_linked") {
        if (!passwordless || status.sign_in_available === false) {
          setStep({ kind: "info", email, message: interpolate(r.googleFlow.existing, { email }) });
        } else {
          setStep({ kind: "signing-in" });
          try {
            const issued = await googleAssertion(flow);
            await withAssertion(issued.email, issued.assertion, false);
          } catch (caught) {
            const code = caught instanceof RegistrationError ? caught.code : "unknown";
            setStep({ kind: "info", email, message: g[code] ?? errorText(caught) });
          }
        }
      } else {
        // Google-specific reasons first, then the shared error texts (registration_closed while sign-up is closed).
        const reason = status.failure ?? "";
        setStep({ kind: "info", email, message: g[reason] ?? (r.errors as Record<string, string>)[reason] ?? r.googleFlow.account_unavailable });
      }
      return true;
    }
    const failed = passwordless ? gs : r.googleFlow;
    if (status.status === "cancelled") onExit(failed.cancelled);
    else if (status.status === "expired") onExit(failed.expired);
    else onExit(failed.failed);
    return true;
  }, [flow, passwordless, r, g, gs, errorText, onExit, withAssertion]);

  useEffect(() => {
    if (step.kind !== "wait") return;
    let stopped = false;
    let inFlight = false;
    const poll = async () => {
      if (stopped || inFlight) return;
      inFlight = true;
      try {
        const status = await googleStatus(flow);
        if (!stopped && status.status !== "started") { stopped = true; await onStatus(status); }
      } catch (caught) {
        // Offline for a moment: keep waiting. A flow the server no longer knows has ended.
        if (!stopped && caught instanceof RegistrationError && caught.code === "not_found") { stopped = true; onExit((passwordless ? gs : r.googleFlow).expired); }
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(poll, POLL_MS);
    window.addEventListener("focus", poll);
    void poll();
    return () => { stopped = true; clearInterval(timer); window.removeEventListener("focus", poll); };
  }, [step.kind, flow, onStatus, onExit, passwordless, gs, r]);

  const fieldText = (field: string, problem: string) => {
    if (field === "nickname") return (m.personal.nickname.errors as Record<string, string>)[problem] ?? r.fix;
    return interpolate((r.fields as Record<string, string>)[`${field}_${problem}`] ?? r.fix, { min: PASSWORD_MIN, max: PASSWORD_MAX, length: "" });
  };
  const fieldProps = (field: string) => ({ field, errors: (fieldErrors[field] ?? []).map((problem) => fieldText(field, problem)) });
  const showFields = (errors: FieldErrors) => {
    setFieldErrors(errors);
    const first = FIELD_ORDER.find((field) => errors[field]?.length);
    if (first) {
      setError(r.fix);
      setTimeout(() => formRef.current?.querySelector<HTMLElement>(`[data-field="${first}"]`)?.focus(), 0);
    }
  };
  const handleFailure = (caught: unknown) => {
    if (caught instanceof RegistrationError && caught.code === "invalid" && Object.keys(caught.fields).length) return showFields(caught.fields);
    setError(errorText(caught));
  };

  async function submitNew(event: FormEvent, email: string) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    const errors = validateSignUp(values, { email: false, password: !passwordless });
    if (Object.keys(errors).length) return showFields(errors);
    if (!op.begin("register")) return;
    try {
      const nickname = normalizeNickname(values.nickname) ?? "";
      const created = await completeGoogle(flow, passwordless ? { usageRegion: values.region, nickname }
        : { usageRegion: values.region, nickname, password: values.password, passwordConfirmation: values.confirmation });
      if (created.assertion) await withAssertion(created.email, created.assertion, true);
      else if (!passwordless) await withPassword(created.email, values.password);
      else setStep({ kind: "info", email, message: gs.createdNoSession });
    } catch (caught) {
      handleFailure(caught);
    } finally {
      op.end();
    }
  }

  async function submitLink(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    if (!values.password) return showFields({ password: ["blank"] });
    if (!op.begin("link")) return;
    try {
      const linked = await linkGoogle(flow, values.password);
      if (linked.assertion) await withAssertion(linked.email, linked.assertion, false);
      else await withPassword(linked.email, values.password);
    } catch (caught) {
      setValues((current) => ({ ...current, password: "" }));
      handleFailure(caught);
    } finally {
      op.end();
    }
  }

  const messages = error && <InlineFeedback tone="error">{error}</InlineFeedback>;

  if (step.kind === "wait") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1}>{r.googleFlow.waiting}</h1>
        <p className="bw-muted">{r.googleFlow.waitingIntro}</p>
        <p className="bw-register-progress" role="status"><AnimatedLoading /> {r.googleFlow.waiting}</p>
        <div className="bw-register-actions">
          {flow.delivery !== "browser" && <button type="button" className="bw-button bw-button-outline" onClick={() => void openGoogle(flow).catch(() => undefined)}>{r.googleFlow.reopen}</button>}
          <button type="button" className="bw-link-button" onClick={() => { void stopCarrying(flow); void cancelGoogle(flow); onExit((passwordless ? gs : r.googleFlow).cancelled); }}>{r.googleFlow.cancel}</button>
        </div>
      </>
    );
  }
  if (step.kind === "new") {
    const { email } = step;
    return (
      <>
        <h1 ref={heading} tabIndex={-1}>{r.googleFlow.newHeading}</h1>
        <p className="bw-muted">{interpolate(passwordless ? gs.newIntro : r.googleFlow.newIntro, { email })}</p>
        <form ref={formRef} onSubmit={(event) => void submitNew(event, email)} className="bw-login-form" noValidate>
          {messages}
          <NicknameField value={values.nickname} onChange={set("nickname")} disabled={busy} {...fieldProps("nickname")} />
          <RegionField value={values.region} onChange={set("region")} disabled={busy} {...fieldProps("usage_region")} />
          {!passwordless && <>
            <input type="email" value={email} autoComplete="username" readOnly hidden />
            <PasswordField label={r.password} help={interpolate(r.passwordHelp, { min: PASSWORD_MIN })} value={values.password} onChange={set("password")} autoComplete="new-password" disabled={busy} {...fieldProps("password")} />
            <PasswordField label={r.confirmPassword} value={values.confirmation} onChange={set("confirmation")} autoComplete="new-password" disabled={busy} {...fieldProps("password_confirmation")} />
          </>}
          <small className="bw-muted">{passwordless ? gs.passwordOptional : r.googleFlow.newWhy}</small>
          <AsyncButton type="submit" className="bw-button bw-button-dark" disabled={busy} pending={op.active === "register"} loadingLabel={copy.register}>{r.googleFlow.create}</AsyncButton>
        </form>
      </>
    );
  }
  if (step.kind === "link") {
    const { email } = step;
    return (
      <>
        <h1 ref={heading} tabIndex={-1}>{r.googleFlow.linkHeading}</h1>
        <p className="bw-muted">{interpolate(passwordless ? gs.linkPasswordIntro : r.googleFlow.linkIntro, { email })}</p>
        <form ref={formRef} onSubmit={(event) => void submitLink(event)} className="bw-login-form" noValidate>
          {messages}
          <input type="email" value={email} autoComplete="username" readOnly hidden />
          <PasswordField label={r.password} value={values.password} onChange={set("password")} autoComplete="current-password" disabled={busy} {...fieldProps("password")} />
          <AsyncButton type="submit" className="bw-button bw-button-dark" disabled={busy || !values.password} pending={op.active === "link"} loadingLabel={r.googleFlow.linking}>{r.googleFlow.link}</AsyncButton>
        </form>
      </>
    );
  }
  if (step.kind === "signing-in") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1}>{gs.signIn}</h1>
        <p className="bw-register-progress" role="status"><AnimatedLoading /> {gs.signingIn}</p>
      </>
    );
  }
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{gs.signIn}</h1>
      <p className="bw-message bw-message-warn" role="status">{step.message}</p>
      <button type="button" className="bw-button bw-button-dark" onClick={() => onSignInInstead(step.email)}>{r.signIn}</button>
    </>
  );
}
