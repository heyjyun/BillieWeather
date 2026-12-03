// Financing Engine dialog (progressive enhancement, no build step).
//
// - Any element with [data-open-financing] (optional data-asset-id, data-account-id, data-tool,
//   data-financing-url) opens <dialog id="financing-engine-dialog" class="bw-modal bw-financing-dialog">,
//   creating it when absent, and loads `/app/financing?frame=1&...` into it. Without JavaScript the
//   opener is an ordinary link to the full page.
// - Inside the dialog, forms marked [data-financing-form] and links marked [data-financing-nav] within
//   [data-financing-engine] are fetched with frame=1 and the dialog content is swapped; the page
//   underneath is untouched.
// - Escape (native dialog cancel) or [data-financing-close] closes; focus returns to the opener.
// - Loading / error text: data-loading-text / data-error-text on the dialog or the opener, else English.
// - Record repayment forms ([data-repayment-form], dialog or full page): the principal is recomputed live as
//   payment - interest - fees - escrow (in cents) while the person edits the split; the server recomputes and
//   validates everything again on preview / record, so this is display only. A blank interest is unknown, never 0:
//   the live principal is hidden until it is filled (data-state="interest_required").
//   Tested headlessly: clients/universal/test/financingEngineRepayment.test.ts.
(function () {
  "use strict";

  var DIALOG_ID = "financing-engine-dialog";
  var DEFAULT_URL = "/app/financing";
  var opener = null;
  var requestSeq = 0;

  function csrfToken() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute("content") : "";
  }

  function text(dialog, key, fallback) {
    var value = (dialog && dialog.getAttribute("data-" + key)) || (opener && opener.getAttribute("data-financing-" + key)) || "";
    return value || fallback;
  }

  function ensureDialog() {
    var dialog = document.getElementById(DIALOG_ID);
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = DIALOG_ID;
    dialog.className = "bw-modal bw-financing-dialog";
    dialog.setAttribute("aria-labelledby", "financing-engine-title");
    dialog.addEventListener("close", function () {
      var target = opener;
      opener = null;
      if (target && typeof target.focus === "function" && document.contains(target)) target.focus();
    });
    dialog.addEventListener("click", function (event) {
      if (event.target === dialog) dialog.close(); // backdrop click
    });
    document.body.appendChild(dialog);
    return dialog;
  }

  function withFrame(url) {
    var parsed = new URL(url, window.location.href);
    parsed.searchParams.set("frame", "1");
    return parsed.toString();
  }

  function setStatus(dialog, kind, message) {
    dialog.setAttribute("aria-busy", kind === "loading" ? "true" : "false");
    var box = document.createElement("div");
    box.className = "bw-financing-dialog-status";
    box.setAttribute("role", kind === "error" ? "alert" : "status");
    box.setAttribute("data-financing-state", kind);
    box.textContent = message;
    if (kind === "error") {
      var close = document.createElement("button");
      close.type = "button";
      close.className = "bw-button bw-button-outline bw-button-small";
      close.setAttribute("data-financing-close", "");
      close.textContent = text(dialog, "close-text", "Close");
      box.appendChild(document.createElement("br"));
      box.appendChild(close);
    }
    return box;
  }

  function showLoading(dialog) {
    var existing = dialog.querySelector("[data-financing-engine]");
    if (existing) {
      existing.setAttribute("aria-busy", "true");
      existing.classList.add("is-loading");
      return;
    }
    dialog.replaceChildren(setStatus(dialog, "loading", text(dialog, "loading-text", "Loading…")));
  }

  function showError(dialog) {
    dialog.replaceChildren(setStatus(dialog, "error", text(dialog, "error-text", "The Financing Engine could not be loaded. Please try again.")));
    var button = dialog.querySelector("[data-financing-close]");
    if (button) button.focus();
  }

  function swap(dialog, html, focusHeading) {
    dialog.removeAttribute("aria-busy");
    dialog.innerHTML = html;
    if (focusHeading) {
      var heading = dialog.querySelector("h1, h2, h3");
      if (heading) {
        if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
        heading.focus();
      }
    }
    var result = dialog.querySelector("#financing-result, #financing-notice, #financing-terms-error, #financing-scenario-error, #financing-repayment-error, #financing-split-error, #financing-recurring-error");
    if (!focusHeading && result) {
      result.setAttribute("tabindex", "-1");
      result.focus();
    } else if (!focusHeading) {
      var title = dialog.querySelector("#financing-engine-title");
      if (title) title.focus();
    }
  }

  function load(dialog, url, options, focusHeading) {
    var seq = ++requestSeq;
    showLoading(dialog);
    var init = options || {};
    init.credentials = "same-origin";
    init.headers = Object.assign({ "Accept": "text/html", "X-Requested-With": "XMLHttpRequest", "X-CSRF-Token": csrfToken() }, init.headers || {});
    return fetch(url, init).then(function (response) {
      if (seq !== requestSeq) return;
      // 422 still carries the fragment (validation messages); anything else non-2xx is an error.
      if (!response.ok && response.status !== 422) throw new Error("HTTP " + response.status);
      return response.text().then(function (html) {
        if (seq !== requestSeq) return;
        if (!/data-financing-engine/.test(html)) throw new Error("unexpected response");
        swap(dialog, html, focusHeading);
      });
    }).catch(function () {
      if (seq === requestSeq) showError(dialog);
    });
  }

  function openFrom(element) {
    var dialog = ensureDialog();
    opener = element;
    var url = new URL(element.getAttribute("data-financing-url") || DEFAULT_URL, window.location.href);
    var params = { asset_id: "data-asset-id", account_id: "data-account-id", tool: "data-tool" };
    Object.keys(params).forEach(function (name) {
      var value = element.getAttribute(params[name]);
      if (value) url.searchParams.set(name, value);
    });
    ["loading", "error"].forEach(function (key) {
      var value = element.getAttribute("data-financing-" + key);
      if (value && !dialog.getAttribute("data-" + key + "-text")) dialog.setAttribute("data-" + key + "-text", value);
    });
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    load(dialog, withFrame(url.toString()), { method: "GET" }, true);
  }

  function inDialog(element) {
    return element.closest("#" + DIALOG_ID) && element.closest("[data-financing-engine]");
  }

  document.addEventListener("click", function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var target = event.target;
    if (!(target instanceof Element)) return;

    var openerElement = target.closest("[data-open-financing]");
    if (openerElement && !openerElement.closest("#" + DIALOG_ID)) {
      event.preventDefault();
      openFrom(openerElement);
      return;
    }

    var closer = target.closest("[data-financing-close]");
    if (closer && closer.closest("#" + DIALOG_ID)) {
      event.preventDefault();
      closer.closest("dialog").close();
      return;
    }

    var nav = target.closest("a[data-financing-nav]");
    if (nav && inDialog(nav)) {
      event.preventDefault();
      load(nav.closest("dialog"), withFrame(nav.href), { method: "GET" }, false);
    }
  });

  // "1,234.56" / "1.234,56" / "1234.5" -> integer cents, "" -> 0, anything else -> null.
  function cents(value) {
    var text = String(value || "").replace(/[\s\u00a0'’]/g, "");
    if (!text) return 0;
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text) || /^\d+,\d{1,2}$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
    else text = text.replace(/,/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
    var parts = text.split(".");
    return parseInt(parts[0], 10) * 100 + (parts[1] ? parseInt((parts[1] + "0").slice(0, 2), 10) : 0);
  }

  function updatePrincipal(form) {
    var live = form.querySelector("[data-repayment-principal-live]");
    if (!live) return;
    var values = {};
    var interestBlank = false;
    ["payment", "interest", "fees", "escrow"].forEach(function (part) {
      var input = form.querySelector('[data-repayment-part="' + part + '"]');
      if (part === "interest" && input && !String(input.value || "").trim()) interestBlank = true;
      values[part] = input ? cents(input.value) : 0;
    });
    var wrapper = live.closest("[data-principal-live]");
    var invalid = Object.keys(values).some(function (key) { return values[key] === null; });
    // A blank interest is unknown, never 0: without it there is no principal to show (the server refuses it too).
    var principal = (invalid || interestBlank) ? null : values.payment - values.interest - values.fees - values.escrow;
    live.setAttribute("data-state", invalid ? "invalid" : (interestBlank ? "interest_required" : "ok"));
    if (principal === null || values.payment <= 0) { live.textContent = ""; if (wrapper) wrapper.hidden = true; return; }
    var currency = live.getAttribute("data-currency") || "USD";
    var formatted;
    try {
      formatted = new Intl.NumberFormat(document.documentElement.lang || undefined, { style: "currency", currency: currency }).format(principal / 100);
    } catch (error) {
      formatted = (principal / 100).toFixed(2);
    }
    live.textContent = formatted;
    live.setAttribute("data-negative", principal < 0 ? "true" : "false");
    if (wrapper) wrapper.hidden = false;
  }

  document.addEventListener("input", function (event) {
    var target = event.target;
    if (!(target instanceof Element) || !target.matches("[data-repayment-part]")) return;
    var form = target.closest("form[data-repayment-form]");
    if (form) updatePrincipal(form);
  });

  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches("[data-financing-form]") || !inDialog(form)) return;
    event.preventDefault();
    var data = new FormData(form);
    if (event.submitter && event.submitter.name) data.append(event.submitter.name, event.submitter.value);
    data.set("frame", "1");
    var method = (form.getAttribute("method") || "post").toUpperCase();
    var dialog = form.closest("dialog");
    if (method === "GET") {
      var url = new URL(form.action, window.location.href);
      data.forEach(function (value, key) { url.searchParams.append(key, value); });
      load(dialog, url.toString(), { method: "GET" }, false);
    } else {
      load(dialog, withFrame(form.action), { method: "POST", body: data }, false);
    }
  }, true);
})();
