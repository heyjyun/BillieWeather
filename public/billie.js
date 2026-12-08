// BillieWeather progressive enhancements. Pages work without this file.
(function () {
  "use strict";

  function normalize(text) {
    return (text || "").toString().normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  }

  var searchableSelects = new WeakMap();

  function setupSearchableSelects() {
    var roots = document.querySelectorAll("[data-searchable-select]");
    if (!roots.length) return;
    import("./searchable-select.mjs").then(function (module) {
      roots.forEach(function (root) {
        if (root.isConnected && !searchableSelects.has(root)) {
          searchableSelects.set(root, module.connectSearchableSelect(root));
        }
      });
    });
  }

  document.addEventListener("turbo:before-cache", function () {
    document.querySelectorAll("[data-searchable-select]").forEach(function (root) {
      searchableSelects.get(root)?.reset();
    });
  });

  // Support modal: a native <dialog>, so Esc, focus containment and returning focus
  // to the trigger come from the browser. Clicking the dimmed backdrop also closes it.
  function setupDialogTrigger(trigger) {
    if (trigger.dataset.dialogReady) return;
    var dialog = document.getElementById(trigger.dataset.dialogOpen);
    if (!dialog || typeof dialog.showModal !== "function") return;
    trigger.dataset.dialogReady = "1";
    trigger.setAttribute("aria-expanded", "false");
    trigger.addEventListener("click", function (event) {
      // Links (like "Support us" in the header) fall back to /features#support without JS.
      event.preventDefault();
      if (dialog.open) return;
      dialog.showModal();
      trigger.setAttribute("aria-expanded", "true");
    });
    if (dialog.dataset.dialogReady) return;
    dialog.dataset.dialogReady = "1";
    dialog.addEventListener("close", function () {
      trigger.setAttribute("aria-expanded", "false");
      if (document.activeElement === document.body) trigger.focus();
    });
    dialog.addEventListener("click", function (event) {
      if (event.target !== dialog) return;
      var box = dialog.getBoundingClientRect();
      var inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
      if (!inside) dialog.close();
    });
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      (document.querySelector("dialog[open]") || document.body).appendChild(area);
      area.select();
      var copied = false;
      try { copied = document.execCommand("copy"); } catch (error) { copied = false; }
      area.remove();
      if (copied) resolve(); else reject(new Error("copy failed"));
    });
  }

  // "Copy Note" copies the whole payment note, e.g. "jyun donation".
  function setupCopyButton(button) {
    if (button.dataset.copyReady) return;
    button.dataset.copyReady = "1";
    var label = button.querySelector("span") || button;
    var original = label.textContent;
    button.addEventListener("click", function () {
      var text = button.dataset.copyText || "";
      var status = document.querySelector("[data-copy-status]");
      copyText(text).then(function () {
        label.textContent = button.dataset.copiedLabel || original;
        button.classList.add("is-copied");
        if (status) status.textContent = (button.dataset.copiedLabel || "") + " " + text;
        setTimeout(function () { label.textContent = original; button.classList.remove("is-copied"); }, 2000);
      }, function () {
        // Clipboard unavailable: select the note so it can be copied by hand.
        var code = button.parentElement && button.parentElement.querySelector("code");
        if (code && window.getSelection) {
          var range = document.createRange();
          range.selectNodeContents(code);
          window.getSelection().removeAllRanges();
          window.getSelection().addRange(range);
        }
      });
    });
  }

  // "Enlarge" opens the QR code in a larger view on top of the support modal, so it is
  // easy to scan from another phone or to long-press and save. Without <dialog>
  // support the link simply opens the image in a new tab.
  function setupQrZoom(link) {
    if (link.dataset.qrZoomReady) return;
    var zoom = document.getElementById("support-qr-zoom");
    if (!zoom || typeof zoom.showModal !== "function") return;
    link.dataset.qrZoomReady = "1";
    link.addEventListener("click", function (event) {
      event.preventDefault();
      var image = zoom.querySelector("[data-qr-zoom-image]");
      var title = zoom.querySelector("[data-qr-zoom-title]");
      image.src = link.getAttribute("href");
      image.alt = (link.querySelector("img") || {}).alt || link.dataset.qrTitle || "";
      if (title) title.textContent = link.dataset.qrTitle || "";
      if (!zoom.open) zoom.showModal();
    });
    if (zoom.dataset.qrZoomReady) return;
    zoom.dataset.qrZoomReady = "1";
    zoom.addEventListener("click", function (event) {
      if (event.target === zoom) zoom.close();
      event.stopPropagation();
    });
  }

  // Admin → Payment Methods: show the chosen file before it is saved.
  function setupQrPreview(input) {
    if (input.dataset.qrPreviewReady) return;
    input.dataset.qrPreviewReady = "1";
    var card = input.closest("[data-payment-method]");
    var preview = card && card.querySelector("[data-qr-preview]");
    if (!preview || !window.URL || !URL.createObjectURL) return;
    var image = preview.querySelector("img");
    input.addEventListener("change", function () {
      if (image.src) URL.revokeObjectURL(image.src);
      var file = input.files && input.files[0];
      if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) { preview.hidden = true; image.removeAttribute("src"); return; }
      image.src = URL.createObjectURL(file);
      preview.hidden = false;
    });
  }

  // This layout has no Turbo/UJS, so honor data-confirm on forms here.
  function setupConfirmForm(form) {
    if (form.dataset.confirmReady) return;
    form.dataset.confirmReady = "1";
    form.addEventListener("submit", function (event) {
      if (!window.confirm(form.dataset.confirm)) event.preventDefault();
    });
  }

  // One shared form with many submit buttons (Settings > Your database): each button carries its own
  // data-confirm text and formaction, so ask with the button that was pressed.
  function setupSubmitterConfirm(form) {
    if (form.dataset.confirmReady) return;
    form.dataset.confirmReady = "1";
    form.addEventListener("submit", function (event) {
      var text = event.submitter && event.submitter.dataset.confirm;
      if (text && !window.confirm(text)) event.preventDefault();
    });
  }

  // Statement account assignment: the forms exist once in a <template>; a row gets its copy when first opened.
  function setupAccountAssignments() {
    var template = document.getElementById("bw-account-assignment-template");
    if (!template) return;
    document.querySelectorAll("details.bw-account-assignment[data-statement-id]").forEach(function (details) {
      if (details.dataset.assignmentReady) return;
      details.dataset.assignmentReady = "1";
      function fill() {
        if (details.dataset.assignmentFilled) return;
        details.dataset.assignmentFilled = "1";
        if (details.querySelector("form")) return; // rendered by the server (?assign=<id>)
        var id = details.dataset.statementId;
        var copy = template.content.cloneNode(true);
        function swap(value) { return value.replace(/__ID__/g, id); }
        copy.querySelectorAll("[id],[for],[action]").forEach(function (node) {
          ["id", "for", "action"].forEach(function (name) { if (node.hasAttribute(name)) node.setAttribute(name, swap(node.getAttribute(name))); });
        });
        var token = document.querySelector('meta[name="csrf-token"]');
        copy.querySelectorAll('input[name="authenticity_token"]').forEach(function (input) { if (token) input.value = token.content; });
        var select = copy.querySelector("select[name=bank_account_id]");
        if (select) select.value = details.dataset.bankAccountId || "";
        details.appendChild(copy);
        var again = details.querySelector("noscript");
        if (again) again.remove();
      }
      if (details.open) fill(); else details.addEventListener("toggle", fill);
    });
  }

  // Theme menu (System / Light / Dark). The choice stays in this browser only (see /billie-theme.js).
  function storageGet(key) { try { return window.localStorage.getItem(key); } catch (error) { return null; } }
  function storageSet(key, value) { try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch (error) { /* ignore */ } }

  function setupThemeMenu(menu) {
    if (menu.dataset.themeReady) return;
    menu.dataset.themeReady = "1";
    menu.hidden = false;
    var buttons = menu.querySelectorAll("[data-theme-choice]");
    function apply(choice) {
      if (choice === "light" || choice === "dark") document.documentElement.setAttribute("data-theme", choice);
      else document.documentElement.removeAttribute("data-theme");
      buttons.forEach(function (button) { button.setAttribute("aria-pressed", button.dataset.themeChoice === choice ? "true" : "false"); });
    }
    apply(storageGet("billie.theme") || "system");
    buttons.forEach(function (button) {
      button.addEventListener("click", function () {
        var choice = button.dataset.themeChoice;
        storageSet("billie.theme", choice === "system" ? null : choice);
        document.querySelectorAll("[data-theme-menu]").forEach(function (other) {
          other.querySelectorAll("[data-theme-choice]").forEach(function (b) { b.setAttribute("aria-pressed", b.dataset.themeChoice === choice ? "true" : "false"); });
        });
        apply(choice);
        menu.open = false;
        menu.querySelector("summary").focus();
      });
    });
  }

  // Settings › Appearance › Sidebar layout: Grouped (default) or Flat. Kept in this browser only and applied
  // at once (html[data-sidebar-layout], also set before first paint by /billie-theme.js). It only shows or
  // hides the category headings; the sidebar entries, their categories and their order never change.
  function setupSidebarLayout(root) {
    if (root.dataset.layoutReady) return;
    root.dataset.layoutReady = "1";
    root.hidden = false;
    var status = root.querySelector("[data-sidebar-layout-status]");
    var current = storageGet("billie.sidebarLayout") === "flat" ? "flat" : "grouped";
    root.querySelectorAll("input[name=sidebar_layout]").forEach(function (input) {
      input.checked = input.value === current;
      input.addEventListener("change", function () {
        if (!input.checked) return;
        var flat = input.value === "flat";
        storageSet("billie.sidebarLayout", flat ? "flat" : null);
        if (flat) document.documentElement.setAttribute("data-sidebar-layout", "flat");
        else document.documentElement.removeAttribute("data-sidebar-layout");
        if (status) status.textContent = flat ? status.dataset.savedFlat : status.dataset.savedGrouped;
      });
    });
  }

  // Sidebar display mode: Expanded (default, resizable), Compact (html[data-sidebar="collapsed"], the
  // existing attribute value — kept so the collapsed CSS never needed a rename) or Hidden
  // (html[data-sidebar="hidden"], new). Settings › Appearance › Sidebar Appearance and the Expanded sidebar's
  // resize handle read and write the same state; a "billie:sidebarmode" event keeps every control in sync,
  // since the toggle button, the hide button and the settings radios can all be on the same page at once.
  var SIDEBAR_WIDTH_MIN = 200, SIDEBAR_WIDTH_MAX = 420, SIDEBAR_WIDTH_DEFAULT = 256;
  function clampSidebarWidth(width) { return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(width) || SIDEBAR_WIDTH_DEFAULT)); }
  function currentSidebarMode() {
    var attr = document.documentElement.getAttribute("data-sidebar");
    return attr === "collapsed" || attr === "hidden" ? attr : "expanded";
  }
  function applySidebarMode(mode) {
    if (mode === "collapsed" || mode === "hidden") document.documentElement.setAttribute("data-sidebar", mode);
    else document.documentElement.removeAttribute("data-sidebar");
    storageSet("billie.sidebar.mode", mode);
    storageSet("billie.sidebar", null); // retire the legacy boolean once the mode is explicitly saved
    if (mode !== "hidden") storageSet("billie.sidebar.lastVisibleMode", mode);
    document.dispatchEvent(new CustomEvent("billie:sidebarmode"));
  }
  function setSidebarWidth(width) {
    var next = clampSidebarWidth(width);
    document.documentElement.style.setProperty("--bw-sidebar-width", next + "px");
    storageSet("billie.sidebar.width", String(next));
    document.dispatchEvent(new CustomEvent("billie:sidebarwidth"));
    return next;
  }
  function currentSidebarWidth() {
    var saved = parseInt(storageGet("billie.sidebar.width"), 10);
    return clampSidebarWidth(saved || SIDEBAR_WIDTH_DEFAULT);
  }

  // Clicking the sidebar toggle switches Expanded ↔ Compact only (§3); Hide/Restore are separate controls.
  function setupSidebarToggle(button) {
    if (button.dataset.sidebarReady) return;
    button.dataset.sidebarReady = "1";
    button.hidden = false;
    function sync() {
      var collapsed = currentSidebarMode() === "collapsed";
      button.setAttribute("aria-expanded", collapsed ? "false" : "true");
      var label = collapsed ? button.dataset.expandLabel : button.dataset.collapseLabel;
      button.setAttribute("aria-label", label);
      button.setAttribute("title", label);
    }
    sync();
    document.addEventListener("billie:sidebarmode", sync);
    button.addEventListener("click", function () { applySidebarMode(currentSidebarMode() === "collapsed" ? "expanded" : "collapsed"); });
  }

  // Hide sidebar (inside the sidebar itself, next to the toggle) and Show sidebar (in the main header,
  // visible only while hidden via CSS: html[data-sidebar="hidden"] .bw-sidebar-restore). §1, §3.
  function setupSidebarHide(button) {
    if (button.dataset.hideReady) return;
    button.dataset.hideReady = "1";
    button.hidden = false;
    button.addEventListener("click", function () { applySidebarMode("hidden"); });
  }
  function setupSidebarRestore(button) {
    if (button.dataset.restoreReady) return;
    button.dataset.restoreReady = "1";
    button.addEventListener("click", function () { applySidebarMode(storageGet("billie.sidebar.lastVisibleMode") === "collapsed" ? "collapsed" : "expanded"); });
  }

  // Drag-to-resize the Expanded sidebar (§2: 200-420px, default 256). Width applies live via the CSS custom
  // property while dragging and is written to storage only on pointer-up/keyup, never mid-drag.
  function setupSidebarResize(handle) {
    if (handle.dataset.resizeReady) return;
    handle.dataset.resizeReady = "1";
    var drag = null;
    function reflect(width) { handle.setAttribute("aria-valuenow", String(width)); }
    reflect(currentSidebarWidth());
    handle.addEventListener("pointerdown", function (event) {
      if (event.button !== 0) return;
      drag = { x: event.clientX, width: currentSidebarWidth() };
      handle.setPointerCapture(event.pointerId);
      handle.classList.add("is-active");
      document.documentElement.setAttribute("data-sidebar-resizing", "1");
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    });
    handle.addEventListener("pointermove", function (event) {
      if (!drag) return;
      var maxAllowed = Math.min(SIDEBAR_WIDTH_MAX, window.innerWidth - 280);
      var next = Math.min(maxAllowed, Math.max(SIDEBAR_WIDTH_MIN, drag.width + (event.clientX - drag.x)));
      document.documentElement.style.setProperty("--bw-sidebar-width", next + "px");
      reflect(next);
    });
    function endDrag() {
      if (!drag) return;
      drag = null;
      handle.classList.remove("is-active");
      document.documentElement.removeAttribute("data-sidebar-resizing");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      var computed = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--bw-sidebar-width"), 10);
      reflect(setSidebarWidth(computed || currentSidebarWidth()));
    }
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
    handle.addEventListener("dblclick", function () { reflect(setSidebarWidth(SIDEBAR_WIDTH_DEFAULT)); });
    handle.addEventListener("keydown", function (event) {
      var width = currentSidebarWidth(), step = event.shiftKey ? 24 : 8;
      if (event.key === "ArrowLeft") { event.preventDefault(); reflect(setSidebarWidth(width - step)); }
      else if (event.key === "ArrowRight") { event.preventDefault(); reflect(setSidebarWidth(width + step)); }
      else if (event.key === "Home") { event.preventDefault(); reflect(setSidebarWidth(SIDEBAR_WIDTH_MIN)); }
      else if (event.key === "End") { event.preventDefault(); reflect(setSidebarWidth(SIDEBAR_WIDTH_MAX)); }
    });
  }

  // Settings › Appearance › Sidebar Appearance: mode radios, a width control (Expanded only) and Reset.
  function setupSidebarAppearance(root) {
    if (root.dataset.appearanceReady) return;
    root.dataset.appearanceReady = "1";
    root.hidden = false;
    var status = root.querySelector("[data-sidebar-appearance-status]");
    var widthField = root.querySelector("[data-sidebar-width-field]");
    var widthNumber = root.querySelector("[data-sidebar-width-number]");
    function syncWidthField() {
      var expanded = currentSidebarMode() === "expanded";
      var width = currentSidebarWidth();
      if (widthField) { widthField.disabled = !expanded; widthField.value = String(expanded ? width : SIDEBAR_WIDTH_DEFAULT); }
      if (widthNumber) { widthNumber.disabled = !expanded; widthNumber.value = String(expanded ? width : SIDEBAR_WIDTH_DEFAULT); }
    }
    function syncMode() {
      var mode = currentSidebarMode();
      root.querySelectorAll("input[name=sidebar_mode]").forEach(function (input) { input.checked = input.value === mode; });
      syncWidthField();
    }
    syncMode();
    document.addEventListener("billie:sidebarmode", syncMode);
    document.addEventListener("billie:sidebarwidth", syncWidthField);
    root.querySelectorAll("input[name=sidebar_mode]").forEach(function (input) {
      input.addEventListener("change", function () {
        if (!input.checked) return;
        applySidebarMode(input.value);
        if (status) status.textContent = input.dataset.savedLabel || "";
      });
    });
    [widthField, widthNumber].forEach(function (field) {
      if (!field) return;
      field.addEventListener("input", function () { document.documentElement.style.setProperty("--bw-sidebar-width", clampSidebarWidth(field.value) + "px"); });
      field.addEventListener("change", function () { setSidebarWidth(field.value); syncWidthField(); });
    });
    var reset = root.querySelector("[data-sidebar-reset]");
    if (reset) reset.addEventListener("click", function () {
      storageSet("billie.sidebar.mode", null);
      storageSet("billie.sidebar.width", null);
      storageSet("billie.sidebar.lastVisibleMode", null);
      storageSet("billie.sidebar", null);
      document.documentElement.removeAttribute("data-sidebar");
      document.documentElement.style.removeProperty("--bw-sidebar-width");
      document.dispatchEvent(new CustomEvent("billie:sidebarmode"));
      document.dispatchEvent(new CustomEvent("billie:sidebarwidth"));
      if (status) status.textContent = reset.dataset.resetDoneLabel || "";
    });
  }

  // Cmd/Ctrl+B (Expanded ↔ Icons Only) and Cmd/Ctrl+Shift+B (Hide ↔ Restore), never while typing (§4).
  function setupSidebarShortcuts() {
    if (document.documentElement.dataset.sidebarShortcutsReady) return;
    document.documentElement.dataset.sidebarShortcutsReady = "1";
    document.addEventListener("keydown", function (event) {
      if (event.defaultPrevented || event.repeat || event.altKey || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "b") return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      if (event.shiftKey) applySidebarMode(currentSidebarMode() === "hidden" ? (storageGet("billie.sidebar.lastVisibleMode") === "collapsed" ? "collapsed" : "expanded") : "hidden");
      else applySidebarMode(currentSidebarMode() === "collapsed" ? "expanded" : "collapsed");
    });
  }

  // Close an open <details> menu (language, theme) on Escape or an outside click.
  function setupMenuDismiss() {
    if (document.documentElement.dataset.menuDismissReady) return;
    document.documentElement.dataset.menuDismissReady = "1";
    document.addEventListener("click", function (event) {
      document.querySelectorAll(".bw-language-menu[open], .bw-theme-menu[open], .bw-account-menu[open]").forEach(function (menu) {
        if (!menu.contains(event.target)) menu.open = false;
      });
    });
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      document.querySelectorAll(".bw-language-menu[open], .bw-theme-menu[open], .bw-account-menu[open]").forEach(function (menu) {
        menu.open = false;
        var summary = menu.querySelector("summary");
        if (summary) summary.focus();
      });
    });
  }

  // Statement upload: drop files anywhere on the upload box. The file input stays the real control
  // (keyboard, screen readers, no-JS); dropping just fills it. Chosen file names are listed locally.
  function setupDropzone(zone) {
    if (zone.dataset.dropzoneReady) return;
    var input = zone.querySelector("input[type=file]");
    var list = zone.querySelector("[data-dropzone-files]");
    if (!input) return;
    zone.dataset.dropzoneReady = "1";
    function showFiles() {
      if (!list) return;
      list.textContent = "";
      Array.prototype.forEach.call(input.files || [], function (file) {
        var item = document.createElement("li");
        item.textContent = file.name;
        list.appendChild(item);
      });
      list.hidden = !(input.files && input.files.length);
    }
    ["dragenter", "dragover"].forEach(function (type) {
      zone.addEventListener(type, function (event) { event.preventDefault(); zone.classList.add("is-dragover"); });
    });
    ["dragleave", "dragend"].forEach(function (type) {
      zone.addEventListener(type, function (event) { if (!zone.contains(event.relatedTarget)) zone.classList.remove("is-dragover"); });
    });
    zone.addEventListener("drop", function (event) {
      event.preventDefault();
      zone.classList.remove("is-dragover");
      if (!event.dataTransfer || !event.dataTransfer.files.length) return;
      try { input.files = event.dataTransfer.files; } catch (error) { return; }
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    input.addEventListener("change", showFiles);
  }

  // Unfinished input survives switching between Default Mode and Manual Mode (or any other
  // navigation): forms marked data-draft-key keep a draft in sessionStorage (this tab only, cleared on
  // submit) and restore it on return, with a way to discard it. Without storage, the mode switch
  // warns before leaving a changed form instead.
  var draftStore = (function () {
    try { var probe = "billie.draft.probe"; window.sessionStorage.setItem(probe, "1"); window.sessionStorage.removeItem(probe); return window.sessionStorage; } catch (error) { return null; }
  })();

  function draftFields(form) {
    return Array.prototype.filter.call(form.elements, function (el) {
      return el.name && !el.disabled && el.name !== "authenticity_token" && ["hidden", "submit", "button", "file", "reset", "password"].indexOf(el.type) === -1;
    });
  }

  function draftKeyOf(el) { return el.type === "checkbox" || el.type === "radio" ? el.name + "|" + el.value : el.name; }

  function draftSnapshot(form) {
    var data = {};
    draftFields(form).forEach(function (el) { data[draftKeyOf(el)] = el.type === "checkbox" || el.type === "radio" ? el.checked : el.value; });
    return data;
  }

  function draftApply(form, data) {
    draftFields(form).forEach(function (el) {
      var key = draftKeyOf(el);
      if (!Object.prototype.hasOwnProperty.call(data, key)) return;
      if (el.type === "checkbox" || el.type === "radio") el.checked = Boolean(data[key]);
      else if (el.tagName === "SELECT") { if (Array.prototype.some.call(el.options, function (o) { return o.value === data[key]; })) el.value = data[key]; }
      else el.value = data[key];
    });
  }

  function setupDraft(form) {
    if (form.dataset.draftReady) return;
    form.dataset.draftReady = "1";
    // Multi-Account 1.0: drafts belong to the signed-in session that typed them, never the next account.
    var key = "billie.draft." + (accountTag() || "") + ":" + location.pathname + "#" + form.dataset.draftKey;
    var initial = draftSnapshot(form);
    var initialJson = JSON.stringify(initial);
    var labels = document.body.dataset;

    function save() {
      var now = JSON.stringify(draftSnapshot(form));
      var dirty = now !== initialJson;
      if (dirty) form.dataset.dirty = "1"; else delete form.dataset.dirty;
      if (!draftStore) return;
      if (dirty) draftStore.setItem(key, now); else draftStore.removeItem(key);
    }

    if (draftStore) {
      var saved = null;
      try { saved = JSON.parse(draftStore.getItem(key) || "null"); } catch (error) { saved = null; }
      if (saved && JSON.stringify(saved) !== initialJson) {
        draftApply(form, saved);
        form.dataset.dirty = "1";
        var note = document.createElement("p");
        note.className = "bw-draft-note";
        note.setAttribute("role", "status");
        note.dataset.draftNote = "";
        note.appendChild(document.createTextNode((labels.draftRestored || "Your unfinished input was restored.") + " "));
        var discard = document.createElement("button");
        discard.type = "button";
        discard.className = "bw-link-button";
        discard.textContent = labels.draftDiscard || "Discard";
        discard.addEventListener("click", function () {
          draftApply(form, initial);
          draftStore.removeItem(key);
          delete form.dataset.dirty;
          note.remove();
        });
        note.appendChild(discard);
        form.insertBefore(note, form.firstChild);
      }
    }
    form.addEventListener("input", save);
    form.addEventListener("change", save);
    form.addEventListener("submit", function () { if (draftStore) draftStore.removeItem(key); delete form.dataset.dirty; });
  }

  function setupModeSwitch(form) {
    if (form.dataset.modeSwitchReady) return;
    form.dataset.modeSwitchReady = "1";
    form.addEventListener("submit", function (event) {
      if (draftStore || !document.querySelector("form[data-draft-key][data-dirty]")) return;
      if (!window.confirm(form.dataset.unsavedWarning)) event.preventDefault();
    });
  }

  // "Ask Billie" on the Billie Insights page. The conversation stays in this tab (sessionStorage);
  // each question sends the recent turns to the server, which answers and stores nothing.
  function setupInsightChat(root) {
    if (root.dataset.insightChatReady) return;
    var form = root.querySelector("[data-chat-form]");
    var log = root.querySelector("[data-chat-log]");
    var input = root.querySelector("[data-chat-input]");
    var consent = root.querySelector("[data-chat-consent]");
    var status = root.querySelector("[data-chat-status]");
    var send = root.querySelector("[data-chat-send]");
    var empty = root.querySelector("[data-chat-empty]");
    if (!form || !log || !input || !consent) return;
    root.dataset.insightChatReady = "1";

    var storeKey = root.dataset.storeKey || "billie-insight-chat";
    var store = null;
    try { store = window.sessionStorage; store.getItem(storeKey); } catch (error) { store = null; }
    var messages = [];
    try { messages = JSON.parse((store && store.getItem(storeKey)) || "[]"); } catch (error) { messages = []; }
    if (!Array.isArray(messages)) messages = [];
    var busy = false;

    function persist() {
      if (!store) return;
      try { store.setItem(storeKey, JSON.stringify(messages.slice(-40))); } catch (error) { /* storage full or blocked */ }
    }

    function bubble(role, text, pending, provider) {
      var item = document.createElement("div");
      item.className = "bw-chat-message bw-chat-message-" + role + (pending ? " bw-chat-message-pending" : "");
      var author = document.createElement("span");
      author.className = "bw-chat-author";
      author.textContent = role === "user" ? root.dataset.you : root.dataset.billie;
      if (role === "assistant" && provider) author.textContent += " · " + provider;
      var body = document.createElement("div");
      body.className = "bw-chat-bubble";
      body.textContent = text;
      item.appendChild(author);
      item.appendChild(body);
      log.appendChild(item);
      if (empty) empty.hidden = true;
      log.scrollTop = log.scrollHeight;
      return item;
    }

    function showError(text) {
      if (!status) return;
      status.textContent = text || "";
      status.hidden = !text;
    }

    function setBusy(value) {
      busy = value;
      input.disabled = value;
      if (send) {
        send.disabled = value;
        send.dataset.pending = String(value);
        send.setAttribute("aria-busy", String(value));
      }
    }

    function post(url, body) {
      var token = document.querySelector('meta[name="csrf-token"]');
      return fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "Accept": "application/json", "X-CSRF-Token": token ? token.content : "" },
        body: JSON.stringify(body)
      }).then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) { return { ok: response.ok, data: data }; });
      });
    }

    function summaryText(summary) {
      if (typeof summary === "string") return summary;
      if (!summary || typeof summary.message !== "string") return "";
      return summary.message.replace(/\{(\w+)\}/g, function (_match, key) {
        var value = summary.vars && summary.vars[key];
        return (typeof value === "string" || typeof value === "number") ? String(value) : "";
      });
    }

    function appendActionButton(parent, label, action) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "bw-button bw-button-outline bw-button-small";
      button.textContent = label;
      button.addEventListener("click", action);
      parent.appendChild(button);
      return button;
    }

    function showMonthlySummary(answer, summary) {
      if (!summary || !Array.isArray(summary.monthly) || !summary.monthly.length) return;
      var table = document.createElement("table");
      table.className = "bw-table";
      table.createCaption().textContent = summary.currency;
      var header = table.createTHead().insertRow();
      var columns = ["month", "income", "expenses", "net"];
      columns.forEach(function (key) {
        var cell = document.createElement("th");
        cell.scope = "col";
        cell.textContent = root.dataset[key];
        header.appendChild(cell);
      });
      var body = table.createTBody();
      summary.monthly.forEach(function (month) {
        var row = body.insertRow();
        columns.forEach(function (key) { row.insertCell().textContent = month[key]; });
      });
      answer.appendChild(table);
    }

    // A Billie Command preview proposed by the agent (Ai::CommandTools): the same confirmation, audit and undo as the
    // command bar. The person confirms with the one-time token; the agent never can.
    var commandBase = root.dataset.commandUrl || "/app/command/v1";
    function commandEvent(result) {
      var events = result && result.data && Array.isArray(result.data.events) ? result.data.events : [];
      return events[events.length - 1] || {};
    }
    function cardLines(cards) {
      var lines = [];
      (cards || []).forEach(function (card) {
        var changes = Array.isArray(card.changes) ? card.changes : [];
        changes.forEach(function (change) {
          var value = function (v) { return v && typeof v === "object" ? Object.values(v).filter(Boolean).join(" ") : (v == null ? "" : String(v)); };
          var label = change.label || card.label;
          lines.push([label, [value(change.before), value(change.after)].filter(Boolean).join(" → ")].filter(Boolean).join(" · "));
        });
        if (!changes.length && Array.isArray(card.items)) {
          card.items.forEach(function (item) {
            if (item.selected === false) return;
            var fields = item.fields || {};
            lines.push([item.entity, fields.name && fields.name.value, fields.currency && fields.currency.value].filter(Boolean).join(" · "));
          });
        }
        if (!changes.length && !Array.isArray(card.items) && card.label) lines.push(card.label);
        if (card.basis && card.basis.amount) lines.push("= " + card.basis.amount + " " + (card.basis.currency || "") + " × " + card.basis.factor_percent + "%");
      });
      return lines;
    }
    function showCommandProposal(answer, proposal) {
      if (typeof proposal.execution_id !== "string" || typeof proposal.token !== "string" || !proposal.preview) return;
      var panel = document.createElement("div");
      panel.className = "bw-chat-bubble";
      panel.dataset.chatProposal = "";
      var changes = document.createElement("ul");
      cardLines(proposal.preview.cards).forEach(function (line) {
        var row = document.createElement("li");
        row.textContent = line;
        changes.appendChild(row);
      });
      panel.appendChild(changes);
      var actions = document.createElement("div");
      actions.className = "bw-inline-form";
      panel.appendChild(actions);
      var feedback = document.createElement("p");
      feedback.setAttribute("role", "status");
      panel.appendChild(feedback);
      answer.appendChild(panel);
      var url = commandBase + "/executions/" + encodeURIComponent(proposal.execution_id);
      var confirm = appendActionButton(actions, root.dataset.confirm, function () {
        confirm.disabled = dismiss.disabled = true;
        post(url + "/confirm", {token: proposal.token, acknowledged: proposal.preview.confirmation === "explicit"}).then(function (result) {
          var event = commandEvent(result);
          if (event.event === "command.confirmation_required") {
            // The data changed since the preview: show the fresh preview and ask again.
            proposal.token = event.payload && event.payload.token;
            changes.replaceChildren.apply(changes, cardLines(event.payload && event.payload.cards).map(function (line) { var li = document.createElement("li"); li.textContent = line; return li; }));
            feedback.textContent = root.dataset.stale;
            confirm.disabled = dismiss.disabled = false;
            return;
          }
          if (event.event !== "command.completed") {
            feedback.textContent = root.dataset.changeError;
            dismiss.disabled = false;
            return;
          }
          actions.replaceChildren();
          feedback.textContent = cardLines(event.payload && event.payload.cards).join("; ");
          var undo = event.payload && event.payload.undo && event.payload.undo.token;
          if (undo) showCommandUndo(actions, feedback, undo);
        }).catch(function () {
          feedback.textContent = root.dataset.changeError;
          confirm.disabled = dismiss.disabled = false;
        });
      });
      var dismiss = appendActionButton(actions, root.dataset.dismiss, function () {
        post(url + "/cancel", {}).catch(function () {});
        panel.remove();
      });
    }
    function showCommandUndo(actions, feedback, token) {
      var undo = appendActionButton(actions, root.dataset.undo, function () {
        undo.disabled = true;
        post(commandBase + "/undo", {token: token}).then(function (result) {
          if (commandEvent(result).event === "command.undone") { undo.remove(); feedback.textContent = ""; }
          else { feedback.textContent = root.dataset.changeError; undo.disabled = false; }
        }).catch(function () {
          feedback.textContent = root.dataset.changeError;
          undo.disabled = false;
        });
      });
    }

    function showProposal(answer, proposal) {
      if (proposal && proposal.kind === "billie_command") return showCommandProposal(answer, proposal);
      var plan = proposal.plan;
      if (!plan || !plan.fingerprint || !plan.planId || !Array.isArray(plan.operations)) return;
      var panel = document.createElement("div");
      panel.className = "bw-chat-bubble";
      panel.dataset.chatProposal = "";
      var heading = document.createElement("p");
      heading.textContent = summaryText(proposal.summary);
      panel.appendChild(heading);
      var changes = document.createElement("ul");
      plan.operations.forEach(function (operation) {
        var row = document.createElement("li");
        var before = Object.values(operation.before || {}).join(", ");
        var after = Object.values(operation.after || {}).join(", ");
        row.textContent = [operation.target && operation.target.label, [before, after].filter(Boolean).join(" → ")].filter(Boolean).join(" · ");
        changes.appendChild(row);
      });
      panel.appendChild(changes);
      var actions = document.createElement("div");
      actions.className = "bw-inline-form";
      panel.appendChild(actions);
      var feedback = document.createElement("p");
      feedback.setAttribute("role", "status");
      panel.appendChild(feedback);
      answer.appendChild(panel);
      var confirm = appendActionButton(actions, root.dataset.confirm, function () {
        confirm.disabled = dismiss.disabled = true;
        post(root.dataset.executeUrl, {protocol: plan.protocol, plan: plan, idempotencyKey: plan.planId, confirmation: {confirmed: true}})
          .then(function (result) {
            if (!result.ok || result.data.status !== "succeeded") {
              feedback.textContent = result.data.code === "stale_preview" ? root.dataset.stale : (summaryText(result.data.summary) || root.dataset.changeError);
              dismiss.disabled = false;
              confirm.disabled = result.data.code === "stale_preview";
              return;
            }
            actions.replaceChildren();
            feedback.textContent = summaryText(result.data.summary);
            var token = result.data.undo && result.data.undo.token;
            if (token) showUndo(actions, feedback, token);
          }).catch(function () {
            feedback.textContent = root.dataset.changeError;
            confirm.disabled = dismiss.disabled = false;
          });
      });
      var dismiss = appendActionButton(actions, root.dataset.dismiss, function () { panel.remove(); });
    }

    function showUndo(actions, feedback, token) {
      var undo = appendActionButton(actions, root.dataset.undo, function () {
        undo.disabled = true;
        post(root.dataset.undoUrl, {token: token}).then(function (result) {
          feedback.textContent = summaryText(result.data.summary) || root.dataset.changeError;
          if (result.ok && result.data.status === "succeeded") undo.remove();
          else undo.disabled = false;
        }).catch(function () {
          feedback.textContent = root.dataset.changeError;
          undo.disabled = false;
        });
      });
    }

    messages.forEach(function (message) { bubble(message.role, message.content, false, message.provider); });

    function ask(question) {
      question = (question || "").trim();
      if (!question || busy) return;
      if (!consent.checked) { showError(root.dataset.consentError); consent.focus(); return; }
      showError("");
      messages.push({ role: "user", content: question });
      persist();
      var asked = bubble("user", question);
      input.value = "";
      var pending = bubble("assistant", root.dataset.thinking, true);
      setBusy(true);
      var history = messages.slice(-12).map(function (message) { return {role: message.role, content: message.content}; });
      post(root.dataset.url, {consent: "1", messages: history, skill: form.querySelector("[data-chat-skill]")?.value}).then(function (result) {
        pending.remove();
        var proposals = Array.isArray(result.data.proposals) ? result.data.proposals : [];
        if (result.ok && (result.data.answer || proposals.length)) {
          messages.push({ role: "assistant", content: result.data.answer, provider: result.data.provider });
          persist();
          var answer = bubble("assistant", result.data.answer, false, result.data.provider);
          showMonthlySummary(answer, result.data.monthly_summary);
          var usage = result.data.usage;
          if (usage && Number.isSafeInteger(usage.tokens)) {
            var meter = document.createElement("small");
            meter.className = "bw-caption";
            meter.textContent = root.dataset.tokens + " · " + usage.tokens;
            if (Number.isSafeInteger(usage.estimated_cost_micros))
              meter.textContent += " · " + root.dataset.cost + " USD " + (usage.estimated_cost_micros / 1000000).toFixed(6);
            answer.appendChild(meter);
          }
          (result.data.sources || []).forEach(function (source) {
            if (typeof source.url !== "string" || !/^\/[^/\\]/.test(source.url)) return;
            var link = document.createElement("a");
            link.className = "bw-text-link";
            link.href = source.url;
            link.textContent = summaryText(source.summary) || root.dataset.source;
            answer.appendChild(link);
          });
          proposals.forEach(function (proposal) { showProposal(answer, proposal); });
        } else {
          // Keep the question so the person can retry, but take it out of the history sent next time.
          messages.pop();
          persist();
          asked.remove();
          input.value = question;
          showError(result.data.error || root.dataset.error);
        }
      }).catch(function () {
        pending.remove();
        messages.pop();
        persist();
        asked.remove();
        input.value = question;
        showError(root.dataset.error);
      }).then(function () {
        setBusy(false);
        input.focus();
      });
    }

    form.addEventListener("submit", function (event) { event.preventDefault(); ask(input.value); });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); ask(input.value); }
    });
    root.querySelectorAll("[data-chat-suggestion]").forEach(function (button) {
      button.addEventListener("click", function () { ask(button.textContent); });
    });
    var clear = root.querySelector("[data-chat-clear]");
    if (clear) clear.addEventListener("click", function () {
      if (busy) return;
      messages = [];
      persist();
      log.querySelectorAll(".bw-chat-message").forEach(function (item) { item.remove(); });
      if (empty) empty.hidden = false;
      showError("");
      input.focus();
    });
  }

  // Settings › Local databases › Manage. Without JS the forms post directly; with it, a
  // selection toolbar (select all, select empty ones, live count) and one confirmation dialog
  // shared by single and bulk removal, listing exactly what will be removed.
  function setupLocalManage(root) {
    if (root.dataset.localReady) return;
    root.dataset.localReady = "1";
    var bulk = root.querySelector("form[data-local-remove=bulk]");
    var dialog = root.querySelector("[data-local-remove-dialog]");
    var picks = Array.prototype.slice.call(root.querySelectorAll("input[data-local-pick]"));
    var all = root.querySelector("[data-local-select-all]");
    var empty = root.querySelector("[data-local-select-empty]");
    var count = root.querySelector("[data-local-selected-count]");
    var removeSelected = root.querySelector("[data-local-remove-selected]");
    var confirmButton = dialog && dialog.querySelector("[data-local-remove-confirm]");
    var pending = null;
    root.querySelectorAll("[data-local-js-only]").forEach(function (el) { el.hidden = false; });
    // Never start with a selection the person did not make on this page view (browsers can
    // restore checkbox state on reload or history navigation).
    picks.forEach(function (pick) { pick.checked = false; });
    window.addEventListener("pageshow", function (event) { if (event.persisted) { picks.forEach(function (pick) { pick.checked = false; }); refresh(); } });

    function fill(template, values) {
      return template.replace(/%\{(\w+)\}/g, function (_, key) { return values[key] != null ? values[key] : ""; });
    }
    function size(bytes) {
      var units = ["B", "KB", "MB", "GB"], value = bytes, unit = 0;
      while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
      return (unit === 0 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "")) + " " + units[unit];
    }
    function selected() { return picks.filter(function (pick) { return pick.checked; }); }
    function refresh() {
      var n = selected().length;
      if (all) { all.checked = n > 0 && n === picks.length; all.indeterminate = n > 0 && n < picks.length; }
      count.textContent = n ? fill(dialog.dataset.selected, { count: n }) : dialog.dataset.none;
      bulk.classList.toggle("has-selection", n > 0);
      removeSelected.disabled = n === 0;
    }
    function ask(form, items) {
      if (!dialog || typeof dialog.showModal !== "function") return true; // no <dialog>: plain submit
      pending = form;
      var many = items.length > 1;
      dialog.querySelector("[data-local-remove-title]").textContent = many ? fill(dialog.dataset.titleMany, { count: items.length }) : dialog.dataset.titleOne;
      confirmButton.textContent = many ? fill(dialog.dataset.buttonMany, { count: items.length }) : dialog.dataset.buttonOne;
      var list = dialog.querySelector("[data-local-remove-items]");
      list.textContent = "";
      var bytes = 0;
      items.forEach(function (item) {
        var li = document.createElement("li");
        var name = document.createElement("strong");
        name.textContent = item.name;
        var detail = document.createElement("small");
        detail.textContent = item.detail;
        li.appendChild(name);
        li.appendChild(detail);
        list.appendChild(li);
        bytes += Number(item.bytes) || 0;
      });
      dialog.querySelector("[data-local-remove-total]").textContent = fill(dialog.dataset.total, { count: items.length, size: size(bytes) });
      confirmButton.disabled = false;
      dialog.showModal();
      return false;
    }

    picks.forEach(function (pick) { pick.addEventListener("change", refresh); });
    if (all) all.addEventListener("change", function () {
      var on = all.checked;
      picks.forEach(function (pick) { pick.checked = on; });
      refresh();
    });
    if (empty) empty.addEventListener("click", function () {
      picks.forEach(function (pick) { pick.checked = pick.dataset.empty === "true"; });
      refresh();
    });
    bulk.addEventListener("submit", function (event) {
      var items = selected().map(function (pick) { return pick.dataset; });
      if (!items.length) { event.preventDefault(); return; }
      if (!ask(bulk, items)) event.preventDefault();
    });
    root.querySelectorAll("form[data-local-remove=single]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        if (!ask(form, [form.dataset])) event.preventDefault();
      });
    });
    if (confirmButton) confirmButton.addEventListener("click", function () {
      if (!pending) return;
      confirmButton.disabled = true; // one request only
      var form = pending;
      pending = null;
      form.submit(); // bypasses the submit listener above
    });
    if (dialog) dialog.addEventListener("close", function () { pending = null; });
    if (dialog) dialog.addEventListener("click", function (event) {
      if (event.target !== dialog) return;
      var box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
    refresh();
  }

  function refreshSidebar(data) {
    var nav = document.getElementById("module-nav");
    if (!nav || data.sidebar_revision < Number(nav.dataset.revision || 0)) return;
    var holder = document.createElement("div");
    [["#module-nav", data.nav], ["[data-sidebar-preview]", data.preview],
      ["[data-sidebar-customization]", data.customization], ["[data-feature-library]", data.library]].forEach(function (fragment) {
      var old = document.querySelector(fragment[0]);
      if (!old || !fragment[1]) return;
      holder.innerHTML = fragment[1];
      var fresh = holder.querySelector(fragment[0]);
      if (!fresh) return;
      old.replaceWith(fresh);
      if (fresh.id === "module-nav") fresh.dataset.revision = String(data.sidebar_revision);
      if (fresh.hasAttribute("data-sidebar-customization")) setupSidebarOrder(fresh);
      fresh.querySelectorAll("form[data-confirm]").forEach(setupConfirmForm);
      if (fresh.hasAttribute("data-feature-library")) setupFeatureLibrary(fresh);
    });
  }

  // Settings › Feature Library: "show in sidebar" switches save without a page reload and swap in the
  // new sidebar the server rendered; filters show and hide cards in place. A switch only changes the
  // sidebar; every available module keeps its Open link. Without JavaScript the forms and filter
  // links work as ordinary requests.
  function setupFeatureLibrary(root) {
    if (root.dataset.libraryReady) return;
    root.dataset.libraryReady = "1";
    var status = root.querySelector("[data-library-status]");
    var empty = root.querySelector("[data-library-empty]");
    var cards = Array.prototype.slice.call(root.querySelectorAll("[data-module]"));
    var filter = root.dataset.filter || "all";
    function visible(card) {
      if (filter === "sidebar") return card.dataset.sidebar === "true";
      if (filter === "hidden") return card.dataset.available === "true" && card.dataset.sidebar !== "true";
      if (filter === "unavailable") return card.dataset.available !== "true";
      return true;
    }
    // Each category checkbox mirrors its available features: all shown, some (mixed) or none.
    function syncCategoryStates() {
      root.querySelectorAll("[data-module-group]").forEach(function (group) {
        var form = group.querySelector("form[data-category-toggle]");
        if (!form) return;
        var usable = Array.prototype.slice.call(group.querySelectorAll('[data-module][data-available="true"]'));
        var shown = usable.filter(function (card) { return card.dataset.sidebar === "true"; }).length;
        var state = shown === usable.length ? "true" : (shown === 0 ? "false" : "mixed");
        form.querySelector("[role=checkbox]").setAttribute("aria-checked", state);
        form.querySelector("input[name=sidebar_visible]").value = state === "true" ? "0" : "1";
      });
    }
    function applyFilter() {
      var shown = 0;
      cards.forEach(function (card) { var show = visible(card); card.hidden = !show; if (show) shown += 1; });
      if (empty) empty.hidden = shown > 0;
      root.querySelectorAll("[data-library-filter]").forEach(function (link) {
        var active = link.dataset.libraryFilter === filter;
        link.classList.toggle("is-active", active);
        if (active) link.setAttribute("aria-current", "true"); else link.removeAttribute("aria-current");
      });
      root.querySelectorAll("input[name=filter]").forEach(function (input) { input.value = filter; });
    }
    root.querySelectorAll("[data-library-filter]").forEach(function (link) {
      link.addEventListener("click", function (event) {
        event.preventDefault();
        filter = link.dataset.libraryFilter;
        root.dataset.filter = filter;
        if (window.history && window.history.replaceState) window.history.replaceState(null, "", link.href);
        applyFilter();
      });
    });
    // The category checkbox: shows or hides every feature of the category, then the server's sidebar,
    // Sidebar customization and this library replace the current ones.
    root.querySelectorAll("form[data-category-toggle]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        if (!window.fetch) return;
        event.preventDefault();
        var button = form.querySelector("[role=checkbox]");
        if (button.getAttribute("aria-busy") === "true") return;
        var token = document.querySelector('meta[name="csrf-token"]');
        var group = form.dataset.categoryToggle;
        button.setAttribute("aria-busy", "true");
        fetch(form.action, {
          method: "PATCH",
          headers: { "Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded", "X-CSRF-Token": token ? token.content : "" },
          body: new URLSearchParams({ scope: "category", sidebar_visible: form.querySelector("input[name=sidebar_visible]").value, filter: filter }).toString(),
          credentials: "same-origin"
        }).then(function (response) {
          return response.json().then(function (data) { return { ok: response.ok, data: data }; });
        }).then(function (result) {
          button.removeAttribute("aria-busy");
          if (!result.ok) { if (status) status.textContent = result.data.message || ""; return; }
          refreshSidebar(result.data);
          var fresh = document.querySelector("[data-feature-library]");
          var freshStatus = fresh && fresh.querySelector("[data-library-status]");
          if (freshStatus) freshStatus.textContent = result.data.message || "";
          var again = fresh && fresh.querySelector('form[data-category-toggle="' + group + '"] [role=checkbox]');
          if (again) again.focus();
        }).catch(function () {
          button.removeAttribute("aria-busy");
          form.submit();
        });
      });
    });
    root.querySelectorAll("form[data-library-toggle]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        if (!window.fetch) return;
        event.preventDefault();
        var button = form.querySelector(".bw-switch");
        var card = form.closest("[data-module]");
        if (button.getAttribute("aria-busy") === "true") return;
        var input = form.querySelector("input[name=sidebar_visible]");
        var revision = form.querySelector("input[name=expected_revision]");
        var settings = form.querySelector("input[name=settings]");
        var token = document.querySelector('meta[name="csrf-token"]');
        button.setAttribute("aria-busy", "true");
        fetch(form.action, {
          method: "PATCH",
          headers: { "Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded", "X-CSRF-Token": token ? token.content : "" },
          body: new URLSearchParams({ sidebar_visible: input.value, expected_revision: revision.value, settings: settings ? settings.value : "" }).toString(),
          credentials: "same-origin"
        }).then(function (response) {
          return response.json().then(function (data) { return { ok: response.ok || response.status === 409, data: data }; });
        }).then(function (result) {
          button.removeAttribute("aria-busy");
          if (!result.ok) { if (status) status.textContent = result.data.message || ""; return; }
          revision.value = String(result.data.revision);
          var on = result.data.sidebar_visible === true;
          card.dataset.sidebar = on ? "true" : "false";
          card.classList.toggle("is-on", on);
          button.setAttribute("aria-checked", on ? "true" : "false");
          input.value = on ? "0" : "1";
          refreshSidebar(result.data);
          if (status) status.textContent = result.data.message || "";
          syncCategoryStates();
          applyFilter();
        }).catch(function () {
          button.removeAttribute("aria-busy");
          form.submit(); // fall back to an ordinary request
        });
      });
    });
    applyFilter();
  }

  // Multi-Account 1.0 (docs/architecture/multi-account.md §2.3, §4). The account menu is a native <details>;
  // this adds arrow-key navigation, placement above/below the trigger, and a busy state while switching.
  function accountTag() {
    var meta = document.querySelector('meta[name="billie-account"]');
    return meta ? meta.content : null;
  }

  // Same-origin requests that change something carry the tag of the session this page was rendered under. After a
  // switch in another tab the server answers 409 instead of acting as the other account (MultiAccountGuard).
  function setupAccountHeader() {
    if (window.__billieAccountFetch || !window.fetch) return;
    window.__billieAccountFetch = true;
    var original = window.fetch;
    window.fetch = function (input, init) {
      try {
        var tag = accountTag();
        var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
        var url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, window.location.href);
        if (tag && method !== "GET" && method !== "HEAD" && url.origin === window.location.origin) {
          init = Object.assign({}, init);
          var headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
          if (!headers.has("X-Billie-Account")) headers.set("X-Billie-Account", tag);
          init.headers = headers;
        }
      } catch (error) { /* never block a request */ }
      return original.call(this, input, init);
    };
  }

  // Tabs of this browser tell each other which session they show. A tab rendered under another session is stale:
  // hidden tabs reload, the visible one shows a notice (unsaved input is not thrown away without asking).
  var accountChannel = null;
  function setupAccountTabs() {
    var tag = accountTag();
    if (tag === null) return;
    try {
      var store = window.sessionStorage;
      for (var i = store.length - 1; i >= 0; i--) {
        var name = store.key(i);
        if (name && name.indexOf("billie.draft.") === 0 && name !== "billie.draft.probe" && name.indexOf("billie.draft." + tag + ":") !== 0) store.removeItem(name);
      }
    } catch (error) { /* storage unavailable */ }
    function stale(other) {
      if (other === accountTag()) return;
      if (document.hidden) { window.location.reload(); return; }
      if (document.querySelector(".bw-account-stale")) return;
      var source = document.querySelector("[data-account-menu]") || document.body;
      var notice = document.createElement("div");
      notice.className = "bw-flash bw-account-stale";
      notice.setAttribute("role", "alert");
      notice.textContent = source.dataset.staleText || "";
      var button = document.createElement("button");
      button.type = "button";
      button.className = "bw-button";
      button.textContent = source.dataset.reloadText || "↻";
      button.addEventListener("click", function () { window.location.reload(); });
      notice.appendChild(button);
      document.body.appendChild(notice);
    }
    try {
      if (!accountChannel && "BroadcastChannel" in window) {
        accountChannel = new BroadcastChannel("billie-account");
        accountChannel.onmessage = function (event) { if (event.data && typeof event.data.tag === "string") stale(event.data.tag); };
      }
      if (accountChannel) accountChannel.postMessage({ tag: tag });
      else {
        if (!window.__billieAccountStorage) window.__billieAccountStorage = true; else return localStorage.setItem("billie.accountTag", tag);
        window.addEventListener("storage", function (event) { if (event.key === "billie.accountTag" && event.newValue !== null) stale(event.newValue); });
        localStorage.setItem("billie.accountTag", tag);
      }
    } catch (error) { /* storage or channel unavailable */ }
  }

  function setupAccountMenu(menu) {
    if (menu.dataset.accountMenuReady) return;
    menu.dataset.accountMenuReady = "1";
    var summary = menu.querySelector("summary");
    var popover = menu.querySelector(".bw-account-popover");
    function items() { return Array.prototype.slice.call(popover.querySelectorAll('[role^="menuitem"]')); }
    function place() {
      var rect = summary.getBoundingClientRect();
      var height = popover.offsetHeight;
      var width = popover.offsetWidth;
      var below = window.innerHeight - rect.bottom;
      // clientWidth excludes a classic vertical scrollbar (innerWidth does not), so the menu never sits under it.
      var viewport = document.documentElement.clientWidth || window.innerWidth;
      var left = Math.min(Math.max(8, rect.left), Math.max(8, viewport - width - 8));
      popover.style.left = left + "px";
      if (below >= height + 8 || below > rect.top) { popover.style.top = (rect.bottom + 6) + "px"; popover.style.bottom = "auto"; }
      else { popover.style.bottom = (window.innerHeight - rect.top + 6) + "px"; popover.style.top = "auto"; }
    }
    function focusItem(index) {
      var list = items();
      if (!list.length) return;
      list[(index + list.length) % list.length].focus();
    }
    menu.addEventListener("toggle", function () {
      summary.setAttribute("aria-expanded", menu.open ? "true" : "false");
      if (!menu.open) return;
      place();
      var current = popover.querySelector("[data-account-current]");
      focusItem(Math.max(0, items().indexOf(current)));
    });
    summary.setAttribute("aria-expanded", "false");
    summary.addEventListener("keydown", function (event) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!menu.open) menu.open = true; else focusItem(event.key === "ArrowDown" ? 0 : -1);
      }
    });
    popover.addEventListener("keydown", function (event) {
      var list = items();
      var index = list.indexOf(document.activeElement);
      if (event.key === "ArrowDown") { event.preventDefault(); focusItem(index + 1); }
      else if (event.key === "ArrowUp") { event.preventDefault(); focusItem(index - 1); }
      else if (event.key === "Home") { event.preventDefault(); focusItem(0); }
      else if (event.key === "End") { event.preventDefault(); focusItem(-1); }
      else if (event.key === "Tab") { menu.open = false; }
    });
    window.addEventListener("resize", function () { if (menu.open) place(); });
    // Switching, adding or signing out: show the menu as busy until the full page load replaces it, so a second
    // click cannot race the first.
    popover.addEventListener("submit", function () {
      menu.setAttribute("aria-busy", "true");
    });
  }

  function init() {
    document.querySelectorAll("form[data-draft-key]").forEach(setupDraft);
    document.querySelectorAll("form[data-mode-switch]").forEach(setupModeSwitch);
    document.querySelectorAll("[data-dropzone]").forEach(setupDropzone);
    document.querySelectorAll("[data-theme-menu]").forEach(setupThemeMenu);
    document.querySelectorAll("[data-sidebar-layout-choice]").forEach(setupSidebarLayout);
    document.querySelectorAll("[data-sidebar-toggle]").forEach(setupSidebarToggle);
    document.querySelectorAll("[data-sidebar-hide]").forEach(setupSidebarHide);
    document.querySelectorAll("[data-sidebar-restore]").forEach(setupSidebarRestore);
    document.querySelectorAll("[data-sidebar-resize]").forEach(setupSidebarResize);
    document.querySelectorAll("[data-sidebar-appearance]").forEach(setupSidebarAppearance);
    setupSidebarShortcuts();
    setupMenuDismiss();
    setupAccountHeader();
    setupAccountTabs();
    document.querySelectorAll("[data-account-menu]").forEach(setupAccountMenu);
    setupSearchableSelects();
    document.querySelectorAll("[data-dialog-open]").forEach(setupDialogTrigger);
    document.querySelectorAll("[data-copy-text]").forEach(setupCopyButton);
    document.querySelectorAll("form[data-confirm]").forEach(setupConfirmForm);
    document.querySelectorAll("form[data-confirm-from-submitter]").forEach(setupSubmitterConfirm);
    setupAccountAssignments();
    document.querySelectorAll("[data-qr-zoom]").forEach(setupQrZoom);
    document.querySelectorAll("[data-qr-input]").forEach(setupQrPreview);
    document.querySelectorAll("[data-insight-chat]").forEach(setupInsightChat);
    document.querySelectorAll("[data-local-manage]").forEach(setupLocalManage);
    document.querySelectorAll("[data-feature-library]").forEach(setupFeatureLibrary);
    document.querySelectorAll("details[data-category-expand-url]").forEach(setupCategoryExpand);
    document.querySelectorAll("[data-sidebar-customization]").forEach(setupSidebarOrder);
  }

  // Category tree (docs/architecture/category-hierarchy.md): opening or closing a category's
  // subcategories is saved for the person (finance_categories.expanded). Failures are silent: the
  // tree still works, it just opens collapsed next time.
  function setupCategoryExpand(details) {
    if (details.dataset.expandReady) return;
    details.dataset.expandReady = "1";
    details.addEventListener("toggle", function () {
      var token = document.querySelector('meta[name="csrf-token"]');
      fetch(details.dataset.categoryExpandUrl, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "Accept": "application/json", "X-CSRF-Token": token ? token.content : "" },
        body: JSON.stringify({ expanded: details.open })
      }).catch(function () {});
    });
  }

  // Settings › Sidebar customization: drag categories, or features inside their category, into a new
  // order. The arrow buttons do the same without JavaScript. The full order (every listed feature,
  // category by category) is saved (PATCH, FeatureLibraryController#reorder) and the sidebar and this
  // section are replaced with what the server returns, so they always agree.
  function setupSidebarOrder(root) {
    if (root.dataset.sidebarOrderReady) return;
    root.dataset.sidebarOrderReady = "1";
    var categoryList = root.querySelector("[data-category-order]");
    var status = root.querySelector("[data-sidebar-status]");
    if (!categoryList || !window.fetch) return;
    var dragged = null;
    var target = null;
    function categories() { return Array.prototype.slice.call(categoryList.querySelectorAll(":scope > li[data-category-key]")); }
    function features(list) { return Array.prototype.slice.call(list.querySelectorAll(":scope > li[data-module-key]")); }
    function keysOf(categoryItems) {
      var keys = [];
      categoryItems.forEach(function (category) {
        features(category.querySelector("[data-sidebar-order]")).forEach(function (entry) { keys.push(entry.dataset.moduleKey); });
      });
      return keys;
    }
    function clearTarget() {
      if (target) target.classList.remove("is-drop-before", "is-drop-after");
      target = null;
    }
    function beforeMiddle(event, item) {
      var box = item.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    }
    // `categoryItems`: the categories in their new order, sent with a category move or drag so that a pinned
    // category order (custom categories or moved features) is saved too.
    function save(keys, form, categoryItems) {
      var token = document.querySelector('meta[name="csrf-token"]');
      root.setAttribute("aria-busy", "true");
      fetch(root.dataset.orderUrl, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "Accept": "application/json", "X-CSRF-Token": token ? token.content : "" },
        body: JSON.stringify({
          module_keys: keys, expected_revision: Number(root.dataset.orderRevision || 0),
          category_order: (categoryItems || categories()).map(function (item) { return item.dataset.categoryKey; })
        })
      }).then(function (response) {
        return response.json().then(function (data) { return { ok: response.ok || response.status === 409, data: data }; });
      }).then(function (result) {
        root.removeAttribute("aria-busy");
        if (!result.ok) { if (status) status.textContent = result.data.message || ""; return; }
        refreshSidebar(result.data);
        if (form) {
          var holder = form.closest("[data-module-key]") || form.closest("[data-category-key]");
          var selector = holder.dataset.moduleKey ? '[data-module-key="' + holder.dataset.moduleKey + '"]' : '[data-category-key="' + holder.dataset.categoryKey + '"] > .bw-category-order-head';
          var direction = form.dataset.sidebarMove || form.dataset.categoryMove;
          var row = document.querySelector("[data-category-order] " + selector);
          var next = row && (row.querySelector('[data-sidebar-move="' + direction + '"] button:not(:disabled), [data-category-move="' + direction + '"] button:not(:disabled)') || row.querySelector("button:not(:disabled)"));
          if (next) next.focus();
        }
        var freshStatus = document.querySelector("[data-sidebar-status]");
        if (freshStatus) freshStatus.textContent = result.data.message || "";
      }).catch(function () {
        root.removeAttribute("aria-busy");
        if (form) form.submit();
      });
    }
    function step(items, item, direction) {
      var from = items.indexOf(item);
      var to = from + (direction === "up" ? -1 : 1);
      if (from < 0 || to < 0 || to >= items.length) return null;
      var next = items.slice();
      next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    }
    root.querySelectorAll("form[data-sidebar-move]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (root.getAttribute("aria-busy") === "true") return;
        var entry = form.closest("[data-module-key]");
        var list = entry.parentElement;
        var reordered = step(features(list), entry, form.dataset.sidebarMove);
        if (!reordered) return;
        var keys = [];
        categories().forEach(function (category) {
          var items = category.querySelector("[data-sidebar-order]") === list ? reordered : features(category.querySelector("[data-sidebar-order]"));
          items.forEach(function (item) { keys.push(item.dataset.moduleKey); });
        });
        save(keys, form);
      });
    });
    root.querySelectorAll("form[data-category-move]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (root.getAttribute("aria-busy") === "true") return;
        var reordered = step(categories(), form.closest("[data-category-key]"), form.dataset.categoryMove);
        if (reordered) save(keysOf(reordered), form, reordered);
      });
    });
    // One drag at a time; a feature only lands among the features of its own category, a category only
    // among categories.
    function draggable(item, siblings, onDrop) {
      item.addEventListener("dragstart", function (event) {
        event.stopPropagation();
        if (root.getAttribute("aria-busy") === "true") { event.preventDefault(); return; }
        dragged = item;
        item.classList.add("is-dragging");
        if (event.dataTransfer) { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", item.dataset.moduleKey || item.dataset.categoryKey); }
      });
      item.addEventListener("dragend", function (event) {
        event.stopPropagation();
        item.classList.remove("is-dragging");
        dragged = null;
        clearTarget();
      });
      item.addEventListener("dragenter", function (event) { if (dragged && siblings().indexOf(dragged) >= 0) event.preventDefault(); });
      item.addEventListener("dragover", function (event) {
        if (!dragged || siblings().indexOf(dragged) < 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        if (target !== item) clearTarget();
        if (dragged === item) return;
        target = item;
        var before = beforeMiddle(event, item);
        item.classList.toggle("is-drop-before", before);
        item.classList.toggle("is-drop-after", !before);
      });
      item.addEventListener("drop", function (event) {
        if (!dragged || siblings().indexOf(dragged) < 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (dragged === item) return;
        var original = siblings();
        var order = original.filter(function (entry) { return entry !== dragged; });
        order.splice(order.indexOf(item) + (beforeMiddle(event, item) ? 0 : 1), 0, dragged);
        if (order.some(function (entry, index) { return entry !== original[index]; })) onDrop(order);
      });
    }
    categories().forEach(function (category) {
      draggable(category, categories, function (order) { save(keysOf(order), null, order); });
      var list = category.querySelector("[data-sidebar-order]");
      features(list).forEach(function (entry) {
        draggable(entry, function () { return features(list); }, function (order) {
          var keys = [];
          categories().forEach(function (other) {
            var items = other === category ? order : features(other.querySelector("[data-sidebar-order]"));
            items.forEach(function (item) { keys.push(item.dataset.moduleKey); });
          });
          save(keys);
        });
      });
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
  document.addEventListener("turbo:load", init);
})();
