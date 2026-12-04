// Narrative blocks are inert. Source links and confirmation controls belong to the host.
export function narrativeBlocks(answer) {
  if (typeof answer !== "string") return [];
  const lines = answer.slice(0, 8000).split(/\r?\n/);
  const blocks = [];
  const cells = line => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const heading = /^#{1,3}\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", text: heading[1] });
    } else if (/^[-*] /.test(line)) {
      const items = [line.slice(2)];
      while (i + 1 < lines.length && /^[-*] /.test(lines[i + 1])) items.push(lines[++i].slice(2));
      blocks.push({ kind: "list", items });
    } else if (line.includes("|") && lines[i+1]?.includes("|") && cells(lines[i+1]).every(c => /^:?-{3,}:?$/.test(c))) {
      const header = cells(line);
      if (header.length > 8 || cells(lines[i+1]).length !== header.length) {
        blocks.push({ kind: "text", text: line });
        continue;
      }
      i++;
      const rows = [];
      while (lines[i+1]?.includes("|") && rows.length < 30) {
        const row = cells(lines[i+1]);
        if (row.length !== header.length) break;
        rows.push(row);
        i++;
      }
      blocks.push({ kind: "table", header, rows });
    } else {
      blocks.push({ kind: "text", text: line });
    }
    if (blocks.length > 80) return [{ kind: "text", text: answer.slice(0, 8000) }];
  }
  return blocks;
}

export function renderNarrative(node, answer) {
  const doc = node.ownerDocument;
  const make = (tag, text) => {
    const element = doc.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const fragment = doc.createDocumentFragment();
  for (const block of narrativeBlocks(answer)) {
    if (block.kind === "table") {
      const table = make("table");
      const head = table.createTHead().insertRow();
      for (const cell of block.header) {
        const th = make("th", cell);
        th.scope = "col";
        head.append(th);
      }
      const body = table.createTBody();
      for (const cells of block.rows) {
        const row = body.insertRow();
        for (const cell of cells) row.insertCell().textContent = cell;
      }
      fragment.append(table);
    } else if (block.kind === "list") {
      const list = make("ul");
      for (const item of block.items) list.append(make("li", item));
      fragment.append(list);
    } else {
      fragment.append(make(block.kind === "heading" ? "h4" : "div", block.text));
    }
  }
  node.replaceChildren(fragment);
}

// Only a complete layout containing approved local references can request the comparison.
// Invalid layouts always retain the answer. There are no executable block types.
export function monthlyLabels(layout) {
  if (layout?.version !== "billie-response/1" || !Array.isArray(layout.blocks) || layout.blocks.length !== 2) return null;
  const [narrative, comparison] = layout.blocks;
  if (narrative?.type !== "markdown" || narrative.ref !== "answer" ||
      comparison?.type !== "monthly_comparison" || comparison.ref !== "monthly_summary") return null;
  const labels = comparison.labels;
  return Array.isArray(labels) && labels.length === 3 &&
    labels.every(label => typeof label === "string" && label.length > 0 && label.length <= 80) ? labels : null;
}

export function renderMonthly(node, labels, currency, rows) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 12 || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return;
  const decimal = /^-?\d{1,18}(?:\.\d{1,6})?$/;
  if (!rows.every(row => row && typeof row.month === "string" && /^\d{4}-\d{2}(?:-\d{2})?$/.test(row.month) &&
      typeof row.income === "string" && decimal.test(row.income) && typeof row.expenses === "string" && decimal.test(row.expenses))) return;
  const table = node.ownerDocument.createElement("table");
  table.className = "bw-table";
  table.createCaption().textContent = currency;
  const head = table.createTHead().insertRow();
  for (const label of labels) {
    const cell = node.ownerDocument.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    head.append(cell);
  }
  const body = table.createTBody();
  const maximum = Math.max(...rows.flatMap(row => [Number(row.income), Number(row.expenses)]));
  const showBars = rows.length >= 3 && maximum > 0 && rows.every(row => Number(row.income) >= 0 && Number(row.expenses) >= 0);
  for (const row of rows) {
    const line = body.insertRow();
    line.insertCell().textContent = row.month;
    for (const value of [row.income, row.expenses]) {
      const cell = line.insertCell();
      cell.textContent = value;
      if (showBars) {
        const bar = node.ownerDocument.createElement("meter");
        bar.max = maximum;
        bar.value = Number(value);
        bar.setAttribute("aria-hidden", "true");
        cell.append(" ", bar);
      }
    }
  }
  node.append(table);
}

