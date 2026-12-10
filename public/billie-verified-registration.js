// Website sign-up with email verification (docs/architecture/email-verification.md).
//
// 1. "Verify email" (not the form submit) registers with the Identity service; nothing is created yet.
// 2. While pending: a field for the 8-digit code from the email, resend (60 s cooldown), change email, and a
//    status poll with the registration secret. This browser remembers {id, secret, email} in localStorage:
//    the link page sends them with the link token, which is what lets the link verify this registration here
//    and nowhere else.
// 3. The registration becomes verified only through THIS client: the link opened in this browser, or the
//    code typed into this page. A link opened anywhere else verifies nothing; it shows the code to type here.
//    Then an inline checkmark appears and "Sign up" is enabled, still without creating anything. Only
//    pressing Sign up calls /complete, which creates the account; this page then signs in through Devise
//    with the password still in memory, so Rails issues and rotates the session exactly as for any sign-in.
//    Editing the email or password after a registration started invalidates it: the server already locked in
//    whatever was typed when "Verify email" was pressed.
export const PENDING_KEY = "billieweather.signup.pending";
export const CHANNEL = "billieweather-signup";
const POLL_MS = 4000;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function readPending(storage = globalThis.localStorage) {
  try {
    const value = JSON.parse(storage?.getItem(PENDING_KEY) || "null");
    if (!value || typeof value.id !== "string" || typeof value.secret !== "string" || typeof value.email !== "string") return null;
    if (!(Date.now() - Number(value.at) < MAX_AGE_MS)) { storage.removeItem(PENDING_KEY); return null; }
    return value;
  } catch { return null; }
}

export function clearPending(storage = globalThis.localStorage) {
  try { storage?.removeItem(PENDING_KEY); } catch { /* storage unavailable */ }
}

function savePending(pending) {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify({...pending, at: Date.now()})); } catch { /* private mode: same-tab only */ }
}

