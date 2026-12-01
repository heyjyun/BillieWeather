// The global Ask Billie panel (docs/architecture/ask-billie-global.md). Progressive enhancement:
// the panel only exists with JavaScript. The conversation is stored on the server for the signed-in
// person; this tab only remembers whether the panel was open, minimized or expanded, the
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
    var body = q("[data-abw-body]");
    var log = q("[data-abw-log]");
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
    var contextLabel = q("[data-abw-context]");
    var providerLabel = q("[data-abw-provider]");
    var maximize = q("[data-abw-maximize]");
    var minimize = q("[data-abw-minimize]");
    var close = q("[data-abw-close]");
    var clear = q("[data-abw-clear]");
    if (!launcher || !panel || !log || !input || !form || !financial) return;

    var storeKey = root.dataset.storeKey || "billie-ask-widget";
    var store = null;
    try { store = window.sessionStorage; store.getItem(storeKey); } catch (error) { store = null; }
    var state = { view: "closed", maximized: false, financial: false, draft: "" };
    try { Object.assign(state, JSON.parse((store && store.getItem(storeKey)) || "{}")); } catch (error) { /* keep defaults */ }
    var loaded = false;
    var busy = false;
    var allowFinancial = true;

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
      if (settingsLink) settingsLink.hidden = allowFinancial;
    }

    function render() {
      var open = state.view !== "closed";
      panel.hidden = !open;
      launcher.hidden = open;
      launcher.setAttribute("aria-expanded", String(open));
      var minimized = state.view === "minimized";
      root.classList.toggle("abw-minimized", minimized);
      root.classList.toggle("abw-maximized", state.maximized && !minimized);
      if (body) body.hidden = minimized;
      if (minimize) {
        minimize.setAttribute("aria-expanded", String(!minimized));
        minimize.setAttribute("aria-label", minimized ? strings.expand : strings.minimize);
        minimize.title = minimized ? strings.expand : strings.minimize;
      }
      if (maximize) {
        maximize.setAttribute("aria-pressed", String(!!state.maximized));
        maximize.setAttribute("aria-label", state.maximized ? strings.restore : strings.maximize);
        maximize.title = state.maximized ? strings.restore : strings.maximize;
        maximize.hidden = minimized;
      }
      // A full-screen sheet (phones, or expanded) behaves as a modal dialog.
      var modal = open && !minimized && (state.maximized || window.matchMedia("(max-width: 640px)").matches);
      panel.setAttribute("aria-modal", String(modal));
      document.documentElement.classList.toggle("abw-sheet-open", modal);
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
      log.scrollTop = log.scrollHeight;
      return item;
    }

    function actionButton(parent, label, action) {
      var button = el("button", "bw-button bw-button-outline bw-button-small", label);
      button.type = "button";
      button.addEventListener("click", action);
      parent.appendChild(button);
      return button;
    }

    function post(url, payload) {
      return fetch(url, { method: "POST", credentials: "same-origin", headers: jsonHeaders(), body: JSON.stringify(payload) })
        .then(function (response) {
          return response.json().catch(function () { return {}; }).then(function (data) { return { ok: response.ok, data: data }; });
        });
    }

    // Changes proposed by the agent are applied only through the command bar's executor, after the
    // person presses Confirm here (preview → execute → undo).
    function showProposal(answer, proposal) {
      var plan = proposal && proposal.plan;
      if (!plan || !plan.fingerprint || !plan.planId || !Array.isArray(plan.operations)) return;
      var box = el("div", "abw-proposal");
      box.dataset.abwProposal = "";
      box.appendChild(el("p", "abw-proposal-title", summaryText(proposal.summary)));
      var list = el("ul");
      plan.operations.forEach(function (operation) {
        var before = Object.values(operation.before || {}).join(", ");
        var after = Object.values(operation.after || {}).join(", ");
        list.appendChild(el("li", null, [operation.target && operation.target.label, [before, after].filter(Boolean).join(" → ")].filter(Boolean).join(" · ")));
      });
      box.appendChild(list);
      box.appendChild(el("small", "abw-caption", strings.proposal_note));
      var actions = el("div", "abw-actions");
      var feedback = el("p", "abw-caption");
      feedback.setAttribute("role", "status");
      box.appendChild(actions);
      box.appendChild(feedback);
      answer.appendChild(box);
      var dismiss;
      var confirm = actionButton(actions, strings.confirm, function () {
        confirm.disabled = dismiss.disabled = true;
        post(root.dataset.executeUrl, { protocol: plan.protocol, plan: plan, idempotencyKey: plan.planId, confirmation: { confirmed: true } }).then(function (result) {
          if (!result.ok || result.data.status !== "succeeded") {
            feedback.textContent = result.data.code === "stale_preview" ? strings.stale : (summaryText(result.data.summary) || strings.changeError);
            dismiss.disabled = false;
            confirm.disabled = result.data.code === "stale_preview";
            return;
          }
          actions.replaceChildren();
          feedback.textContent = summaryText(result.data.summary);
          var token = result.data.undo && result.data.undo.token;
          if (!token) return;
          var undo = actionButton(actions, strings.undo, function () {
            undo.disabled = true;
            post(root.dataset.undoUrl, { token: token }).then(function (outcome) {
              feedback.textContent = summaryText(outcome.data.summary) || strings.changeError;
              if (outcome.ok && outcome.data.status === "succeeded") undo.remove(); else undo.disabled = false;
            }).catch(function () { feedback.textContent = strings.changeError; undo.disabled = false; });
          });
        }).catch(function () {
          feedback.textContent = strings.changeError;
          confirm.disabled = dismiss.disabled = false;
        });
      });
      dismiss = actionButton(actions, strings.dismiss, function () { box.remove(); });
    }

    function finishAnswer(item, result) {
      var content = item.querySelector(".abw-bubble");
      item.classList.remove("abw-message-pending");
      content.textContent = result.answer || "";
      var author = item.querySelector(".abw-author");
      if (result.provider) author.appendChild(el("span", "abw-provider", " · " + result.provider));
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
      (result.proposals || []).forEach(function (proposal) { showProposal(item, proposal); });
      log.scrollTop = log.scrollHeight;
    }

    function setBusy(value) {
      busy = value;
      input.disabled = value;
      if (send) { send.disabled = value; send.setAttribute("aria-busy", String(value)); }
      root.classList.toggle("abw-busy", value);
    }

    async function ask(question) {
      question = (question || "").trim();
      if (!question || busy) return;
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
              log.scrollTop = log.scrollHeight;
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
        showError(failed || strings.error);
      }
      setBusy(false);
      input.focus();
    }

    function load() {
      if (loaded) return;
      loaded = true;
      var url = root.dataset.showUrl + "?" + new URLSearchParams({ page: root.dataset.page || "", record_id: root.dataset.recordId || "" }).toString();
      fetch(url, { credentials: "same-origin", headers: { "Accept": "application/json" }, cache: "no-store" })
        .then(function (response) { return response.ok ? response.json() : Promise.reject(response.status); })
        .then(function (data) {
          if (contextLabel && data.context) contextLabel.textContent = data.context.label;
          allowFinancial = data.managed_ai_allowed !== false && data.agent_tools !== false;
          if (!allowFinancial) financial.checked = false;
          financial.disabled = !allowFinancial;
          updateFinancial();
          if (providerLabel && data.provider) providerLabel.textContent = providerLabel.dataset.template.replace("%{service}", data.provider);
          if (hint && data.provider) hint.textContent = hint.dataset.template.replace("%{service}", data.provider);
          if (!data.available) {
            showError(strings.unavailable);
            input.disabled = true;
            if (send) send.disabled = true;
          }
          (data.messages || []).forEach(function (message) {
            var item = bubble(message.role, message.content, { financial: message.role === "user" && message.financial_context });
            if (message.role === "assistant" && message.provider) item.querySelector(".abw-author").appendChild(el("span", "abw-provider", " · " + message.provider));
          });
          if (suggestions) {
            suggestions.replaceChildren();
            (data.suggestions || []).forEach(function (suggestion) {
              var button = el("button", "abw-suggestion", suggestion.text);
              button.type = "button";
              button.addEventListener("click", function () { ask(suggestion.text); });
              suggestions.appendChild(button);
            });
            suggestions.hidden = false;
          }
        })
        .catch(function () { loaded = false; showError(strings.error); });
    }

    function open(focus) {
      state.view = "open";
      persist();
      render();
      load();
      if (focus) input.focus();
    }

    function shut() {
      state.view = "closed";
      persist();
      render();
      launcher.focus();
    }

    launcher.hidden = false;
    financial.checked = !!state.financial;
    input.value = state.draft || "";
    updateFinancial();
    render();
    if (state.view !== "closed") load();

    launcher.addEventListener("click", function () { open(true); });
    if (close) close.addEventListener("click", shut);
    if (minimize) minimize.addEventListener("click", function () {
      state.view = state.view === "minimized" ? "open" : "minimized";
      persist();
      render();
      if (state.view === "open") input.focus(); else minimize.focus();
    });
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

    // Keyboard: Esc closes the panel and returns focus to the launcher; Tab stays inside the open panel.
    panel.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        event.preventDefault();
        shut();
        return;
      }
      if (event.key !== "Tab") return;
      var focusable = Array.prototype.filter.call(panel.querySelectorAll("button, [href], input, textarea, select, [tabindex]:not([tabindex='-1'])"), function (node) {
        return !node.disabled && !node.hidden && node.offsetParent !== null;
      });
      if (!focusable.length) return;
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    window.addEventListener("resize", render);
  }

  // Another floating Ask Billie launcher (a separate overlay was being built in parallel, see
  // docs/architecture/ask-billie-global.md "Overlap"). When one is on the page this panel yields:
  // it hides itself completely, so two launchers never stack in the corner.
  function otherLauncher(root) {
    var label = "";
    try { label = (JSON.parse(root.dataset.strings || "{}").launcher || "").trim(); } catch (error) { label = ""; }
    return Array.prototype.some.call(document.querySelectorAll("[data-ask-billie-overlay], [data-ask-billie-launcher], button[aria-controls], a[aria-controls]"), function (node) {
      if (root.contains(node)) return false;
      if (node.matches("[data-ask-billie-overlay], [data-ask-billie-launcher]")) return true;
      var text = (node.getAttribute("aria-label") || node.textContent || "").trim();
      return !!label && (text === label || text === "Ask Billie");
    });
  }

  function yieldIfNeeded(root) {
    if (!otherLauncher(root)) return false;
    root.hidden = true;
    root.dataset.abwYielded = "1";
    document.documentElement.classList.remove("abw-sheet-open");
    return true;
  }

  function init() {
    document.querySelectorAll("[data-ask-billie-widget]").forEach(function (root) {
      if (!yieldIfNeeded(root)) setup(root);
    });
  }
  if (typeof MutationObserver !== "undefined") {
    new MutationObserver(function () {
      document.querySelectorAll("[data-ask-billie-widget]:not([data-abw-yielded])").forEach(yieldIfNeeded);
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
  document.addEventListener("turbo:load", init);
})();
