// Website sign-up with one-click email verification (docs/architecture/email-verification.md).
//
// 1. The form registers with the Identity service; nothing is created until the emailed link is used.
// 2. "Check your email": resend (60 s cooldown), change email, and a status poll with the registration
//    secret. This browser remembers {id, secret, email} in localStorage, so the link page can tell it
//    started the registration; the password is kept only in this page's memory.
// 3. Once the link is used (in any tab or on any device) this page signs in through Devise with the
//    password it still holds, so Rails issues and rotates the session exactly as for any sign-in. After a
//    reload the password is gone and "Get started" opens the sign-in page instead.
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
  const submit = $("[data-submit]");
  const formError = $("[data-form-error]");
  const toggle = $("[data-password-toggle]");
  const resendButton = $("[data-resend]");
  const sentStatus = $("[data-sent-status]");
  const doneStatus = $("[data-done-status]");
  const signInForm = root.parentElement.querySelector("[data-sign-in-form]");
  const channel = "BroadcastChannel" in window ? new BroadcastChannel(CHANNEL) : null;

  let pending = null; // {id, secret, email}
  let secretPassword = null; // memory only
  let busy = false;
  let pollTimer = null;
  let cooldownTimer = null;
  let resendAt = 0;
  let resendsLeft = 4;
  let verifiedHere = false;

  function show(state) {
    for (const section of root.querySelectorAll("[data-state]")) section.hidden = section.dataset.state !== state;
    const current = root.querySelector(`[data-state="${state}"]`);
    const focus = current.querySelector("[data-focus]");
    if (focus && state !== "form") focus.focus({preventScroll: false});
  }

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
    button.disabled = value;
    if (value) { button.setAttribute("aria-busy", "true"); button.dataset.label = button.textContent; if (label) button.textContent = label; }
    else { button.removeAttribute("aria-busy"); if (button.dataset.label) button.textContent = button.dataset.label; }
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
    if (!pending) return;
    const result = await call(`registrations/${encodeURIComponent(pending.id)}/status`, {registration_secret: pending.secret});
    if (!pending) return;
    if (result.status === 200 && result.data.status === "verified") return verified(!verifiedHere);
    if (result.status === 200 && result.data.status === "expired") { stopPolling(); clearPending(); pending = null; return show("expired"); }
    if (result.status === 404) { stopPolling(); clearPending(); pending = null; return show("expired"); }
    if (result.status === 200 && result.data.resend_available_at) {
      resendsLeft = result.data.resends_remaining ?? resendsLeft;
      if (Date.parse(result.data.resend_available_at) > resendAt) startCooldown(result.data.resend_available_at);
    }
    schedulePoll(document.hidden ? POLL_MS * 3 : POLL_MS);
  }

  // --- states -----------------------------------------------------------------------------------
  function enterSent(started, typedPassword) {
    pending = {id: started.registration_id ?? started.id, secret: started.registration_secret ?? started.secret, email: started.email};
    secretPassword = typedPassword ?? null;
    savePending(pending);
    $("[data-sent-email]").textContent = pending.email;
    sentStatus.textContent = "";
    resendsLeft = started.resends_remaining ?? 4;
    startCooldown(started.resend_available_at);
    show("sent");
    schedulePoll();
  }

  function signIn() {
    if (!secretPassword || !pending && !signInForm.dataset.email) return openSignIn();
    signInForm.elements["user[email]"].value = signInForm.dataset.email || pending.email;
    signInForm.elements["user[password]"].value = secretPassword;
    secretPassword = null;
    doneStatus.textContent = text.signing_in;
    signInForm.submit();
  }

  async function openSignIn() {
    // Another tab of this browser may have signed in already: go where Devise would send this user.
    try {
      const response = await fetch(root.dataset.sessionStatus, {credentials: "same-origin", headers: {Accept: "application/json"}, cache: "no-store"});
      const {destination} = await response.json();
      if (destination) return window.location.assign(destination);
    } catch { /* fall through to sign-in */ }
    window.location.assign(root.dataset.signIn);
  }

  function verified(elsewhere) {
    stopPolling();
    clearInterval(cooldownTimer);
    signInForm.dataset.email = pending?.email || "";
    clearPending();
    pending = null;
    show("done");
    doneStatus.textContent = elsewhere ? text.other_device : "";
    if (secretPassword) setTimeout(signIn, 1200); // automatic; "Get started" does the same at once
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

  for (const input of [email, password]) input.addEventListener("input", () => { if (input.getAttribute("aria-invalid")) fieldError(input.name, ""); });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    setFormError("");
    if (!validate()) return;
    setBusy(submit, true, text.submitting);
    const typed = password.value;
    const body = {email: email.value.trim(), password: typed, locale: root.dataset.locale};
    if (root.dataset.policyVersion) body.accepted_policy_version = root.dataset.policyVersion;
    const result = await call("registrations", body);
    setBusy(submit, false);
    if (result.status === 202 && result.data.registration_id && result.data.registration_secret) {
      password.value = "";
      return enterSent(result.data, typed);
    }
    if (result.status === 201 && result.data.status === "created") { // Development without verification
      pending = {email: result.data.email};
      secretPassword = typed;
      password.value = "";
      return verified(false);
    }
    // Recoverable: keep what was typed (the email always, the password unless it must change).
    if (result.error === "invalid" && result.data.fields) return serverFieldErrors(result.data.fields);
    if (result.error === "email_taken") return fieldError("email", text.errors.email_taken);
    if (result.error === "mail_rejected") { fieldError("email", text.errors.mail_rejected); return email.focus(); }
    if (result.error === "policy_acceptance_required") return setFormError(text.errors.policy);
    setFormError(text.errors[result.error] || text.errors.unavailable);
  });

  resendButton.addEventListener("click", async () => {
    if (!pending || busy) return;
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
    if (result.error === "already_confirmed") return verified(true);
    if (result.error === "registration_expired" || result.error === "not_found") { clearPending(); pending = null; return show("expired"); }
    sentStatus.dataset.tone = "error";
    if (result.error === "resend_too_soon") { startCooldown(new Date(Date.now() + (Number(result.data.retry_after) || 60) * 1000).toISOString()); return; }
    if (result.error === "resend_limit") { resendsLeft = 0; renderCooldown(); sentStatus.textContent = text.resend_limit; return; }
    sentStatus.textContent = text.errors[result.error] || text.errors.unavailable;
    renderCooldown();
  });

  function backToForm(prefill) {
    stopPolling();
    clearInterval(cooldownTimer);
    if (pending) call(`registrations/${encodeURIComponent(pending.id)}/cancel`, {registration_secret: pending.secret});
    clearPending();
    pending = null;
    secretPassword = null;
    if (prefill) email.value = prefill;
    show("form");
    email.focus();
    email.select?.();
  }

  $("[data-change-email]").addEventListener("click", () => backToForm(pending?.email));
  $("[data-start-again]").addEventListener("click", () => backToForm(email.value));
  $("[data-get-started]").addEventListener("click", () => { if (secretPassword) signIn(); else openSignIn(); });

  channel?.addEventListener("message", event => {
    if (event.data?.type === "verified" && pending && event.data.id === pending.id) { verifiedHere = true; checkStatus(); }
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && pending) checkStatus(); });

  // --- start ----------------------------------------------------------------------------------
  const resumed = readPending();
  if (resumed) {
    enterSent({id: resumed.id, secret: resumed.secret, email: resumed.email}, null);
    checkStatus();
  }
  call("config").then(result => {
    const open = result.status === 200 && result.data.email_registration_open && result.data.verification === "link";
    if (!open) return setFormError(text.errors[result.error === "offline" ? "offline" : "unavailable"]);
    submit.disabled = false;
  });
}

function initialize() {
  const root = document.getElementById("verified-registration");
  if (root) mount(root);
}
initialize();
document.addEventListener("turbo:load", initialize);