// Parses a text/event-stream body; calls onEvent(name, data) for each complete event.
export async function readEvents(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length > 262144) throw new Error("invalid_event");
      let separator;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, separator.index);
        buffer = buffer.slice(separator.index + separator[0].length);
        let name = "message";
        const data = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) name = line.slice(6).trim();
          if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
        }
        if (!data.length) continue;
        const payload = JSON.parse(data.join("\n"));
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("invalid_event");
        onEvent(name, payload);
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// billie-response/1 structured blocks (Finance::BillieResponse#present). One registry renders the live answer
// and the restored history on the website and in the apps. Each entry validates its own payload strictly and
// builds DOM nodes with textContent only: a block can never inject HTML or script. Unknown types, other block
// versions and invalid payloads are skipped and the turn keeps its Markdown narrative.
//
// Actions: the only controls a block may create are listed in ACTIONS. "ask" puts a clarification option to
// Billie as the next question; "open_source" opens a same-site source path. Nothing confirms, applies or
// executes a change: a proposal is a read-only record with the server's current status. Blocks are rendered only
// for a final ("done" or restored) payload, never while a stream is incomplete; restored ("historical")
// clarifications are inert.
export const RESPONSE_VERSION = "billie-response/1";
export const ACTIONS = Object.freeze(["ask", "open_source"]);

