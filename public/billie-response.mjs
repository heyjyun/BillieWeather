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