export function identityClient(origin) {
  return async function call(path, body) {
    let response;
    try {
      response = await fetch(origin + "/v1/" + path, {
        method: body ? "POST" : "GET", headers: body ? {"Content-Type": "application/json", Accept: "application/json"} : {Accept: "application/json"},
        body: body ? JSON.stringify(body) : undefined, credentials: "omit", cache: "no-store", redirect: "error",
        referrerPolicy: "no-referrer", signal: AbortSignal.timeout(20000)
      });
    } catch {
      return {status: 0, error: navigator.onLine === false ? "offline" : "unavailable", data: {}};
    }
    const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
    return {status: response.status, error: response.ok ? null : (data.error || "unavailable"), data};
  };
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function mount(root) {
  if (root.dataset.mounted) return;
  root.dataset.mounted = "true";
  window.Turbo?.cache?.exemptPageFromCache();
  const text = JSON.parse(root.dataset.messages);
  const call = identityClient(root.dataset.identity);
  const min = Number(root.dataset.passwordMin) || 8;
  const max = Number(root.dataset.passwordMax) || 128;
  const $ = selector => root.querySelector(selector);
  const form = $("[data-register]");
  const email = form.elements.email;
  const password = form.elements.password;
  const verifyButton = $("[data-verify-email]");
  const submit = $("[data-submit]");
  const formError = $("[data-form-error]");
  const toggle = $("[data-password-toggle]");
  const verifiedFlash = $("[data-email-verified]");
  const pendingBlock = $("[data-pending]");
  const expiredBlock = $("[data-expired]");
  const resendButton = $("[data-resend]");
  const sentStatus = $("[data-sent-status]");
  const codeEntry = $("[data-code-entry]");
  const codeInput = $("#signup-code");
  const codeButton = $("[data-code-submit]");
  const codeStatus = $("[data-code-status]");
  const signInForm = root.parentElement.querySelector("[data-sign-in-form]");
  const channel = "BroadcastChannel" in window ? new BroadcastChannel(CHANNEL) : null;

  let pending = null; // {id, secret, email}
  let verified = false; // ownership proven; nothing created yet
  let serviceReady = false;
  let codeMode = false; // Identity accepts the typed code (config `verification: "link_code"`)
  let busy = false;
  let pollTimer = null;
  let cooldownTimer = null;
  let resendAt = 0;
  let resendsLeft = 4;

  function fieldError(name, message) {
    const input = form.elements[name];
    const slot = form.querySelector(`[data-error-for="${name}"]`);
    slot.textContent = message || "";
    slot.hidden = !message;
    if (message) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
  }

  function setFormError(message) {
    formError.textContent = message || "";
    formError.hidden = !message;
  }

  function validate() {
    const value = email.value.trim();
    const emailProblem = !value ? "email_blank" : (value.length > 254 || !EMAIL.test(value)) ? "email_invalid" : null;
    const length = password.value.length;
    const passwordProblem = !length ? "password_blank" : length < min ? "password_too_short" : length > max ? "password_too_long" : null;
    fieldError("email", emailProblem && text.errors[emailProblem]);
    fieldError("password", passwordProblem && text.errors[passwordProblem]);
    if (emailProblem) email.focus(); else if (passwordProblem) password.focus();
    return !emailProblem && !passwordProblem;
  }

  function serverFieldErrors(fields) {
    const emailCode = fields.email?.[0];
    const passwordCode = fields.password?.[0];
    if (emailCode) fieldError("email", text.errors[emailCode === "blank" ? "email_blank" : "email_invalid"]);
    if (passwordCode) fieldError("password", text.errors["password_" + passwordCode] || text.errors.password_too_short);
    (emailCode ? email : password).focus();
  }

  function setBusy(button, value, label) {
    busy = value;
    if (value) { button.setAttribute("aria-busy", "true"); button.dataset.label = button.textContent; if (label) button.textContent = label; }
    else { button.removeAttribute("aria-busy"); if (button.dataset.label) button.textContent = button.dataset.label; }
    updateButtons();
  }

  /** Both buttons' disabled state follows service readiness, the in-flight request, and verification. */
  function updateButtons() {
    verifyButton.disabled = busy || !serviceReady || Boolean(pending) || verified;
    submit.disabled = busy || !serviceReady || !verified;
    codeEntry.hidden = !codeMode;
    codeButton.disabled = busy || !pending || verified;
  }

  function setCodeStatus(message, tone) {
    codeStatus.textContent = message || "";
    if (tone) codeStatus.dataset.tone = tone; else codeStatus.removeAttribute("data-tone");
  }

  async function submitCode() {
    if (!pending || verified || busy) return;
    const digits = codeInput.value.replace(/[\s-]/g, "");
    if (!/^\d{8}$/.test(digits)) { setCodeStatus(text.code_invalid, "error"); return codeInput.focus(); }
    setCodeStatus("");
    setBusy(codeButton, true, text.code_checking);
    const result = await call(`registrations/${encodeURIComponent(pending.id)}/verify-code`, {registration_secret: pending.secret, code: digits});
    setBusy(codeButton, false);
    if (!pending) return;
    if (result.status === 200) return markVerified();
    if (result.error === "invalid_code") {
      setCodeStatus(text.code_wrong.replace("{count}", String(result.data.attempts_remaining ?? "")), "error");
      codeInput.select();
      return;
    }
    if (result.error === "invalid") return setCodeStatus(text.code_invalid, "error");
    if (result.error === "too_many_attempts") { showExpired(); return setFormError(text.code_locked); }
    if (result.error === "registration_expired" || result.error === "not_found") return showExpired();
    setCodeStatus(text.errors[result.error] || text.errors.unavailable, "error");
  }

  // --- cooldown & polling ---------------------------------------------------------------------
  function renderCooldown() {
    const seconds = Math.ceil((resendAt - Date.now()) / 1000);
    if (resendsLeft <= 0) { resendButton.disabled = true; resendButton.textContent = text.resend; return; }
    if (seconds > 0) {
      resendButton.disabled = true;
      resendButton.textContent = text.resend_in.replace("{seconds}", String(seconds));
    } else {
      resendButton.disabled = busy;
      resendButton.textContent = text.resend;
      clearInterval(cooldownTimer); cooldownTimer = null;
    }
  }

  function startCooldown(availableAt) {
    const at = Date.parse(availableAt);
    resendAt = Number.isFinite(at) ? at : Date.now() + 60000;
    clearInterval(cooldownTimer);
    cooldownTimer = setInterval(renderCooldown, 1000);
    renderCooldown();
  }

  function stopPolling() { clearTimeout(pollTimer); pollTimer = null; }

  function schedulePoll(delay = POLL_MS) {
    stopPolling();
    pollTimer = setTimeout(checkStatus, delay);
  }

  async function checkStatus() {
    if (!pending || verified) return;
    const result = await call(`registrations/${encodeURIComponent(pending.id)}/status`, {registration_secret: pending.secret});
    if (!pending || verified) return;
    if (result.status === 200 && (result.data.status === "verified" || result.data.status === "completed")) return markVerified();
    if (result.status === 200 && result.data.status === "expired") return showExpired();
    if (result.status === 404) return showExpired();
    if (result.status === 200 && result.data.resend_available_at) {
      resendsLeft = result.data.resends_remaining ?? resendsLeft;
      if (Date.parse(result.data.resend_available_at) > resendAt) startCooldown(result.data.resend_available_at);
    }
    schedulePoll(document.hidden ? POLL_MS * 3 : POLL_MS);
  }

  // --- states -----------------------------------------------------------------------------------
  function enterPending(started) {
    pending = {id: started.registration_id ?? started.id, secret: started.registration_secret ?? started.secret, email: started.email};
    verified = false;
    savePending(pending);
    $("[data-sent-email]").textContent = pending.email;
    sentStatus.textContent = "";
    codeInput.value = "";
    setCodeStatus("");
    resendsLeft = started.resends_remaining ?? 4;
    startCooldown(started.resend_available_at);
    expiredBlock.hidden = true;
    verifiedFlash.hidden = true;
    pendingBlock.hidden = false;
    updateButtons();
    schedulePoll();
  }

  function markVerified() {
    stopPolling();
    clearInterval(cooldownTimer);
    verified = true;
    pendingBlock.hidden = true;
    expiredBlock.hidden = true;
    verifiedFlash.hidden = false;
    updateButtons();
  }

  function showExpired() {
    stopPolling();
    clearInterval(cooldownTimer);
    clearPending();
    pending = null;
    verified = false;
    pendingBlock.hidden = true;
    verifiedFlash.hidden = true;
    expiredBlock.hidden = false;
    updateButtons();
  }

  /** "Change email" (or editing either field after a registration started): invalidates whatever was
   * pending or already verified. The server already locked in the old email/password; only a fresh
   * "Verify email" can prove a new pair. */
  function invalidate() {
    if (!pending && !verified) return;
    if (pending) call(`registrations/${encodeURIComponent(pending.id)}/cancel`, {registration_secret: pending.secret});
    stopPolling();
    clearInterval(cooldownTimer);
    clearPending();
    pending = null;
    verified = false;
    pendingBlock.hidden = true;
    verifiedFlash.hidden = true;
    expiredBlock.hidden = true;
    updateButtons();
  }

  function signIn() {
    signInForm.elements["user[email]"].value = email.value.trim();
    signInForm.elements["user[password]"].value = password.value;
    setBusy(submit, true, text.signing_in);
    signInForm.submit();
  }

  // --- events -------------------------------------------------------------------------------
  toggle.addEventListener("click", () => {
    const reveal = password.type === "password";
    password.type = reveal ? "text" : "password";
    toggle.setAttribute("aria-pressed", String(reveal));
    toggle.setAttribute("aria-label", reveal ? text.hide : text.show);
    toggle.title = reveal ? text.hide : text.show;
    toggle.querySelector("[data-eye]").hidden = reveal;
    toggle.querySelector("[data-eye-off]").hidden = !reveal;
  });

  for (const input of [email, password]) {
    input.addEventListener("input", () => {
      if (input.getAttribute("aria-invalid")) fieldError(input.name, "");
      invalidate();
    });
  }

  verifyButton.addEventListener("click", async () => {
    setFormError("");
    if (!validate()) return;
    setBusy(verifyButton, true, text.verifying);
    const typed = password.value;
    const body = {email: email.value.trim(), password: typed, locale: root.dataset.locale};
    if (root.dataset.policyVersion) body.accepted_policy_version = root.dataset.policyVersion;
    const result = await call("registrations", body);
    setBusy(verifyButton, false);
    if (result.status === 202 && result.data.registration_id && result.data.registration_secret) return enterPending(result.data);
    if (result.status === 201 && result.data.status === "created") return signIn(); // Development without verification: the account exists already
    if (result.error === "invalid" && result.data.fields) return serverFieldErrors(result.data.fields);
    if (result.error === "email_taken") return fieldError("email", text.errors.email_taken);
    if (result.error === "mail_rejected") { fieldError("email", text.errors.mail_rejected); return email.focus(); }
    if (result.error === "policy_acceptance_required") return setFormError(text.errors.policy);
    setFormError(text.errors[result.error] || text.errors.unavailable);
  });

  resendButton.addEventListener("click", async () => {
    if (!pending || verified || busy) return;
    setBusy(resendButton, true, text.resending);
    sentStatus.removeAttribute("data-tone");
    const result = await call(`registrations/${encodeURIComponent(pending.id)}/resend`, {registration_secret: pending.secret});
    setBusy(resendButton, false);
    if (result.status === 202) {
      resendsLeft = result.data.resends_remaining ?? resendsLeft - 1;
      sentStatus.dataset.tone = "success";
      sentStatus.textContent = text.resent;
      return startCooldown(result.data.resend_available_at);
    }
    if (result.error === "already_confirmed") return markVerified();
    if (result.error === "registration_expired" || result.error === "not_found") return showExpired();
    sentStatus.dataset.tone = "error";
    if (result.error === "resend_too_soon") { startCooldown(new Date(Date.now() + (Number(result.data.retry_after) || 60) * 1000).toISOString()); return; }
    if (result.error === "resend_limit") { resendsLeft = 0; renderCooldown(); sentStatus.textContent = text.resend_limit; return; }
    sentStatus.textContent = text.errors[result.error] || text.errors.unavailable;
    renderCooldown();
  });

  codeButton.addEventListener("click", submitCode);
  codeInput.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); submitCode(); } });
  $("[data-change-email]").addEventListener("click", invalidate);
  $("[data-start-again]").addEventListener("click", () => { expiredBlock.hidden = true; });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !verified) return; // the button is disabled until then; defensive only
    setFormError("");
    if (!validate()) return;
    setBusy(submit, true, text.submitting);
    const result = await call(`registrations/${encodeURIComponent(pending.id)}/complete`, {registration_secret: pending.secret});
    if (result.status === 201 || result.error === "already_completed") return signIn();
    setBusy(submit, false);
    if (result.error === "registration_expired") return showExpired();
    if (result.error === "not_verified") { verified = false; updateButtons(); return showExpired(); }
    setFormError(text.errors[result.error] || text.errors.unavailable);
  });

  channel?.addEventListener("message", event => {
    if (event.data?.type === "verified" && pending && event.data.id === pending.id) checkStatus();
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && pending && !verified) checkStatus(); });

  // --- start ----------------------------------------------------------------------------------
  const resumed = readPending();
  if (resumed) {
    pending = {id: resumed.id, secret: resumed.secret, email: resumed.email};
    email.value = resumed.email;
    $("[data-sent-email]").textContent = resumed.email;
    pendingBlock.hidden = false;
    updateButtons();
    checkStatus();
  }
  call("config").then(result => {
    const open = result.status === 200 && result.data.email_registration_open && ["link", "link_code"].includes(result.data.verification);
    serviceReady = open;
    codeMode = open && result.data.verification === "link_code";
    if (!open) setFormError(text.errors[result.error === "offline" ? "offline" : "unavailable"]);
    updateButtons();
  });
}

function initialize() {
  const root = document.getElementById("verified-registration");
  if (root) mount(root);
}
initialize();
document.addEventListener("turbo:load", initialize);
