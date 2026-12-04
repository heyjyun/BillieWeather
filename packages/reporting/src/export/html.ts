// Self-contained HTML: one file, inline CSS (screen + print with @page rules), charts as sanitized inline
// SVG, no <script>, no external URLs, no remote fonts, no event-handler attributes. Every piece of text is
// escaped; a Content-Security-Policy meta forbids loading anything even if a viewer ignores the rest.
import { chartKey, type ChartImages } from "./charts";
import { subtitleLine, type DocBlock, type DocTable, type ReportDocument } from "./document";
import { esc, sanitizeSvg } from "./shared";

const CSS = (doc: ReportDocument) => `
:root{--ink:#1d2321;--muted:#5d6763;--line:#d9ded9;--head:#f3f1e6;--accent:#8a6d00;--zebra:#fafaf6}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Hiragino Sans","PingFang SC","Noto Sans CJK SC","Microsoft YaHei","Malgun Gothic",Arial,sans-serif}
main,header.report,footer.report{max-width:960px;margin:0 auto;padding:0 24px}
header.report{padding-top:32px;border-bottom:2px solid var(--ink);padding-bottom:16px}
.brand{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--accent);font-weight:600}
h1{font-size:28px;margin:4px 0 8px}
h2{font-size:20px;margin:32px 0 8px;border-bottom:1px solid var(--line);padding-bottom:4px}
h3{font-size:16px;margin:20px 0 6px}
h4{font-size:14px;margin:16px 0 4px}
.subtitle,.muted{color:var(--muted)}
.note{color:var(--muted);font-size:12px}
ul.notes{color:var(--muted);font-size:12px;padding-left:18px}
.kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;margin:12px 0}
.kpi{border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.kpi .label{font-size:12px;color:var(--muted)}
.kpi .value{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}
.kpi .cmp{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
table{border-collapse:collapse;width:100%;margin:8px 0 12px;font-size:13px}
caption{text-align:left;font-weight:600;padding:4px 0}
th,td{padding:5px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{background:var(--head);text-align:left;font-weight:600}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tbody tr:nth-child(even){background:var(--zebra)}
tfoot td{font-weight:600;border-top:2px solid var(--ink)}
figure{margin:12px 0}
figure svg{max-width:100%;height:auto;display:block}
figcaption{font-size:12px;color:var(--muted)}
hr{border:0;border-top:1px solid var(--line);margin:24px 0}
footer.report{margin-top:40px;padding:16px 24px 32px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}
@page{size:${doc.page.size === "letter" ? "letter" : "A4"} ${doc.page.orientation};margin:16mm 14mm 18mm}
@media print{
  body{font-size:10.5pt}
  main,header.report,footer.report{max-width:none;padding:0}
  h2{break-after:avoid;page-break-after:avoid}
  h3,h4{break-after:avoid;page-break-after:avoid}
  table{page-break-inside:auto}
  tr,figure,.kpi{break-inside:avoid;page-break-inside:avoid}
  thead{display:table-header-group}
  tfoot{display:table-footer-group}
  section.block{break-before:auto}
  .appendix{break-before:page;page-break-before:always}
  a{color:inherit;text-decoration:none}
}`;

function tableHtml(table: DocTable, caption?: string): string {
  const cls = (align: string) => (align === "right" ? ' class="num"' : "");
  const head = table.columns.map((c) => `<th scope="col"${cls(c.align)}>${esc(c.label)}</th>`).join("");
  const body = table.rows.map((row) => `<tr>${row.map((cell, i) => `<td${cls(table.columns[i].align)}>${esc(cell.text)}</td>`).join("")}</tr>`).join("\n");
  const foot = table.totals ? `<tfoot><tr>${table.totals.map((cell, i) => `<td${cls(table.columns[i].align)}>${esc(cell.text)}</td>`).join("")}</tr></tfoot>` : "";
  return `<table>${caption ? `<caption>${esc(caption)}</caption>` : ""}<thead><tr>${head}</tr></thead><tbody>\n${body}\n</tbody>${foot}</table>`;
}