const isText = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const isDecimal = value => typeof value === "string" && /^-?\d{1,18}(?:\.\d{1,6})?$/.test(value);
const isCurrency = value => typeof value === "string" && /^[A-Z]{3}$/.test(value);
const isPath = value => typeof value === "string" && value.length <= 500 && /^\/[^/\\]/.test(value) && !/[\s<>"]/.test(value);
const isRecord = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const keysExactly = (value, keys) => isRecord(value) && Object.keys(value).sort().join() === [...keys].sort().join();

function element(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export const BLOCK_REGISTRY = Object.freeze({
  monthly_comparison: {
    v: 1,
    valid: data => keysExactly(data, ["labels", "currency", "monthly"]) && Array.isArray(data.labels) && data.labels.length === 3 &&
      data.labels.every(label => isText(label, 80)) && isCurrency(data.currency) && Array.isArray(data.monthly) &&
      data.monthly.length >= 1 && data.monthly.length <= 12 &&
      data.monthly.every(row => keysExactly(row, ["month", "income", "expenses"]) && /^\d{4}-\d{2}(?:-\d{2})?$/.test(row.month) && isDecimal(row.income) && isDecimal(row.expenses)),
    render(node, data) {
      const holder = element(node.ownerDocument, "div", "abw-monthly-comparison");
      renderMonthly(holder, data.labels, data.currency, data.monthly);
      return holder;
    }
  },
  forecast: {
    v: 1,
    valid: data => keysExactly(data, ["currency", "days", "current_balance", "projected_balance", "first_shortfall", "title", "labels"]) &&
      isCurrency(data.currency) && [30, 60, 90].includes(data.days) && isDecimal(data.current_balance) && isDecimal(data.projected_balance) &&
      (data.first_shortfall === null || (keysExactly(data.first_shortfall, ["date", "balance"]) && /^\d{4}-\d{2}-\d{2}$/.test(data.first_shortfall.date) && isDecimal(data.first_shortfall.balance))) &&
      isText(data.title, 120) && keysExactly(data.labels, ["current", "projected", "shortfall", "none"]) && Object.values(data.labels).every(label => isText(label, 80)),
    render(node, data) {
      const doc = node.ownerDocument;
      const card = element(doc, "section", "abw-card abw-forecast");
      card.append(element(doc, "h4", "", data.title));
      const list = element(doc, "dl");
      const pair = (label, value) => { list.append(element(doc, "dt", "", label), element(doc, "dd", "", value)); };
      pair(data.labels.current, `${data.current_balance} ${data.currency}`);
      pair(data.labels.projected, `${data.projected_balance} ${data.currency}`);
      pair(data.labels.shortfall, data.first_shortfall ? `${data.first_shortfall.date} · ${data.first_shortfall.balance} ${data.currency}` : data.labels.none);
      card.append(list);
      return card;
    }
  },
  sources: {
    v: 1,
    valid: data => keysExactly(data, ["items", "title"]) && isText(data.title, 80) && Array.isArray(data.items) && data.items.length >= 1 && data.items.length <= 5 &&
      data.items.every(item => keysExactly(item, ["url", "label"]) && isPath(item.url) && isText(item.label, 200)),
    render(node, data, context) {
      const doc = node.ownerDocument;
      const nav = element(doc, "nav", "abw-sources");
      nav.setAttribute("aria-label", data.title);
      for (const item of data.items) {
        const link = element(doc, "a", "bw-text-link", item.label);
        link.setAttribute("href", item.url);
        link.dataset.action = "open_source";
        if (context.onAction) link.addEventListener("click", event => { event.preventDefault(); context.onAction({ type: "open_source", url: item.url }); });
        nav.append(link);
      }
      return nav;
    }
  },
  notices: {
    v: 1,
    valid: data => keysExactly(data, ["texts"]) && Array.isArray(data.texts) && data.texts.length >= 1 && data.texts.length <= 5 && data.texts.every(text => isText(text, 300)),
    render(node, data) {
      const fragment = node.ownerDocument.createDocumentFragment();
      for (const text of data.texts) {
        const notice = element(node.ownerDocument, "p", "abw-notice", text);
        notice.setAttribute("role", "note");
        fragment.append(notice);
      }
      return fragment;
    }
  },
  disclaimer: {
    v: 1,
    valid: data => keysExactly(data, ["text"]) && isText(data.text, 500),
    render(node, data) {
      const text = element(node.ownerDocument, "p", "abw-disclaimer", data.text);
      text.setAttribute("role", "note");
      return text;
    }
  },
  proposal: {
    v: 1,
    valid: data => keysExactly(data, ["action", "summary", "status", "status_label", "note"]) && /^[a-z][a-z0-9_.]{0,79}$/.test(data.action) &&
      isText(data.summary, 1000) && ["awaiting_confirmation", "confirmed", "cancelled", "expired", "failed", "undone"].includes(data.status) &&
      isText(data.status_label, 80) && isText(data.note, 300),
    render(node, data) {
      const doc = node.ownerDocument;
      const card = element(doc, "section", `abw-card abw-proposal abw-proposal-${data.status}`);
      card.dataset.status = data.status;
      card.append(element(doc, "strong", "abw-proposal-status", data.status_label));
      for (const line of data.summary.split("\n").slice(0, 5)) card.append(element(doc, "div", "", line));
      card.append(element(doc, "p", "abw-hint", data.note));
      return card;
    }
  },
  clarification: {
    v: 1,
    valid: data => keysExactly(data, ["question", "options", "title"]) && isText(data.question, 300) && isText(data.title, 80) &&
      Array.isArray(data.options) && data.options.length <= 8 && data.options.every(option => isText(option, 120)),
    render(node, data, context) {
      const doc = node.ownerDocument;
      const card = element(doc, "section", "abw-card abw-clarification");
      card.append(element(doc, "h4", "", data.title), element(doc, "p", "", data.question));
      const group = element(doc, "div", "abw-suggestions");
      for (const option of data.options) {
        const button = element(doc, "button", "abw-suggestion", option);
        button.type = "button";
        button.dataset.action = "ask";
        const live = !context.historical && typeof context.onAction === "function";
        button.disabled = !live;
        if (live) button.addEventListener("click", () => context.onAction({ type: "ask", text: option }));
        group.append(button);
      }
      card.append(group);
      return card;
    }
  }
});

// The structured blocks of a response that this client can render, validated; [] for anything else.
export function responseBlocks(response) {
  if (!isRecord(response) || response.version !== RESPONSE_VERSION || !Array.isArray(response.blocks) || response.blocks.length > 13) return [];
  return response.blocks.filter(block => {
    if (!isRecord(block) || block.type === "markdown") return false;
    const entry = Object.prototype.hasOwnProperty.call(BLOCK_REGISTRY, block.type) ? BLOCK_REGISTRY[block.type] : null;
    return Boolean(entry) && block.v === entry.v && entry.valid(block.data);
  });
}

// Renders one assistant turn: the safe Markdown narrative, then (only for a final payload) its validated blocks.
// context: {final: boolean, historical: boolean, onAction({type, ...})}. onAction only ever receives ACTIONS.
export function renderResponse(node, answer, response, context = {}) {
  renderNarrative(node, answer);
  if (context.final !== true) return 0;
  const guarded = typeof context.onAction === "function"
    ? action => { if (ACTIONS.includes(action?.type)) context.onAction(action); } : undefined;
  const blocks = responseBlocks(response);
  if (!blocks.length) return 0;
  const container = element(node.ownerDocument, "div", "abw-response-blocks");
  for (const block of blocks) container.append(BLOCK_REGISTRY[block.type].render(node, block.data, { historical: context.historical === true, onAction: guarded }));
  node.append(container);
  return blocks.length;
}
