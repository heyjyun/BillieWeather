// Fixed Assets page behaviour (progressive enhancement; every action also works without JavaScript).
// Quick Add dialog, creation-method tabs, Asset Type → suggested Category, category-specific Additional
// Details, the one-row Financing selector, and "Estimate market value" (never saves anything by itself).
(function () {
  "use strict";
  var lastOpener = null;

  function dialog() { return document.getElementById("quick-add-asset"); }

  function openQuickAdd(opener) {
    var d = dialog();
    if (!d || typeof d.showModal !== "function") return false;
    lastOpener = opener || null;
    if (!d.open) d.showModal();
    var first = d.querySelector("[data-method][aria-selected='true']") || d.querySelector("input, select, textarea");
    if (first) first.focus();
    return true;
  }

  document.addEventListener("click", function (event) {
    var opener = event.target.closest("[data-open-quick-add]");
    if (opener && openQuickAdd(opener)) { event.preventDefault(); return; }
    var closer = event.target.closest("[data-close-dialog]");
    if (closer) {
      var d = closer.closest("dialog");
      if (d) { event.preventDefault(); d.close(); if (lastOpener) lastOpener.focus(); }
      return;
    }
    var method = event.target.closest(".fa-method[data-method]");
    if (method) { event.preventDefault(); selectMethod(method.closest("[data-quick-add]"), method.dataset.method); }
  });

  function selectMethod(root, name) {
    if (!root) return;
    root.querySelectorAll(".fa-method[data-method]").forEach(function (tab) { tab.setAttribute("aria-selected", String(tab.dataset.method === name)); });
    root.querySelectorAll(".fa-method-panel[data-panel]").forEach(function (panel) { panel.hidden = panel.dataset.panel !== name; });
  }

  function setDisabled(container, disabled) {
    container.querySelectorAll("input, select, textarea").forEach(function (field) { field.disabled = disabled; });
  }

  function showCategoryFields(form, category) {
    form.querySelectorAll("[data-for-category]").forEach(function (set) {
      var active = set.dataset.forCategory === category;
      set.hidden = !active;
      setDisabled(set, !active);
    });
  }

  function categoryValue(select) {
    var value = select.value || "";
    if (value.indexOf("custom:") !== 0) return value;
    var option = select.selectedOptions[0];
    return (option && option.dataset.base) || "other";
  }

  function connectForm(form) {
    if (form.dataset.faConnected) return;
    form.dataset.faConnected = "1";
    var type = form.querySelector("[data-asset-type-select]");
    var category = form.querySelector("[data-category-select]");
    var hint = form.querySelector("[data-category-hint]");
    var touched = false;
    if (category) {
      category.addEventListener("change", function () { touched = true; if (hint) hint.hidden = true; showCategoryFields(form, categoryValue(category)); });
    }
    if (type && category) {
      type.addEventListener("change", function () {
        var option = type.selectedOptions[0];
        var suggested = option && option.dataset.category;
        if (suggested && !touched) {
          category.value = suggested;
          if (hint) hint.hidden = false;
          showCategoryFields(form, suggested);
        }
      });
    }
    var financing = form.querySelector("[data-financing-choice]");
    if (financing) {
      var sync = function () {
        form.querySelectorAll("[data-financing-panel]").forEach(function (panel) {
          var active = panel.dataset.financingPanel === financing.value;
          panel.hidden = !active;
          setDisabled(panel, !active);
        });
      };
      financing.addEventListener("change", sync);
      sync();
    }
    connectEstimate(form);
  }

  function field(form, name) { var el = form.querySelector("[name='" + name + "']"); return el ? el.value : ""; }

  function connectEstimate(form) {
    var link = form.querySelector("[data-estimate-url]");
    var box = form.querySelector("[data-estimate-result]");
    if (!link || !box) return;
    var text = {};
    try { text = JSON.parse(box.dataset.i18n || "{}"); } catch (e) { text = {}; }
    link.hidden = false;
    link.addEventListener("click", function () {
      var token = document.querySelector("meta[name='csrf-token']");
      var body = new FormData();
      ["category", "currency", "purchase_price", "acquisition_costs"].forEach(function (key) { body.append("fixed_asset[" + key + "]", field(form, "fixed_asset[" + key + "]")); });
      box.hidden = false;
      box.textContent = text.working || "…";
      fetch(link.dataset.estimateUrl, { method: "POST", body: body, headers: { "Accept": "application/json", "X-CSRF-Token": token ? token.content : "" }, credentials: "same-origin" })
        .then(function (response) { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
        .then(function (data) { render(form, box, text, data.result || {}); })
        .catch(function () { box.textContent = text.insufficient || ""; });
    });
  }

  function line(label, value) {
    var row = document.createElement("div");
    var dt = document.createElement("dt"); dt.textContent = label;
    var dd = document.createElement("dd"); dd.textContent = value;
    row.append(dt, dd);
    return row;
  }

  function render(form, box, text, result) {
    box.textContent = "";
    if (result.status !== "estimated") {
      var p = document.createElement("p"); p.textContent = text.insufficient || ""; box.append(p);
      var refs = result.references || {};
      Object.keys(refs).forEach(function (key) {
        var small = document.createElement("small"); small.className = "bw-caption";
        small.textContent = ((text.references || {})[key] || key) + ": " + refs[key] + " " + (result.currency || "");
        box.append(small);
      });
      return;
    }
    var dl = document.createElement("dl"); dl.className = "fa-facts";
    dl.append(line(text.suggestion, result.amount + " " + result.currency));
    if (result.range_low && result.range_high) dl.append(line(text.range, result.range_low + " – " + result.range_high));
    dl.append(line(text.method, (text.methods || {})[result.method] || result.method));
    dl.append(line(text.confidence, (text.confidences || {})[result.confidence] || "—"));
    dl.append(line(text.comparables, String(result.comparable_count || 0)));
    box.append(dl);
    // Asking prices or the person's own estimate are never presented as a verified market value.
    if (result.verified === false) {
      var badge = document.createElement("span"); badge.className = "bw-badge"; badge.dataset.unverified = ""; badge.textContent = text.not_verified || "";
      box.append(badge);
    }
    var use = document.createElement("button"); use.type = "button"; use.className = "bw-button bw-button-dark bw-button-small"; use.textContent = text.use;
    var dismiss = document.createElement("button"); dismiss.type = "button"; dismiss.className = "bw-link-button"; dismiss.textContent = text.dismiss;
    use.addEventListener("click", function () {
      var set = function (id, value) { var el = form.querySelector("#" + id); if (el) el.value = value == null ? "" : value; };
      set("initial_current_value", result.amount);
      set("initial_source", "market_estimate");
      set("initial_method", result.method);
      set("initial_range_low", result.range_low);
      set("initial_range_high", result.range_high);
      set("initial_confidence", result.confidence);
      set("initial_comparable_count", result.comparable_count);
      set("initial_evidence", JSON.stringify(result.evidence || []));
      box.hidden = true;
    });
    dismiss.addEventListener("click", function () { box.hidden = true; box.textContent = ""; });
    box.append(use, dismiss);
  }

  function init() {
    document.querySelectorAll("form[data-asset-form]").forEach(connectForm);
    document.querySelectorAll("[data-quick-add]").forEach(function (root) {
      var selected = root.querySelector(".fa-method[aria-selected='true']");
      selectMethod(root, selected ? selected.dataset.method : "manual");
    });
    var d = dialog();
    if (d && d.hasAttribute("data-open-on-load")) openQuickAdd(null);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