/** Inline SVG for HTML: sanitized, namespace URIs dropped (HTML5 does not need them), sized by CSS. */
export function inlineSvg(svg: string): string {
  return sanitizeSvg(svg).replace(/\s+xmlns(:\w+)?\s*=\s*("[^"]*"|'[^']*')/g, "").trim();
}

function blockHtml(doc: ReportDocument, block: DocBlock, charts: ChartImages): string {
  switch (block.kind) {
    case "heading": return block.level === 1 ? `<h2>${esc(block.text)}</h2>` : block.level === 2 ? `<h3>${esc(block.text)}</h3>` : `<h4>${esc(block.text)}</h4>`;
    case "paragraph": return `<p class="${block.tone === "body" ? "" : block.tone === "muted" ? "muted" : "note"}">${esc(block.text).replace(/\n/g, "<br>")}</p>`;
    case "divider": return "<hr>";
    case "notes": return `<ul class="notes">${block.items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`;
    case "kpis": return `<div class="kpis">${block.items.map((kpi) => `<div class="kpi"><div class="label">${esc(kpi.label)}</div><div class="value">${esc(kpi.value.text)}</div>${kpi.comparison ? `<div class="cmp">${esc(doc.labels.comparison)}: ${esc(kpi.comparison.text)}${kpi.change ? ` · ${esc(doc.labels.change)}: ${esc(kpi.change.text)}` : ""}</div>` : kpi.change ? `<div class="cmp">${esc(doc.labels.change)}: ${esc(kpi.change.text)}</div>` : ""}</div>`).join("")}</div>`;
    case "table": return tableHtml(block.table);
    case "chart": {
      const image = charts.get(chartKey(block));
      if (image) return `<figure role="img" aria-label="${esc(block.title)}">${inlineSvg(image.svg)}<figcaption>${esc(block.title)}</figcaption></figure>`;
      // No image: the data stays visible (unless the table follows anyway).
      return `<p class="note">${esc(doc.labels.chartUnavailable)}</p>`;
    }
  }
}

export function reportHtml(doc: ReportDocument, charts: ChartImages): string {
  const L = doc.labels;
  const sections = doc.sections.map((section) => {
    const blocks = section.blocks.map((block, index) => {
      // A chart without an image whose table is not shown next falls back to its data table.
      if (block.kind === "chart" && !charts.get(chartKey(block)) && section.blocks[index + 1]?.kind !== "table") {
        return blockHtml(doc, block, charts) + tableHtml(block.data);
      }
      return blockHtml(doc, block, charts);
    }).join("\n");
    return `<section class="block" id="block-${esc(section.blockId)}">\n${blocks}\n</section>`;
  }).join("\n");
  const appendix: string[] = [];
  if (doc.dataQuality) appendix.push(`<h2>${esc(L.dataQuality.title)}</h2><ul>${doc.dataQuality.items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`);
  if (doc.methodology) appendix.push(`<h2>${esc(L.methodology.title)}</h2>${doc.methodology.paragraphs.map((p) => `<p>${esc(p)}</p>`).join("")}`);
  if (doc.exchangeRates) appendix.push(`<h2>${esc(L.exchangeRates.title)}</h2>${tableHtml(doc.exchangeRates)}`);
  else if (doc.include.exchangeRates && doc.methodology) appendix.push(`<p class="note">${esc(L.exchangeRates.none)}</p>`);
  return `<!DOCTYPE html>
<html lang="${esc(doc.locale)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="BillieWeather Reports ${esc(doc.calculationVersion)}">
<title>${esc(doc.title)}</title>
<style>${CSS(doc)}</style>
</head>
<body>
<header class="report">
${doc.brand ? `<div class="brand">${esc(doc.brand)}</div>` : ""}
<h1>${esc(doc.title)}</h1>
${doc.description ? `<p class="muted">${esc(doc.description)}</p>` : ""}
<p class="subtitle">${esc(subtitleLine(doc))}</p>
</header>
<main>
${sections}
${appendix.length ? `<section class="appendix">\n${appendix.join("\n")}\n</section>` : ""}
</main>
<footer class="report"><p>${esc(doc.generatedOnText)}</p><p>${esc(L.disclaimer)}</p></footer>
</body>
</html>
`;
}
