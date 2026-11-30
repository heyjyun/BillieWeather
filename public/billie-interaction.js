import {prepare, setPending} from "./interaction-dom.mjs";
// Progressive enhancement for native HTML forms. Confirmations run before the document listener.
(() => {
  const active = new Map();
  function spanForAnnouncement(label) {
    const span = document.createElement("span");
    span.className = "bw-sr-only";
    span.textContent = label;
    return span;
  }
  function finish(form) {
    const state = active.get(form);
    if (!state) return;
    clearTimeout(state.timer);
    state.controller?.abort();
    setPending(state.button, false);
    if (state.slow) state.slow.textContent = "";
    state.fields?.forEach(field => { field.readOnly = false; });
    active.delete(form);
  }
  async function request(url, options, state, timeout) {
    const controller = new AbortController();
    state.controller = controller;
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {...options, credentials: "same-origin", mode: "same-origin",
        cache: "no-store", signal: controller.signal});
      if (response.status >= 500) throw new Error("unavailable");
      const json = response.headers.get("content-type")?.includes("application/json");
      return {response, data: json ? await response.json() : await response.text(), json};
    } finally { clearTimeout(timer); }
  }
  function navigate(value) {
    if (!value) return false;
    const target = new URL(value, location.href);
    if (target.origin !== location.origin) return false;
    location.replace(target.href);
    return true;
  }
  async function signIn(form, state) {
    const error = form.querySelector("#login-feedback");
    const password = form.querySelector('[autocomplete="current-password"]');
    error.textContent = "";
    const payload = new FormData(form);
    state.fields = [...form.querySelectorAll('input[type="email"], input[type="password"], input[autocomplete="one-time-code"]')]
      .filter(field => !field.readOnly);
    state.fields.forEach(field => { field.readOnly = true; field.removeAttribute("aria-invalid"); });
    const timeout = Number(form.dataset.timeoutMs);
    let navigating = false;
    try {
      const {data, json} = await request(form.action, {method: "POST", body: payload,
        headers: {"Accept": "text/html", "X-Billie-Interaction": "sign-in"}}, state, timeout);
      if (active.get(form) !== state) return;
      if (json && (navigating = navigate(data.destination))) return;
      const page = new DOMParser().parseFromString(data, "text/html");
      const feedback = page.querySelector("#login-feedback");
      const failure = feedback?.textContent.trim();
      if (!failure) throw new Error("unconfirmed");
      error.replaceChildren();
      const icon = document.createElement("span");
      icon.dataset.feedbackIcon = "ⓘ";
      icon.setAttribute("aria-hidden", "true");
      error.append(icon, failure);
      // Devise may have issued a fresh form token with its validation response.
      const fresh = page.querySelector("form[data-session-status] input[name=authenticity_token]");
      if (fresh) form.elements.authenticity_token.value = fresh.value;
      password.value = "";
      state.fields.forEach(field => {
        field.setAttribute("aria-describedby", error.id);
        if (feedback.dataset.invalid === "true" && field.autocomplete !== "one-time-code") field.setAttribute("aria-invalid", "true");
      });
      password.focus();
    } catch {
      if (active.get(form) !== state) return;
      try {
        const {data} = await request(form.dataset.sessionStatus, {headers: {Accept: "application/json"}}, state, timeout);
        if (active.get(form) !== state) return;
        navigating = navigate(data.destination);
      } catch { /* Connection is still unavailable. A retry requires a new user action. */ }
      if (!navigating && active.get(form) === state) error.textContent = form.dataset.connectionError;
    } finally {
      if (!navigating && active.get(form) === state) finish(form);
    }
  }
  async function download(form, state) {
    const status = form.querySelector("[data-export-status]");
    const url = new URL(form.action);
    url.search = new URLSearchParams(new FormData(form));
    const controller = new AbortController();
    state.controller = controller;
    let timer;
    const resetDeadline = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 120000);
    };
    status.replaceChildren();
    try {
      resetDeadline();
      const response = await fetch(url, {mode: "same-origin", cache: "no-store", signal: controller.signal});
      const header = response.headers.get("Content-Disposition") || "";
      if (!response.ok || !header.startsWith("attachment")) {
        if (response.redirected && new URL(response.url).pathname !== location.pathname) {
          navigate(response.url);
          return;
        }
        const page = new DOMParser().parseFromString(await response.text(), "text/html");
        status.textContent = page.querySelector(".bw-flash-error")?.textContent || form.dataset.connectionError;
        return;
      }
      const length = Number(response.headers.get("Content-Length"));
      const reader = response.body?.getReader();
      let blob;
      if (reader && length > 0 && !response.headers.has("Content-Encoding")) {
        const progress = document.createElement("progress");
        progress.className = "bw-operation-progress";
        progress.setAttribute("aria-label", form.dataset.exportLabel);
        progress.max = length;
        progress.value = 0;
        status.append(form.dataset.exportLabel, progress);
        const chunks = [];
        while (true) {
          const {value, done} = await reader.read();
          if (done) break;
          resetDeadline();
          chunks.push(value);
          progress.value += value.length;
        }
        blob = new Blob(chunks, {type: response.headers.get("Content-Type") || ""});
      } else {
        reader?.releaseLock();
        blob = await response.blob();
      }
      if (active.get(form) !== state) return;
      const anchor = document.createElement("a");
      anchor.href = URL.createObjectURL(blob);
      anchor.download = header.match(/filename="([^"]+)"/i)?.[1] || "BillieWeather";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
      status.replaceChildren();
    } catch {
      if (active.get(form) === state) status.textContent = form.dataset.connectionError;
    } finally {
      clearTimeout(timer);
      if (active.get(form) === state) finish(form);
    }
  }
  document.querySelectorAll("[data-feedback-label]").forEach(prepare);
  document.addEventListener("submit", event => {
    const form = event.target;
    if (active.has(form)) { event.preventDefault(); return; }
    if (event.defaultPrevented) return;
    const button = event.submitter || form.querySelector("[data-feedback-label]");
    if (!button?.dataset.feedbackLabel) return;
    const slow = form.querySelector("[data-slow-feedback]");
    const state = {button, slow};
    active.set(form, state);
    setPending(button, true);
    if (slow) {
      const announcement = spanForAnnouncement(button.dataset.feedbackLabel);
      slow.replaceChildren(announcement);
    }
    if (slow) state.timer = setTimeout(() => { slow.textContent = form.dataset.slowLabel; }, Number(form.dataset.slowMs));
    if (form.dataset.exportLabel) { event.preventDefault(); void download(form, state); }
    if (form.dataset.sessionStatus) { event.preventDefault(); void signIn(form, state); }
  });
  window.addEventListener("pagehide", () => active.forEach((_, form) => finish(form)));
  window.addEventListener("pageshow", event => { if (event.persisted) active.forEach((_, form) => finish(form)); });
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") active.forEach((state, form) => { if (!state.controller) finish(form); });
  });
})();
