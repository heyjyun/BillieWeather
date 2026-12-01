// Google Identity Services One Tap / FedCM for the web sign-in and sign-up pages.
//
// Rendered only by app/views/devise/shared/_google_sign_in.html.erb when Google sign-in is configured
// and nobody is signed in. It is an enhancement: the "Sign in with Google" redirect button keeps working
// when this script, Google's script, third-party cookies or FedCM are unavailable, and every failure here
// is silent.
//
// - Google's client is loaded once, async. google.accounts.id.initialize runs once per page lifetime,
//   so Turbo navigations (and re-executed body scripts) never initialise it twice.
// - auto_select is off: One Tap always waits for an explicit choice. After a sign-out the server sets
//   data-disable-auto-select="true" and disableAutoSelect() clears Google's auto-select state too.
// - The ID token is posted with the Rails authenticity token in an ordinary form submission; the server
//   verifies it (signature, iss, aud, exp, email_verified, nonce) and redirects.
(() => {
  "use strict";

  if (window.BillieGoogleOneTap) {
    window.BillieGoogleOneTap.start();
    return;
  }

  const CLIENT_URL = "https://accounts.google.com/gsi/client";
  let loader = null;
  let initializedClientId = null;
  let active = null; // the current page's configuration element

  function loadClient(locale) {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
    if (loader) return loader;
    loader = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = locale ? `${CLIENT_URL}?hl=${encodeURIComponent(locale)}` : CLIENT_URL;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => { loader = null; reject(new Error("gsi unavailable")); };
      document.head.appendChild(script);
    });
    return loader;
  }

  function csrfToken() {
    const meta = document.querySelector("meta[name='csrf-token']");
    return meta ? meta.getAttribute("content") : "";
  }

  function submitCredential(response) {
    const config = active;
    if (!config || !response || typeof response.credential !== "string" || !response.credential) return;
    const form = document.createElement("form");
    form.method = "post";
    form.action = config.dataset.endpoint;
    form.hidden = true;
    form.setAttribute("data-turbo", "false");
    const fields = {credential: response.credential, authenticity_token: csrfToken()};
    Object.keys(fields).forEach((name) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = fields[name];
      form.appendChild(input);
    });
    document.body.appendChild(form);
    form.submit();
  }

  function start() {
    const config = document.querySelector("[data-google-one-tap]");
    if (!config || config.dataset.oneTapStarted === "true") return;
    config.dataset.oneTapStarted = "true";
    active = config;
    const clientId = config.dataset.clientId;
    if (!clientId || !config.dataset.endpoint) return;

    loadClient(config.dataset.locale).then(() => {
      const id = window.google && window.google.accounts && window.google.accounts.id;
      if (!id || active !== config || !config.isConnected) return;
      if (config.dataset.disableAutoSelect === "true") id.disableAutoSelect();
      if (initializedClientId !== clientId) {
        id.initialize({
          client_id: clientId,
          callback: submitCredential,
          nonce: config.dataset.nonce,
          context: config.dataset.context === "signup" ? "signup" : "signin",
          auto_select: false,
          cancel_on_tap_outside: true,
          itp_support: true,
          use_fedcm_for_prompt: true
        });
        initializedClientId = clientId;
      }
      id.prompt();
    }).catch(() => {});
  }

  function stop() {
    active = null;
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) window.google.accounts.id.cancel();
    } catch (_error) { /* silent */ }
  }

  window.BillieGoogleOneTap = {start};
  document.addEventListener("turbo:load", start);
  document.addEventListener("turbo:before-render", stop);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
