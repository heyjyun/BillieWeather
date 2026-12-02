// Billie in the Tax Department (app/views/finance/tax/_billie.html.erb, Tax::Assistant). Sends the question to
// POST /app/tax/ask as JSON and renders the answer, the editable proposal or the clarifying question in place.
// Every string from the server is inserted with textContent (never HTML). Confirming posts the person's edits; the
// page then reloads so every figure reflects the change. Without this script the form works as a normal form.
(function () {
  "use strict";
  var panel = document.querySelector("[data-tax-billie]");
  if (!panel || panel.dataset.ready) return;
  panel.dataset.ready = "1";
  var form = panel.querySelector("[data-tax-billie-form]");
  var output = panel.querySelector("[data-tax-billie-output]");
  var ui = JSON.parse(panel.dataset.i18n || "{}");
  var pages = JSON.parse(panel.dataset.pages || "{}");
  var revision = panel.dataset.revision;

  function csrf() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute("content") : "";
  }

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function post(url, body) {
    return fetch(url, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "Accept": "application/json", "X-CSRF-Token": csrf() },
      body: JSON.stringify(body)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) { return { status: response.status, data: data }; });
    });
  }

  function errorText(status, data) {
    if (status === 409 || (data && data.error === "conflict")) return ui.conflict;
    if (status === 429) return ui.rate_limited;
    if (data && data.alert) return data.alert;
    return ui.failed;
  }

  function show(nodes) {
    output.replaceChildren.apply(output, nodes);
  }

  function linkTo(link) {
    var base = pages[link.page];
    if (!base) return null;
    var href = base + (link.tab ? (base.indexOf("?") >= 0 ? "&" : "?") + "tab=" + encodeURIComponent(link.tab) : "");
    return el("a", { href: href, "class": "bw-button bw-button-outline bw-button-small" }, link.label);
  }

  function renderAnswer(answer) {
    var box = el("div", { "class": "bw-tax-interpretation", "data-answer": answer.topic || "" });
    box.appendChild(el("p", {}, answer.text));
    if (answer.lines && answer.lines.length) {
      var list = el("dl", { "class": "bw-tax-facts" });
      answer.lines.forEach(function (row) {
        var item = el("div");
        item.appendChild(el("dt", {}, row.label));
        var value = el("dd", {}, row.value);
        if (row.url && /^https:\/\//.test(row.url)) {
          value.appendChild(document.createTextNode(" "));
          value.appendChild(el("a", { href: row.url, target: "_blank", rel: "noopener noreferrer", "class": "bw-text-link" }, ui.source));
        }
        item.appendChild(value);
        list.appendChild(item);
      });
      box.appendChild(list);
    }
    if (answer.missing && answer.missing.length && answer.topic !== "missing") box.appendChild(el("p", { "class": "bw-caption" }, ui.missing + ": " + answer.missing.join(", ")));
    if (answer.assumptions && answer.assumptions.length) box.appendChild(el("p", { "class": "bw-caption" }, ui.assumptions + ": " + answer.assumptions.join("; ")));
    if (answer.explanation) {
      var ai = el("div", { "class": "bw-tax-ai-explanation" });
      ai.appendChild(el("p", {}, answer.explanation));
      ai.appendChild(el("p", { "class": "bw-caption" }, (ui.ai_generated || "").replace("%{provider}", answer.ai_provider || "")));
      box.appendChild(ai);
    }
    if (answer.links && answer.links.length) {
      var links = el("p", { "class": "bw-tax-links" });
      answer.links.forEach(function (link) { var a = linkTo(link); if (a) links.appendChild(a); });
      box.appendChild(links);
    }
    if (answer.disclaimer) box.appendChild(el("p", { "class": "bw-caption" }, answer.disclaimer));
    return box;
  }

  function field(item, id) {
    var input;
    if (item.type === "boolean" || item.type === "enum") {
      input = el("select", { id: id });
      var options = item.type === "boolean" ? [{ value: "true", label: ui.yes }, { value: "false", label: ui.no }] : (item.options || []);
      options.forEach(function (option) {
        var node = el("option", { value: String(option.value) }, option.label);
        if (String(option.value) === String(item.value)) node.selected = true;
        input.appendChild(node);
      });
    } else {
      input = el("input", { id: id, type: "text", maxlength: "80" });
      if (item.type === "decimal" || item.type === "integer") input.setAttribute("inputmode", "decimal");
      input.value = item.value === null || item.value === undefined ? "" : String(item.value);
    }
    return input;
  }

  function renderProposal(proposal) {
    var box = el("form", { "class": "bw-panel bw-tax-proposal", "data-proposal-action": proposal.action, "aria-label": proposal.summary });
    box.appendChild(el("h3", {}, (ui.proposal_titles || {})[String(proposal.action).replace(".", "_")] || proposal.summary));
    box.appendChild(el("p", { "class": "bw-caption" }, proposal.summary + " · " + ui.review_first));
    var list = el("ul", { "class": "bw-tax-changes" });
    var rows = [];
    proposal.items.forEach(function (item, index) {
      var id = "tax-billie-" + proposal.id + "-" + index;
      var li = el("li", { "class": "bw-tax-proposal-item" });
      var check = el("input", { type: "checkbox", id: id + "-on" });
      check.checked = item.selected !== false;
      var label = el("label", { "class": "bw-checkbox-inline", "for": id + "-on" });
      label.appendChild(check);
      label.appendChild(el("strong", {}, item.label));
      li.appendChild(label);
      var input = field(item, id);
      var sr = el("label", { "class": "bw-sr-only", "for": id }, item.label);
      var wrap = el("span", { "class": "bw-tax-row-form" });
      wrap.appendChild(sr);
      wrap.appendChild(input);
      li.appendChild(wrap);
      if (item.consequential) li.appendChild(el("span", { "class": "bw-tag" }, ui.consequential));
      if (item.before_display) li.appendChild(el("small", { "class": "bw-caption" }, ui.before + ": " + item.before_display));
      if (item.evidence) li.appendChild(el("small", { "class": "bw-caption" }, "“" + item.evidence + "”"));
      list.appendChild(li);
      rows.push({ ref: item.ref, check: check, input: input });
    });
    box.appendChild(list);
    var status = el("p", { "class": "bw-caption", role: "status" });
    var actions = el("div", { "class": "bw-inline-actions" });
    var confirm = el("button", { type: "submit", "class": "bw-button" }, ui.confirm);
    var dismiss = el("button", { type: "button", "class": "bw-button bw-button-outline" }, ui.dismiss);
    actions.appendChild(confirm);
    actions.appendChild(dismiss);
    box.appendChild(actions);
    box.appendChild(status);
    box.addEventListener("submit", function (event) {
      event.preventDefault();
      confirm.disabled = dismiss.disabled = true;
      var items = rows.map(function (row) { return { ref: row.ref, value: row.input.value, selected: row.check.checked }; });
      post(panel.dataset.confirmUrl.replace("__ID__", encodeURIComponent(proposal.id)), { revision: revision, items: items }).then(function (result) {
        if (result.status === 200 && result.data.kind === "applied") {
          status.textContent = result.data.summary;
          window.setTimeout(function () { window.location.reload(); }, 600);
        } else {
          status.textContent = errorText(result.status, result.data);
          confirm.disabled = dismiss.disabled = false;
        }
      }, function () { status.textContent = ui.offline; confirm.disabled = dismiss.disabled = false; });
    });
    dismiss.addEventListener("click", function () {
      confirm.disabled = dismiss.disabled = true;
      post(panel.dataset.dismissUrl.replace("__ID__", encodeURIComponent(proposal.id)), { revision: revision }).then(function (result) {
        if (result.status === 200) { window.location.reload(); } else { status.textContent = errorText(result.status, result.data); confirm.disabled = dismiss.disabled = false; }
      }, function () { status.textContent = ui.offline; confirm.disabled = dismiss.disabled = false; });
    });
    return box;
  }

  function render(data) {
    var nodes = [];
    if (data.answer) nodes.push(renderAnswer(data.answer));
    if (data.proposal) nodes.push(renderProposal(data.proposal));
    if (data.question) nodes.push(el("p", { "class": "bw-tax-interpretation" }, data.question));
    if (data.message) nodes.push(el("p", { "class": "bw-caption" }, data.message));
    if (!nodes.length) nodes.push(el("p", { "class": "bw-caption" }, ui.failed));
    show(nodes);
  }

  form.addEventListener("submit", function (event) {
    if (!window.fetch) return;
    event.preventDefault();
    var button = form.querySelector('button[type="submit"]');
    var consent = form.querySelector('input[name="consent"]');
    var text = form.querySelector("textarea").value;
    button.disabled = true;
    show([el("p", { "class": "bw-caption", role: "status" }, ui.thinking)]);
    post(form.getAttribute("action"), { text: text, consent: consent && consent.checked ? "1" : "0", revision: revision }).then(function (result) {
      button.disabled = false;
      if (consent) consent.checked = false; // consent is per request
      if (result.status !== 200) { show([el("p", { "class": "bw-caption bw-tax-review" }, errorText(result.status, result.data))]); return; }
      if (result.data.revision !== undefined) revision = String(result.data.revision);
      render(result.data);
    }, function () {
      button.disabled = false;
      show([el("p", { "class": "bw-caption bw-tax-review" }, ui.offline)]);
    });
  });

  panel.querySelectorAll("[data-tax-billie-example]").forEach(function (button) {
    button.addEventListener("click", function () {
      var area = form.querySelector("textarea");
      area.value = button.textContent.trim();
      area.focus();
    });
  });
})();
