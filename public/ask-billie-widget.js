// The global Ask Billie panel (docs/architecture/ask-billie-global.md). Progressive enhancement:
// the panel only exists with JavaScript. The conversation is stored on the server for the signed-in
// person; this tab only remembers whether the panel was open or expanded and an unsent draft
// (sessionStorage), so the panel survives navigation. Whether Billie may use the person's financial data is
// an account-level permission stored on the server (one-time prompt, then Settings › Privacy & Permissions);
// the server decides the mode of every answer, so nothing here can turn financial data on.
// Answers are always rendered as text, never as HTML.
import { readEvents, monthlyLabels, renderMonthly, renderNarrative, renderResponse } from "./billie-response.mjs";

(function () {
  "use strict";

  function csrf() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.content : "";
  }

  function jsonHeaders() {
    return { "Content-Type": "application/json", "Accept": "application/json", "X-CSRF-Token": csrf() };
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function summaryText(summary) {
    if (typeof summary === "string") return summary;
    if (!summary || typeof summary.message !== "string") return "";
    return summary.message.replace(/\{(\w+)\}/g, function (_match, key) {
      var value = summary.vars && summary.vars[key];
      return (typeof value === "string" || typeof value === "number") ? String(value) : "";
    });
  }

  function setup(root) {
    if (root.dataset.abwReady) return;
    root.dataset.abwReady = "1";
    var strings = {};
    try { strings = JSON.parse(root.dataset.strings || "{}"); } catch (error) { strings = {}; }
    var q = function (selector) { return root.querySelector(selector); };
    var launcher = q("[data-abw-launcher]");
    var panel = q("[data-abw-panel]");
    var log = q("[data-abw-log]");
    var scroll = q(".abw-scroll");
    var empty = q("[data-abw-empty]");
    var input = q("[data-abw-input]");
    var form = q("[data-abw-form]");
    var send = q("[data-abw-send]");
    var status = q("[data-abw-status]");
    var consent = q("[data-abw-consent]");
    var consentBody = q("[data-abw-consent-body]");
    var perm = q("[data-abw-perm]");
    var suggestions = q("[data-abw-suggestions]");
    var maximize = q("[data-abw-maximize]");
    var minimize = q("[data-abw-minimize]");
    var clear = q("[data-abw-clear]");
    if (!launcher || !panel || !log || !input || !form) return;

    var storeKey = root.dataset.storeKey || "billie-ask-widget";
    var store = null;
    try { store = window.sessionStorage; store.getItem(storeKey); } catch (error) { store = null; }
    var state = { view: "closed", maximized: false, draft: "" };
    try { Object.assign(state, JSON.parse((store && store.getItem(storeKey)) || "{}")); } catch (error) { /* keep defaults */ }
    delete state.financial; // the retired per-tab switch; never read again
    var loaded = false;
    var historyRequest = 0;
    var busy = false;
    var activeRequest;
    var retry = null;
    function requestId() {
      if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
      var bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
      var hex = Array.from(bytes, function (b) { return (b + 256).toString(16).slice(1); }).join("");
      return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
    }
    var stop = q("[data-abw-stop]");
    if (stop) stop.addEventListener("click", function () { activeRequest?.abort(); });
    // From the server (GET show): {available, reason, permission: {state}, financial_access, provider}.
    var server = null;
    var reasonShown = false;

    function persist() {
      if (!store) return;
      try { store.setItem(storeKey, JSON.stringify(state)); } catch (error) { /* storage full or blocked */ }
    }

    function showError(text) {
      if (!status) return;
      status.textContent = text || "";
      status.hidden = !text;
    }

    var permissionStrings = strings.permission || {};
    var reasons = strings.reasons || {};

    function decided() { return !!server && server.permission && server.permission.state !== "not_configured"; }
    function canSend() { return !!server && server.available === true && decided(); }

    // Applies the server state: the one-time prompt, the compact status, and whether questions can be sent.
    function applyServer() {
      var state = server && server.permission ? server.permission.state : "not_configured";
      var reason = server ? server.reason : null;
      var financialOn = !!(server && server.financial_access);
      root.classList.toggle("abw-financial-on", financialOn);
      if (consent) consent.hidden = !server || state !== "not_configured" || reason === "ai_disabled";
      if (consentBody && server && server.provider) consentBody.textContent = consentBody.dataset.template.replace("%{service}", server.provider);
      if (perm) {
        perm.hidden = !server || state === "not_configured";
        perm.textContent = permissionStrings["status_" + state] || "";
      }
      var ok = canSend();
      input.disabled = !ok || busy;
      if (send) send.disabled = !ok || busy;
      if (suggestions) suggestions.querySelectorAll("button").forEach(function (button) { button.disabled = !ok; });
      // Only the availability message is managed here; an error from the last question stays visible.
      if (server && !server.available && reason !== "permission_required") { showError(reasons[reason] || strings.unavailable); reasonShown = true; }
      else if (reasonShown) { showError(""); reasonShown = false; }
    }

    function render() {
      var open = state.view === "open";
      panel.hidden = false;
      panel.inert = !open;
      panel.setAttribute("aria-hidden", String(!open));
      launcher.setAttribute("aria-expanded", String(open));
      root.classList.toggle("abw-maximized", open && state.maximized);
      if (maximize) {
        maximize.setAttribute("aria-pressed", String(!!state.maximized));
        maximize.setAttribute("aria-label", state.maximized ? strings.restore : strings.maximize);
        maximize.title = state.maximized ? strings.restore : strings.maximize;
      }
    }

    function bubble(role, text, options) {
      options = options || {};
      var item = el("div", "abw-message abw-message-" + role + (options.pending ? " abw-message-pending" : ""));
      var author = el("span", "abw-author", role === "user" ? strings.you : strings.billie);
      if (options.financial) author.appendChild(el("span", "abw-badge", strings.financial_on));
      var content = el("div", "abw-bubble", text);
      if (role === "assistant" && !options.pending) renderNarrative(content, text);
      if (options.pending) {
        content.textContent = "";
        var dots = el("span", "abw-typing");
        dots.setAttribute("aria-label", strings.thinking);
        dots.appendChild(el("i"));
        dots.appendChild(el("i"));
        dots.appendChild(el("i"));
        content.appendChild(dots);
      }
      item.appendChild(author);
      item.appendChild(content);
      log.appendChild(item);
      if (empty) empty.hidden = true;
      if (suggestions) suggestions.hidden = true;
      scroll.scrollTop = scroll.scrollHeight;
      return item;
    }

    function ratingControls(item, message) {
      if (message?.role !== "assistant" || !Number.isSafeInteger(message.id)) return;
      const group = el("div", "abw-rating");
      let current = message.rating || null;
      const buttons = ["helpful", "not_helpful"].map(rating => {
        const button = el("button", "bw-text-link", strings[rating]);
        button.type = "button";
        button.setAttribute("aria-pressed", String(current === rating));
        button.addEventListener("click", async () => {
          const remove = current === rating;
          buttons.forEach(control => { control.disabled = true; });
          try {
            const response = await fetch(root.dataset.messagesUrl + "/" + message.id + "/rating", {
              method: remove ? "DELETE" : "PUT", credentials: "same-origin", headers: jsonHeaders(),
              body: remove ? undefined : JSON.stringify({ rating })
            });
            if (!response.ok) throw new Error("feedback");
            current = (await response.json()).rating;
            buttons.forEach(control => control.setAttribute("aria-pressed", String(control.dataset.rating === current)));
          } catch { showError(strings.error); }
          finally { buttons.forEach(control => { control.disabled = false; }); }
        });
        button.dataset.rating = rating;
        group.append(button);
        return button;
      });
      item.append(group);
    }

    function appendMonthly(content, result) {
      const labels = monthlyLabels(result.layout);
      if (!labels || !result.monthly_summary || server?.financial_access !== true) return;
      const comparison = el("div", "abw-monthly-comparison");
      renderMonthly(comparison, labels, result.monthly_summary.currency, result.monthly_summary.monthly);
      if (comparison.childElementCount) content.append(comparison);
    }

    // A block action: only the registered ones (billie-response.mjs ACTIONS); none of them changes data.
    function onAction(action) {
      if (action.type === "ask" && typeof action.text === "string") ask(action.text);
      else if (action.type === "open_source" && /^\/[^/\\]/.test(action.url)) window.location.assign(action.url);
    }

    // Structured billie-response/1 blocks (live or restored). Returns false for a payload without them.
    function renderStructured(content, answer, response, historical) {
      if (!response || !Array.isArray(response.blocks)) return false;
      renderResponse(content, answer || "", response, { final: true, historical: historical, onAction: onAction });
      return true;
    }

    function finishAnswer(item, result) {
      var content = item.querySelector(".abw-bubble");
      item.classList.remove("abw-message-pending");
      var structured = renderStructured(content, result.answer || "", result.response, false);
      if (!structured) { renderNarrative(content, result.answer || ""); appendMonthly(content, result); }
      ratingControls(item, result.messages?.find(message => message.role === "assistant"));
      var author = item.querySelector(".abw-author");
      if (result.financial_context) author.appendChild(el("span", "abw-badge", strings.financial_on));
      if (structured) { scroll.scrollTop = scroll.scrollHeight; return; }
      (result.notices || []).forEach(function (notice) {
        var text = strings.notices && strings.notices[notice];
        if (text) item.appendChild(el("p", "abw-notice", text));
      });
      if (result.disclaimer) item.appendChild(el("p", "abw-disclaimer", result.disclaimer));
      (result.sources || []).forEach(function (source) {
        if (!source || typeof source.url !== "string" || !/^\/[^/\\]/.test(source.url)) return;
        var link = el("a", "bw-text-link", summaryText(source.summary) || strings.source);
        link.href = source.url;
        item.appendChild(link);
      });
      scroll.scrollTop = scroll.scrollHeight;
    }

    function setBusy(value) {
      busy = value;
      if (stop) stop.hidden = !activeRequest;
      if (send) send.hidden = !!activeRequest;
      input.disabled = value;
      if (send) { send.disabled = value; send.setAttribute("aria-busy", String(value)); }
      root.classList.toggle("abw-busy", value);
    }

    async function ask(question) {
      question = (question || "").trim();
      if (!question || busy || !canSend()) return;
      showError("");
      var asked = bubble("user", question);
      var pending = bubble("assistant", "", { pending: true });
      input.value = "";
      state.draft = "";
      persist();
      activeRequest = new AbortController();
      setBusy(true);
      // One id per question attempt; retrying the same question after a failure reuses it, so the server
      // returns the turn it may already have stored instead of answering (and storing) it twice.
      if (!retry || retry.question !== question) retry = { question: question, id: requestId() };
      var payload = { question: question, page: root.dataset.page, record_id: root.dataset.recordId || null, request_id: retry.id };
      var text = "";
      var failed = null;
      var done = null;
      try {
        var streamable = typeof ReadableStream !== "undefined" && typeof TextDecoder !== "undefined";
        var response = await fetch(streamable ? root.dataset.streamUrl : root.dataset.messagesUrl, {
          method: "POST", credentials: "same-origin", signal: activeRequest.signal, body: JSON.stringify(payload),
          headers: Object.assign(jsonHeaders(), streamable ? { "Accept": "text/event-stream" } : {})
        });
        var type = response.headers.get("Content-Type") || "";
        if (streamable && response.ok && type.indexOf("text/event-stream") === 0 && response.body) {
          await readEvents(response, function (name, data) {
            if (name === "delta" && typeof data.text === "string") {
              text = (text + data.text).slice(0, 8000);
              var content = pending.querySelector(".abw-bubble");
              // Incremental safe Markdown; structured blocks wait for the final "done" payload.
              renderResponse(content, text, null, { final: false });
              scroll.scrollTop = scroll.scrollHeight;
            } else if (name === "done") {
              done = data;
            } else if (name === "error") {
              failed = data.error || strings.error;
            }
          });
          if (!done && !failed) failed = strings.error;
        } else {
          var data = await response.json().catch(function () { return {}; });
          if (response.ok && data.answer) done = data; else failed = data.error || strings.error;
          // The permission or the service changed elsewhere (Settings, another device): re-read the state.
          if (response.status === 403 || response.status === 503) refresh();
        }
      } catch (error) {
        failed = strings.error;
      }
      if (done && !failed && !activeRequest.signal.aborted) {
        if (done.financial_context) asked.querySelector(".abw-author").appendChild(el("span", "abw-badge", strings.financial_on));
        finishAnswer(pending, done);
        retry = null;
      } else {
        pending.remove();
        asked.remove();
        input.value = question;
        state.draft = question;
        persist();
        if (empty && !log.querySelector(".abw-message")) { empty.hidden = false; suggestions.hidden = false; }
        showError(activeRequest.signal.aborted ? "" : failed || strings.error);
      }
      activeRequest = null;
      setBusy(false);
      applyServer();
      if (state.view === "open" && !input.disabled) input.focus({preventScroll: true});
    }

    function refresh() {
      log.querySelectorAll(".abw-monthly-comparison, .abw-response-blocks").forEach(node => { node.hidden = true; });
      loaded = false;
      load();
    }

    function load() {
      if (loaded) return;
      loaded = true;
      const sequence = ++historyRequest;
      input.disabled = true;
      send.disabled = true;
      var url = root.dataset.showUrl + "?" + new URLSearchParams({ page: root.dataset.page || "", record_id: root.dataset.recordId || "" }).toString();
      fetch(url, { credentials: "same-origin", headers: { "Accept": "application/json" }, cache: "no-store" })
        .then(function (response) { return response.ok ? response.json() : Promise.reject(response.status); })
        .then(function (data) {
          if (sequence !== historyRequest) return;
          server = data;
          log.querySelectorAll(".abw-message").forEach(node => node.remove());
          if (empty) empty.hidden = false;
          (data.messages || []).forEach(function (message) {
            const item = bubble(message.role, message.content, { financial: message.financial_context });
            if (message.role === "assistant" && !renderStructured(item.querySelector(".abw-bubble"), message.content, message.response, true) &&
                message.financial_context === true) {
              appendMonthly(item.querySelector(".abw-bubble"), message);
            }
            ratingControls(item, message);
          });
          if (suggestions) {
            suggestions.replaceChildren();
            (data.suggestions || []).forEach(function (suggestion) {
              var button = el("button", "abw-suggestion", suggestion.text);
              button.type = "button";
              button.addEventListener("click", function () { ask(suggestion.text); });
              suggestions.appendChild(button);
            });
            suggestions.hidden = !!log.querySelector(".abw-message");
          }
          applyServer();
        })
        .catch(function () {
          if (sequence !== historyRequest) return;
          loaded = false;
          server = null;
          applyServer();
          showError(strings.error);
        });
    }

    function open(focus) {
      state.view = "open";
      persist();
      render();
      if (server && !busy) refresh();
      else load();
      if (focus) (input.disabled ? (consent && !consent.hidden ? consent.querySelector("button") : minimize) : input).focus({preventScroll: true});
    }

    function shut() {
      state.view = "closed";
      persist();
      render();
      launcher.focus({preventScroll: true});
    }

    launcher.hidden = false;
    input.value = state.draft || "";
    persist();
    render();
    if (state.view !== "closed") load();

    launcher.addEventListener("click", function () { if (state.view === "open") shut(); else open(true); });
    if (minimize) minimize.addEventListener("click", shut);
    if (maximize) maximize.addEventListener("click", function () {
      state.maximized = !state.maximized;
      persist();
      render();
    });
    // The one-time decision. Stored for the account on the server; both answers let Billie answer.
    root.querySelectorAll("[data-abw-permission]").forEach(function (button) {
      button.addEventListener("click", function () {
        if (busy) return;
        setBusy(true);
        fetch(root.dataset.permissionUrl, { method: "PATCH", credentials: "same-origin", headers: jsonHeaders(),
          body: JSON.stringify({ state: button.dataset.abwPermission }) })
          .then(function (response) { if (!response.ok) throw new Error("failed"); return response.json(); })
          .then(function () { setBusy(false); refresh(); })
          .catch(function () { setBusy(false); showError(permissionStrings.error || strings.error); });
      });
    });
    input.addEventListener("input", function () { state.draft = input.value; persist(); });
    form.addEventListener("submit", function (event) { event.preventDefault(); ask(input.value); });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); ask(input.value); }
    });
    if (clear) clear.addEventListener("click", function () {
      if (busy || !window.confirm(strings.clear_confirm)) return;
      fetch(root.dataset.messagesUrl, { method: "DELETE", credentials: "same-origin", headers: jsonHeaders() }).then(function (response) {
        if (!response.ok) throw new Error("failed");
        log.querySelectorAll(".abw-message").forEach(function (item) { item.remove(); });
        if (empty) empty.hidden = false;
        if (suggestions) suggestions.hidden = false;
        showError("");
        input.focus();
      }).catch(function () { showError(strings.error); });
    });

    panel.addEventListener("keydown", function (event) {
      if (event.key === "Escape") { event.preventDefault(); shut(); }
    });
  }

  function init() { document.querySelectorAll("[data-ask-billie-widget]").forEach(setup); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
  document.addEventListener("turbo:load", init);
})();
