// The verification secret stays in this page's memory. Identity enforces code
// expiry, retry limits and mailbox ownership. Devise handles sign-in after proof.
async function mount(root) {
  if (root.dataset.mounted) return;
  root.dataset.mounted = "true";
  window.Turbo?.cache?.exemptPageFromCache();
  const labels = root.dataset;
  const signup = root.querySelector("[data-register]");
  const confirm = root.querySelector("[data-verify-code-form]");
  const resend = root.querySelector("[data-resend]");
  const status = root.querySelector("[data-status]");
  let pending;
  let busy = false;

  async function request(path, payload, expected) {
    const response = await fetch("https://id.billieweather.com/v1/" + path, {
      method: payload ? "POST" : "GET",
      headers: payload ? {"Content-Type": "application/json"} : {},
      body: payload ? JSON.stringify(payload) : undefined,
      credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const result = await response.json();
    if (response.status !== expected) throw new Error(result.error || "unavailable");
    return result;
  }

  async function perform(action) {
    if (busy) return;
    busy = true;
    const buttons = root.querySelectorAll("button[type=submit], [data-resend]");
    buttons.forEach(button => { button.disabled = true; });
    try {
      await action();
    } catch (error) {
      const messages = {
        invalid: labels.invalid, invalid_code: labels.invalidCode, code_expired: labels.expired,
        rate_limited: labels.limited, resend_too_soon: labels.limited
      };
      status.textContent = messages[error.message] || labels.unavailable;
      if (["registration_expired", "too_many_attempts", "resend_limit"].includes(error.message)) {
        pending = undefined;
        confirm.hidden = true;
        signup.hidden = false;
        status.textContent = labels.restart;
      }
    } finally {
      buttons.forEach(button => { button.disabled = false; });
      busy = false;
    }
  }

  signup.addEventListener("submit", event => {
    event.preventDefault();
    perform(async () => {
      const fields = new FormData(signup);
      if (fields.get("accepted_policy_version") !== labels.policyVersion) return;
      const body = {locale: document.documentElement.lang, accepted_policy_version: labels.policyVersion};
      for (const key of ["email", "password", "password_confirmation", "usage_region", "nickname"]) {
        body[key] = fields.get("user[" + key + "]");
      }
      const result = await request("registrations", body, 202);
      if (!result.registration_id || !result.registration_secret) throw new Error("unavailable");
      pending = {path: "registrations/" + encodeURIComponent(result.registration_id), secret: result.registration_secret};
      signup.reset();
      signup.hidden = true;
      confirm.hidden = false;
      status.textContent = labels.sent;
      confirm.elements.code.focus();
    });
  });
  confirm.addEventListener("submit", event => {
    event.preventDefault();
    if (!pending) return;
    perform(async () => {
      const result = await request(pending.path + "/confirmation", {
        registration_secret: pending.secret, code: confirm.elements.code.value
      }, 201);
      if (result.status !== "confirmed") throw new Error("unavailable");
      pending = undefined;
      window.location.replace(labels.login);
    });
  });
  resend.addEventListener("click", () => {
    if (!pending) return;
    perform(async () => {
      await request(pending.path + "/resend", {registration_secret: pending.secret}, 202);
      status.textContent = labels.sent;
    });
  });

  await perform(async () => {
    const config = await request("config", null, 200);
    if (!config.email_registration_open || config.email_verification !== "required" ||
        config.mail_delivery !== "postmark") throw new Error("unavailable");
    signup.elements["user[password]"].minLength = config.password.min;
    signup.querySelector("fieldset").disabled = false;
  });
}

function initialize() {
  const root = document.getElementById("verified-registration");
  if (root) mount(root);
}
initialize();
document.addEventListener("turbo:load", initialize);
