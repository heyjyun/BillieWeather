// /users/verify-email#token=... — the page the verification email links to
// (docs/architecture/email-verification.md).
//
// - The token is read from the URL fragment and removed from the address bar and history at once.
// - If this browser started the registration (the sign-up page left {id, secret} in localStorage), the token
//   is submitted together with that id and secret: the registration becomes verified, one click from the
//   email. Email scanners never hold that marker.
// - Anywhere else (another browser or device, or a sign-up somebody else started for this address) NOTHING is
//   verified. Identity answers `code_required`: which device started the sign-up and when, the other
//   sign-ups waiting for the address, and the code to type into the device that started it. A link from an
//   email therefore can never finish a registration this browser did not start.
// - Verifying never signs anyone in here, and never creates the account. The registering tab still needs its
//   own explicit "Sign up" click.
// - Against an Identity service from before this rule (config `verification: "link"`), a browser without the
//   marker still needs one button press, as before, so that scanners cannot verify by loading the page.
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

  const APPS = {edge: "Edge", opera: "Opera", samsung: "Samsung Internet", firefox: "Firefox", chrome: "Chrome", safari: "Safari"};
  const SYSTEMS = {ios: "iPhone / iPad", android: "Android", macos: "Mac", windows: "Windows", chromeos: "ChromeOS", linux: "Linux"};

  /** "Chrome on Mac, 17 Nov 2026, 14:03" from Identity's fixed vocabulary; never free text from the registering client. */
  function describe(entry) {
    const app = entry?.device?.app === "billie_app" ? text.device_app : APPS[entry?.device?.app] || text.device_browser;
    const os = SYSTEMS[entry?.device?.os];
    const known = os || entry?.device?.app === "billie_app" || APPS[entry?.device?.app];
    const device = !known ? null : os ? text.device_on.replace("{app}", app).replace("{os}", os) : app;
    const at = new Date(entry?.at);
    const time = Number.isNaN(at.getTime()) ? "" : at.toLocaleString(document.documentElement.lang || undefined, {dateStyle: "medium", timeStyle: "short"});
    return {device, time};
  }

  function showCode(data) {
    const code = String(data.code || "");
    $("[data-code]").textContent = code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code;
    const started = describe(data.started);
    $("[data-code-started]").textContent = started.device
      ? text.started.replace("{device}", started.device).replace("{time}", started.time)
      : text.started_unknown.replace("{time}", started.time);
    const list = $("[data-code-others-list]");
    list.replaceChildren();
    for (const other of Array.isArray(data.others) ? data.others : []) {
      const item = document.createElement("li");
      const {device, time} = describe(other);
      item.textContent = device ? `${device} · ${time}` : time;
      list.append(item);
    }
    $("[data-code-others]").hidden = !list.children.length;
    show("code");
  }

  async function submit() {
    if (busy) return;
    busy = true;
    show("checking");
    // The id and secret are sent only by the browser that started this registration; without them (or with
    // another registration's) Identity verifies nothing and answers with the code instead.
    const result = await call("registrations/verify", pending
      ? {token, registration_id: pending.id, registration_secret: pending.secret} : {token});
    busy = false;
    if (result.status === 200 && result.data.status === "code_required") return showCode(result.data);
    if (result.status === 201) {
      if (pending) {
        clearPending();
        if ("BroadcastChannel" in window) new BroadcastChannel(CHANNEL).postMessage({type: "verified", id: pending.id});
      }
      show("done");
      $("[data-done-status]").textContent = pending ? text.return_to_tab : "";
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
  // Elsewhere the request verifies nothing once Identity binds verification to the registering client, so it
  // can be sent at once; an older Identity would verify on this request, so it keeps the button.
  call("config").then(config => (config.status === 200 && config.data.verification === "link_code" ? submit() : show("confirm")));
}

const root = document.getElementById("email-verification");
if (root) mount(root);
