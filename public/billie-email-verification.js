// /users/verify-email#token=... — the page the verification email links to
// (docs/architecture/email-verification.md).
//
// - The token is read from the URL fragment and removed from the address bar and history at once.
// - Opening the page changes nothing by itself. If this browser started the registration (the sign-up
//   page left a marker in localStorage), the token is submitted automatically: one click from the email.
//   Otherwise (another device, or an email security scanner that opens links) one button press is
//   needed; scanners load pages but do not press buttons, so they cannot activate an account.
// - Verifying never signs anyone in here. The registering tab signs in with its password; this page then
//   follows the session if this browser has one, and otherwise offers sign-in.
import {CHANNEL, clearPending, identityClient, readPending} from "/billie-verified-registration.js";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

function mount(root) {
  if (root.dataset.mounted) return;
  root.dataset.mounted = "true";
  const text = JSON.parse(root.dataset.messages);
  const call = identityClient(root.dataset.identity);
  const $ = selector => root.querySelector(selector);
  const params = new URLSearchParams(window.location.hash.slice(1));
  const token = params.get("token") || "";
  if (window.location.hash) history.replaceState(null, "", window.location.pathname);
  const pending = readPending();
  let busy = false;

  function show(state) {
    for (const section of root.querySelectorAll("[data-state]")) section.hidden = section.dataset.state !== state;
    root.querySelector(`[data-state="${state}"] [data-focus]`)?.focus();
  }

  async function sessionDestination() {
    try {
      const response = await fetch(root.dataset.sessionStatus, {credentials: "same-origin", headers: {Accept: "application/json"}, cache: "no-store"});
      return (await response.json()).destination || null;
    } catch { return null; }
  }

  async function followSession(attempts) {
    for (let i = 0; i < attempts; i += 1) {
      const destination = await sessionDestination();
      if (destination) return window.location.replace(destination);
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  }

  async function submit() {
    if (busy) return;
    busy = true;
    show("checking");
    const result = await call("registrations/verify", {token});
    busy = false;
    if (result.status === 201) {
      if (pending) {
        clearPending();
        if ("BroadcastChannel" in window) new BroadcastChannel(CHANNEL).postMessage({type: "verified", id: pending.id});
      }
      show("done");
      // The sign-up tab of this browser signs in within a few seconds; follow it if it does.
      if (pending) { $("[data-done-status]").textContent = text.signing_in; await followSession(6); $("[data-done-status]").textContent = ""; }
      return;
    }
    const states = {invalid_link: "invalid", link_expired: "expired", link_replaced: "replaced", link_used: "used", email_taken: "taken",
                    rate_limited: "limited"};
    if (result.error === "link_used" || result.error === "email_taken") clearPending();
    show(states[result.error] || "unavailable");
    if (result.error === "link_expired" && pending) $("[data-new-link]").hidden = false;
  }

  $("[data-confirm]").addEventListener("click", submit);
  for (const button of root.querySelectorAll("[data-retry]")) button.addEventListener("click", submit);
  $("[data-get-started]").addEventListener("click", async () => {
    window.location.assign((await sessionDestination()) || root.dataset.signIn);
  });
  $("[data-new-link]").addEventListener("click", async event => {
    event.currentTarget.disabled = true;
    const result = await call(`registrations/${encodeURIComponent(pending.id)}/resend`, {registration_secret: pending.secret});
    const status = $("[data-problem-status]");
    status.textContent = result.status === 202 ? text.resent : "";
    if (result.status !== 202) window.location.assign("/users/sign_up");
  });

  if (!TOKEN.test(token)) return show("invalid");
  if (pending) return submit(); // the same browser that registered: one click from the email
  show("confirm");
}

const root = document.getElementById("email-verification");
if (root) mount(root);
