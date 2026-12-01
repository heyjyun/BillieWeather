// The global Ask Billie panel (docs/architecture/ask-billie-global.md). Progressive enhancement:
// the panel only exists with JavaScript. The conversation is stored on the server for the signed-in
// person; this tab only remembers whether the panel was open or expanded, the
// financial-data switch and an unsent draft (sessionStorage), so the panel survives navigation.
// Answers are always rendered as text, never as HTML.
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

  // Parses a text/event-stream body; calls onEvent(name, data) for each complete event.
  async function readEvents(response, onEvent) {
    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";
    for (;;) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      var index;
      while ((index = buffer.search(/\r?\n\r?\n/)) >= 0) {
        var block = buffer.slice(0, index);
        buffer = buffer.slice(index).replace(/^\r?\n\r?\n/, "");
        var name = "message";
        var data = [];
        block.split(/\r?\n/).forEach(function (line) {
          if (line.indexOf("event:") === 0) name = line.slice(6).trim();
          else if (line.indexOf("data:") === 0) data.push(line.slice(5).replace(/^ /, ""));
        });
        if (!data.length) continue;
        var payload;
        try { payload = JSON.parse(data.join("\n")); } catch (error) { continue; }
        onEvent(name, payload);
      }
    }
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
    var financial = q("[data-abw-financial]");
    var dataStatus = q("[data-abw-data-status]");
    var hint = q("[data-abw-hint]");
    var settingsLink = q("[data-abw-settings]");
    var suggestions = q("[data-abw-suggestions]");
    var maximize = q("[data-abw-maximize]");
    var minimize = q("[data-abw-minimize]");
    var clear = q("[data-abw-clear]");
    if (!launcher || !panel || !log || !input || !form || !financial) return;

    var storeKey = root.dataset.storeKey || "billie-ask-widget";
    var store = null;
    try { store = window.sessionStorage; store.getItem(storeKey); } catch (error) { store = null; }
    var state = { view: "closed", maximized: false, financial: false, draft: "" };
    try { Object.assign(state, JSON.parse((store && store.getItem(storeKey)) || "{}")); } catch (error) { /* keep defaults */ }
    var loaded = false;
    var busy = false;
    var allowFinancial = false;
    var blockedByPreference = false;

    function persist() {
      if (!store) return;
      try { store.setItem(storeKey, JSON.stringify(state)); } catch (error) { /* storage full or blocked */ }
    }

    function showError(text) {
      if (!status) return;
      status.textContent = text || "";
      status.hidden = !text;
    }

    function updateFinancial() {
      var on = financial.checked && allowFinancial;
      root.classList.toggle("abw-financial-on", on);
      if (dataStatus) dataStatus.textContent = allowFinancial ? (on ? strings.financial_on : strings.financial_off) : strings.financial_unavailable;
      if (settingsLink) settingsLink.hidden = !blockedByPreference;
      if (dataStatus) dataStatus.hidden = !allowFinancial && !blockedByPreference;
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

    function finishAnswer(item, result) {
      var content = item.querySelector(".abw-bubble");
      item.classList.remove("abw-message-pending");
      content.textContent = result.answer || "";
      var author = item.querySelector(".abw-author");
      if (result.financial_context) author.appendChild(el("span", "abw-badge", strings.financial_on));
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
      input.disabled = value;
      if (send) { send.disabled = value; send.setAttribute("aria-busy", String(value)); }
      root.classList.toggle("abw-busy", value);
    }

    async function ask(question) {
      question = (question || "").trim();
      if (!question || busy || input.disabled) return;
      showError("");
      var useData = financial.checked && allowFinancial;
      var asked = bubble("user", question, { financial: useData });
      var pending = bubble("assistant", "", { pending: true });
      input.value = "";
      state.draft = "";
      persist();
      setBusy(true);
      var payload = { question: question, page: root.dataset.page, record_id: root.dataset.recordId || null, financial_context: useData };
      var text = "";
      var failed = null;
      var done = null;
      try {
        var streamable = typeof ReadableStream !== "undefined" && typeof TextDecoder !== "undefined";
        var response = await fetch(streamable ? root.dataset.streamUrl : root.dataset.messagesUrl, {
          method: "POST", credentials: "same-origin", body: JSON.stringify(payload),
          headers: Object.assign(jsonHeaders(), streamable ? { "Accept": "text/event-stream" } : {})
        });
        var type = response.headers.get("Content-Type") || "";
        if (streamable && response.ok && type.indexOf("text/event-stream") === 0 && response.body) {
          await readEvents(response, function (name, data) {
            if (name === "delta" && typeof data.text === "string") {
              text += data.text;
              var content = pending.querySelector(".abw-bubble");
              content.textContent = text;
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
        }
      } catch (error) {
        failed = strings.error;
      }
      if (done) {
        finishAnswer(pending, done);
      } else {
        pending.remove();
        asked.remove();
        input.value = question;
        state.draft = question;
        persist();
        if (empty && !log.querySelector(".abw-message")) { empty.hidden = false; suggestions.hidden = false; }
        showError(failed || strings.error);
      }
      setBusy(false);
      if (state.view === "open") input.focus({preventScroll: true});
    }

    function load() {
      if (loaded) return;
      loaded = true;
      input.disabled = true;
      send.disabled = true;
      var url = root.dataset.showUrl + "?" + new URLSearchParams({ page: root.dataset.page || "", record_id: root.dataset.recordId || "" }).toString();
      fetch(url, { credentials: "same-origin", headers: { "Accept": "application/json" }, cache: "no-store" })
        .then(function (response) { return response.ok ? response.json() : Promise.reject(response.status); })
        .then(function (data) {
          blockedByPreference = data.managed_ai_allowed === false;
          allowFinancial = data.managed_ai_allowed !== false && data.agent_tools !== false;
          if (!allowFinancial) financial.checked = false;
          financial.disabled = !allowFinancial;
          updateFinancial();
          if (hint && data.provider) hint.textContent = hint.dataset.template.replace("%{service}", data.provider);
          input.disabled = !data.available;
          send.disabled = !data.available;
          if (!data.available) {
            showError(strings.unavailable);
          }
          (data.messages || []).forEach(function (message) {
            bubble(message.role, message.content, { financial: message.role === "user" && message.financial_context });
          });
          if (suggestions) {
            suggestions.replaceChildren();
            (data.suggestions || []).forEach(function (suggestion) {
              var button = el("button", "abw-suggestion", suggestion.text);
              button.type = "button";
              button.disabled = !data.available;
              button.addEventListener("click", function () { ask(suggestion.text); });
              suggestions.appendChild(button);
            });
            suggestions.hidden = !!log.querySelector(".abw-message");
          }
        })
        .catch(function () { loaded = false; showError(strings.error); });
    }

    function open(focus) {
      state.view = "open";
      persist();
      render();
      load();
      if (focus) (input.disabled ? minimize : input).focus({preventScroll: true});
    }

    function shut() {
      state.view = "closed";
      persist();
      render();
      launcher.focus({preventScroll: true});
    }

    launcher.hidden = false;
    financial.checked = !!state.financial;
    input.value = state.draft || "";
    updateFinancial();
    render();
    if (state.view !== "closed") load();

    launcher.addEventListener("click", function () { if (state.view === "open") shut(); else open(true); });
    if (minimize) minimize.addEventListener("click", shut);
    if (maximize) maximize.addEventListener("click", function () {
      state.maximized = !state.maximized;
      persist();
      render();
    });
    financial.addEventListener("change", function () {
      state.financial = financial.checked;
      persist();
      updateFinancial();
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
