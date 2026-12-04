// XLSX report workbook (SpreadsheetML, hand-written like ../xlsx.ts and packaged with ../zip.ts).
//
// Sheets (only those with data): Summary, Income, Spending, Cash flow, Assets & liabilities, Transactions,
// Data (custom blocks), Data quality & methodology. Numbers are numeric cells with currency/percent/count
// number formats; totals are real =SUM() formulas and changes real =B-C formulas, written only when the
// engine's figure equals what the formula computes (the engine's value is the cached value, so the file
// shows the engine's figures before recalculation). Otherwise the engine's figure is written as a plain
// number, because overlapping or incomplete rows must never be re-added. All text is an inline string,
// never a formula. Header rows are frozen; column widths fit content. Native DrawingML charts: a clustered
// column chart of monthly income and spending and a doughnut of the spending composition.
import { zipStored } from "../zip";
import type { SectionId } from "../studio/definition";
import { minorToNumber } from "../studio/format";
import type { DocCell, DocColumn, DocTable, ReportDocument } from "./document";
import { subtitleLine } from "./document";
import { esc, utf8 } from "./shared";

type Style = "default" | "title" | "header" | "headerNum" | "money" | "percent" | "count" | "moneyBold" | "percentBold" | "countBold" | "bold" | "wrap" | "muted";
const STYLE_IDS: Record<Style, number> = { default: 0, title: 1, header: 2, headerNum: 3, money: 4, percent: 5, count: 6, moneyBold: 7, percentBold: 8, countBold: 9, bold: 10, wrap: 11, muted: 12 };

type Cell = { t: "s"; v: string; s?: Style } | { t: "n"; v: number; s?: Style; f?: string } | null;

export const columnName = (index: number) => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

/** Display width of text in Excel character units (CJK ≈ 2). */
const textWidth = (text: string) => [...text].reduce((w, ch) => w + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1), 0);

interface WrittenTable { table: DocTable; sheet: Sheet; headerRow: number; firstRow: number; lastRow: number }

class Sheet {
  rows: Cell[][] = [];
  widths: number[] = [];
  freezeRow = 0;
  charts: Array<{ chart: number; col: number; row: number }> = [];
  constructor(public name: string, public title: string) {}
  /** 1-based row number of the next row. */
  get next() { return this.rows.length + 1; }
  push(cells: Cell[]) {
    cells.forEach((cell, i) => {
      if (!cell) return;
      const text = cell.t === "s" ? cell.v : cell.s === "money" || cell.s === "moneyBold" ? cell.v.toFixed(2) + "    " : String(cell.v);
      const width = Math.min(cell.s === "wrap" ? 100 : 60, Math.max(8, textWidth(text.split("\n")[0]) + 2));
      if (cell.s !== "title" && cell.s !== "muted" && !(cell.s === "wrap" && i === 0 && cells.length === 1)) this.widths[i] = Math.max(this.widths[i] ?? 8, width);
    });
    this.rows.push(cells);
  }
  blank() { this.rows.push([]); }
}

const sheetName = (name: string) => name.replace(/[[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "").trim().slice(0, 31) || "Sheet";
const ref = (sheet: Sheet, col: number, row: number) => `'${sheet.name.replace(/'/g, "''")}'!$${columnName(col)}$${row}`;

function numberStyle(unit: DocCell["unit"], bold = false): Style {
  if (unit === "money") return bold ? "moneyBold" : "money";
  if (unit === "percent" || unit === "ratio") return bold ? "percentBold" : "percent";
  return bold ? "countBold" : "count";
}

/** Excel value for a numeric cell: money in major units; ratios and counts unchanged. */
const excelNumber = (cell: DocCell, exponent: number) => (cell.unit === "money" ? minorToNumber(cell.value!, exponent) : cell.value!);

function moneyFormat(currency: string, exponent: number): string {
  let symbol = `${currency} `;
  try {
    symbol = new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")?.value ?? symbol;
  } catch { /* unknown code: keep the ISO code */ }
  const quoted = `"${symbol.replace(/"/g, "")}"`;
  const digits = exponent > 0 ? `#,##0.${"0".repeat(exponent)}` : "#,##0";
  return `${quoted}${digits};-${quoted}${digits}`;
}

const SECTION_SHEET: Partial<Record<SectionId, "income" | "spending" | "cashFlow" | "balances" | "summary">> = {
  executive_summary: "summary", major_changes: "summary",
  income_expense: "income", income_sources: "income",
  spending_composition: "spending", merchant_analysis: "spending", recurring_expenses: "spending", budget_vs_actual: "spending",
  cash_flow_history: "cashFlow",
  net_worth_history: "balances", assets_liabilities: "balances",
};

export function reportXlsx(doc: ReportDocument): Uint8Array {
  const L = doc.labels;
  const order = ["summary", "income", "spending", "cashFlow", "balances", "transactions", "data", "methodology"] as const;
  type Key = (typeof order)[number];
  const sheets = new Map<Key, Sheet>();
  const used = new Set<string>();
  const sheetFor = (key: Key) => {
    let sheet = sheets.get(key);
    if (!sheet) {
      let name = sheetName(L.sheets[key]);
      for (let n = 2; used.has(name.toLowerCase()); n++) name = sheetName(`${L.sheets[key].slice(0, 27)} ${n}`);
      used.add(name.toLowerCase());
      sheet = new Sheet(name, L.sheets[key]);
      sheet.push([{ t: "s", v: key === "summary" ? doc.title : `${doc.title} · ${L.sheets[key]}`, s: "title" }]);
      sheet.push([{ t: "s", v: subtitleLine(doc), s: "muted" }]);
      sheets.set(key, sheet);
    }
    return sheet;
  };
  const written: WrittenTable[] = [];

  // Summary: header facts + every KPI row in the document.
  const summary = sheetFor("summary");
  if (doc.brand) summary.push([{ t: "s", v: doc.brand, s: "muted" }]);
  summary.push([{ t: "s", v: doc.generatedOnText, s: "muted" }]);
  const kpis = doc.sections.flatMap((section) => section.blocks.flatMap((block) => (block.kind === "kpis" ? block.items : [])));
  if (kpis.length) {
    summary.blank();
    const hasComparison = kpis.some((k) => k.comparison);
    const header = [L.metric, L.value, ...(hasComparison ? [L.comparison, L.change] : [])];
    summary.freezeRow = summary.next;
    summary.push(header.map((v, i) => ({ t: "s", v, s: i ? "headerNum" : "header" }) as Cell));
    for (const kpi of kpis) {
      const row = summary.next;
      const num = (cell: DocCell | null): Cell => (cell && cell.value !== null ? { t: "n", v: excelNumber(cell, doc.exponent), s: numberStyle(cell.unit) } : { t: "s", v: cell?.text || "—" });
      const cells: Cell[] = [{ t: "s", v: kpi.label }, num(kpi.value)];
      if (hasComparison) {
        cells.push(num(kpi.comparison));
        const change = kpi.change;
        if (change && change.value !== null && kpi.value.value !== null && kpi.comparison?.value != null && change.unit === kpi.value.unit && Math.abs(change.value - (kpi.value.value - kpi.comparison.value)) < 1e-9) {
          cells.push({ t: "n", v: excelNumber(change, doc.exponent), s: numberStyle(change.unit), f: `B${row}-C${row}` });
        } else cells.push(num(change));
      }
      summary.push(cells);
    }
  }

  function writeTable(sheet: Sheet, table: DocTable) {
    if (sheet.rows.length > 2 || sheet === summary) sheet.blank();
    sheet.push([{ t: "s", v: table.title, s: "bold" }]);
    const headerRow = sheet.next;
    if (!sheet.freezeRow) sheet.freezeRow = headerRow;
    sheet.push(table.columns.map((c) => ({ t: "s", v: c.label, s: c.align === "right" ? "headerNum" : "header" }) as Cell));
    const firstRow = sheet.next;
    const changeSource = (column: DocColumn) => {
      if (column.kind !== "change") return null;
      const metricAt = table.columns.findIndex((c) => c.kind === "metric" && c.ref === column.ref);
      const comparisonAt = table.columns.findIndex((c) => c.kind === "comparison" && c.ref === column.ref);
      return metricAt >= 0 && comparisonAt >= 0 && table.columns[metricAt].unit === column.unit ? { metricAt, comparisonAt } : null;
    };
    const sources = table.columns.map(changeSource);
    const cellFor = (cells: DocCell[], i: number, row: number, bold: boolean): Cell => {
      const cell = cells[i];
      const column = table.columns[i];
      if (column.align !== "right" || !cell.unit) return cell.text === "" && i > 0 ? null : { t: "s", v: cell.text, s: bold ? "bold" : undefined };
      if (cell.value === null) return cell.text ? { t: "s", v: cell.text, s: bold ? "bold" : undefined } : null;
      const value: Cell = { t: "n", v: excelNumber(cell, doc.exponent), s: numberStyle(cell.unit, bold) };
      const source = sources[i];
      if (source) {
        const a = cells[source.metricAt].value;
        const b = cells[source.comparisonAt].value;
        if (a !== null && b !== null && Math.abs(cell.value - (a - b)) < 1e-9) value.f = `${columnName(source.metricAt)}${row}-${columnName(source.comparisonAt)}${row}`;
      }
      return value;
    };
    table.rows.forEach((cells) => { const row = sheet.next; sheet.push(cells.map((_, i) => cellFor(cells, i, row, false))); });
    const lastRow = sheet.next - 1;
    if (table.totals) {
      const row = sheet.next;
      const totals = table.totals;
      sheet.push(totals.map((_cell, i) => {
        const base = cellFor(totals, i, row, true);
        const column = table.columns[i];
        if (!base || base.t !== "n" || base.f || column.kind === "change" || table.overlapping || !table.rows.length) return base;
        if (column.unit === "percent" || column.unit === "ratio") return base;
        const values = table.rows.map((r) => r[i].value);
        if (values.some((v) => v === null)) return base;
        const sum = (values as number[]).reduce((s, v) => s + v, 0);
        if (Math.abs(sum - totals[i].value!) < 1e-9) base.f = `SUM(${columnName(i)}${firstRow}:${columnName(i)}${lastRow})`;
        return base;
      }));
    }
    written.push({ table, sheet, headerRow, firstRow, lastRow });
    const notes = [...(table.overlapping ? [L.overlapping] : []), ...(!table.complete ? [L.incomplete] : [])];
    for (const note of notes) sheet.push([{ t: "s", v: note, s: "muted" }]);
  }

  for (const section of doc.sections) {
    const key: Key = (section.section && SECTION_SHEET[section.section]) || "data";
    for (const block of section.blocks) {
      const table = block.kind === "table" ? block.table : block.kind === "chart" ? block.data : null;
      if (!table || written.some((w) => w.table === table)) continue;
      writeTable(sheetFor(table.entries ? "transactions" : key), table);
    }
  }

  // Data quality & methodology.
  if (doc.dataQuality || doc.methodology || doc.exchangeRates) {
    const sheet = sheetFor("methodology");
    if (doc.dataQuality) {
      sheet.blank();
      sheet.push([{ t: "s", v: L.dataQuality.title, s: "bold" }]);
      for (const item of doc.dataQuality.items) sheet.push([{ t: "s", v: item, s: "wrap" }]);
    }
    if (doc.methodology) {
      sheet.blank();
      sheet.push([{ t: "s", v: L.methodology.title, s: "bold" }]);
      for (const p of doc.methodology.paragraphs) sheet.push([{ t: "s", v: p, s: "wrap" }]);
    }
    if (doc.exchangeRates) writeTable(sheet, doc.exchangeRates);
    sheet.freezeRow = 0; // prose sheet: nothing to freeze
    sheet.widths[0] = Math.max(sheet.widths[0] ?? 0, 100);
    sheet.push([]);
    sheet.push([{ t: "s", v: L.disclaimer, s: "wrap" }]);
  }

  // Native charts.
  const charts: string[] = [];
  const monthly = written.find((w) => w.table.columns[0]?.ref === "date" && w.table.rows.length > 0
    && w.table.columns.some((c) => c.kind === "metric" && c.ref === "total_income") && w.table.columns.some((c) => c.kind === "metric" && c.ref === "total_spending"));
  if (monthly) {
    const series = ["total_income", "total_spending"].map((id) => monthly.table.columns.findIndex((c) => c.kind === "metric" && c.ref === id));
    charts.push(columnChartXml(L.charts.incomeSpending, monthly, series, doc));
    monthly.sheet.charts.push({ chart: charts.length, col: monthly.table.columns.length + 1, row: monthly.headerRow - 1 });
  }
  const composition = written.find((w) => w.table.columns[0]?.ref === "category" && !w.table.overlapping && w.table.rows.length > 0
    && w.table.columns.some((c) => c.kind === "metric" && c.ref === "total_spending")
    && w.table.rows.every((r) => { const v = r[w.table.columns.findIndex((c) => c.kind === "metric" && c.ref === "total_spending")].value; return v !== null && v >= 0; }));
  if (composition) {
    const at = composition.table.columns.findIndex((c) => c.kind === "metric" && c.ref === "total_spending");
    charts.push(doughnutChartXml(L.charts.spendingComposition, composition, at, doc));
    composition.sheet.charts.push({ chart: charts.length, col: composition.table.columns.length + 1, row: composition.headerRow - 1 });
  }

  const list = order.filter((key) => sheets.has(key)).map((key) => sheets.get(key)!);
  return packageWorkbook(doc, list, charts);
}

// ---- DrawingML charts -------------------------------------------------------------------------------

const C_NS = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const PALETTE = ["2E7D5B", "C8A000", "3B6EA8", "B5523B", "7A5BA6", "4A9A9A", "9A7B4F", "6B7F2A", "A64B7A", "5C6670"];

function strRef(sheet: Sheet, col: number, from: number, to: number, values: string[]): string {
  return `<c:strRef><c:f>${esc(`${ref(sheet, col, from)}:$${columnName(col)}$${to}`)}</c:f><c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join("")}</c:strCache></c:strRef>`;
}
function numRef(sheet: Sheet, col: number, from: number, to: number, values: Array<number | null>, format: string): string {
  return `<c:numRef><c:f>${esc(`${ref(sheet, col, from)}:$${columnName(col)}$${to}`)}</c:f><c:numCache><c:formatCode>${esc(format)}</c:formatCode><c:ptCount val="${values.length}"/>${values.map((v, i) => (v === null ? "" : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join("")}</c:numCache></c:numRef>`;
}
const titleXml = (text: string) => `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="1200" b="1"/><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
const fill = (hex: string) => `<c:spPr><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></c:spPr>`;

function columnChartXml(title: string, w: WrittenTable, series: number[], doc: ReportDocument): string {
  const categories = w.table.rows.map((r) => r[0].text);
  const format = moneyFormat(doc.currency, doc.exponent);
  const ser = series.map((col, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx>${strRef(w.sheet, col, w.headerRow, w.headerRow, [w.table.columns[col].label])}</c:tx>${fill(PALETTE[i])}<c:invertIfNegative val="0"/>` +
    `<c:cat>${strRef(w.sheet, 0, w.firstRow, w.lastRow, categories)}</c:cat><c:val>${numRef(w.sheet, col, w.firstRow, w.lastRow, w.table.rows.map((r) => (r[col].value === null ? null : excelNumber(r[col], doc.exponent))), format)}</c:val></c:ser>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace ${C_NS}><c:roundedCorners val="0"/><c:chart>${titleXml(title)}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>` +
    `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${ser}<c:gapWidth val="80"/><c:axId val="5001"/><c:axId val="5002"/></c:barChart>` +
    `<c:catAx><c:axId val="5001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="0"/><c:tickLblPos val="nextTo"/><c:crossAx val="5002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx>` +
    `<c:valAx><c:axId val="5002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="${esc(format)}" sourceLinked="0"/><c:tickLblPos val="nextTo"/><c:crossAx val="5001"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>` +
    `</c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
}

function doughnutChartXml(title: string, w: WrittenTable, col: number, doc: ReportDocument): string {
  const categories = w.table.rows.map((r) => r[0].text);
  const points = categories.map((_, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/>${fill(PALETTE[i % PALETTE.length])}</c:dPt>`).join("");
  const ser = `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx>${strRef(w.sheet, col, w.headerRow, w.headerRow, [w.table.columns[col].label])}</c:tx>${points}` +
    `<c:cat>${strRef(w.sheet, 0, w.firstRow, w.lastRow, categories)}</c:cat><c:val>${numRef(w.sheet, col, w.firstRow, w.lastRow, w.table.rows.map((r) => excelNumber(r[col], doc.exponent)), moneyFormat(doc.currency, doc.exponent))}</c:val></c:ser>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace ${C_NS}><c:roundedCorners val="0"/><c:chart>${titleXml(title)}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>` +
    `<c:doughnutChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart></c:plotArea><c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`;
}

// ---- Package -----------------------------------------------------------------------------------------

function sheetXml(sheet: Sheet, index: number, drawingRel: string | null): string {
  const body = sheet.rows.map((cells, r) => {
    const content = cells.map((cell, c) => {
      if (!cell) return "";
      const at = `${columnName(c)}${r + 1}`;
      const style = cell.s && STYLE_IDS[cell.s] ? ` s="${STYLE_IDS[cell.s]}"` : "";
      if (cell.t === "n") return `<c r="${at}"${style}>${cell.f ? `<f>${esc(cell.f)}</f>` : ""}<v>${Number.isFinite(cell.v) ? cell.v : 0}</v></c>`;
      return `<c r="${at}" t="inlineStr"${style}><is><t xml:space="preserve">${esc(cell.v)}</t></is></c>`;
    }).join("");
    return `<row r="${r + 1}">${content}</row>`;
  }).join("");
  const widths = sheet.widths.length ? sheet.widths : [12];
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${(w ?? 10).toFixed(1)}" customWidth="1"/>`).join("");
  const freeze = sheet.freezeRow
    ? `<pane ySplit="${sheet.freezeRow}" topLeftCell="A${sheet.freezeRow + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${sheet.freezeRow + 1}" sqref="A${sheet.freezeRow + 1}"/>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheetViews><sheetView workbookViewId="0"${index === 0 ? ' tabSelected="1"' : ""}>${freeze}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${body}</sheetData>` +
    `<pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>${drawingRel ? `<drawing r:id="${drawingRel}"/>` : ""}</worksheet>`;
}

function drawingXml(anchors: Array<{ col: number; row: number }>): string {
  const frames = anchors.map((a, i) => {
    const from = { col: a.col, row: Math.max(0, a.row) + i * 20 };
    return `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${from.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${from.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
      `<xdr:to><xdr:col>${from.col + 9}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${from.row + 18}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
      `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>` +
      `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${frames}</xdr:wsDr>`;
}

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (items: Array<{ id: string; type: string; target: string }>) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"/>`).join("")}</Relationships>`;

function stylesXml(doc: ReportDocument): string {
  const money = esc(moneyFormat(doc.currency, doc.exponent));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<numFmts count="2"><numFmt numFmtId="164" formatCode="${money}"/><numFmt numFmtId="165" formatCode="0.0%"/></numFmts>` +
    `<fonts count="5"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="16"/><color rgb="FF1D2321"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="11"/><color rgb="FF1D2321"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><sz val="10"/><color rgb="FF5D6763"/><name val="Calibri"/></font></fonts>` +
    `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF3F1E6"/></patternFill></fill></fills>` +
    `<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF8A8F8C"/></bottom><diagonal/></border><border><left/><right/><top style="thin"><color rgb="FF1D2321"/></top><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="13">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` + // default
    `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` + // title
    `<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` + // header
    `<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>` + // headerNum
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` + // money
    `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` + // percent
    `<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` + // count
    `<xf numFmtId="164" fontId="3" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>` + // moneyBold
    `<xf numFmtId="165" fontId="3" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>` + // percentBold
    `<xf numFmtId="3" fontId="3" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>` + // countBold
    `<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>` + // bold
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>` + // wrap
    `<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>` + // muted
    `</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

function packageWorkbook(doc: ReportDocument, sheets: Sheet[], charts: string[]): Uint8Array {
  const files: Array<{ name: string; data: Uint8Array }> = [];
  const overrides: string[] = [
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`,
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`,
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`,
  ];
  let drawingCount = 0;
  const sheetParts = sheets.map((sheet, i) => {
    let drawingRel: string | null = null;
    if (sheet.charts.length) {
      drawingCount += 1;
      drawingRel = "rId1";
      files.push({ name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`, data: utf8(rels([{ id: "rId1", type: `${REL}/drawing`, target: `../drawings/drawing${drawingCount}.xml` }])) });
      files.push({ name: `xl/drawings/drawing${drawingCount}.xml`, data: utf8(drawingXml(sheet.charts)) });
      files.push({ name: `xl/drawings/_rels/drawing${drawingCount}.xml.rels`, data: utf8(rels(sheet.charts.map((c, k) => ({ id: `rId${k + 1}`, type: `${REL}/chart`, target: `../charts/chart${c.chart}.xml` })))) });
      overrides.push(`<Override PartName="/xl/drawings/drawing${drawingCount}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
    }
    overrides.push(`<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    return { name: `xl/worksheets/sheet${i + 1}.xml`, data: utf8(sheetXml(sheet, i, drawingRel)) };
  });
  charts.forEach((xml, i) => {
    files.push({ name: `xl/charts/chart${i + 1}.xml`, data: utf8(xml) });
    overrides.push(`<Override PartName="/xl/charts/chart${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
  });
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(doc.title)}</dc:title><dc:creator>${esc(doc.brand ?? "")}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${esc(doc.generatedAt.replace(/\.\d+Z$/, "Z"))}</dcterms:created></cp:coreProperties>`;
  return zipStored([
    { name: "[Content_Types].xml", data: utf8(contentTypes) },
    { name: "_rels/.rels", data: utf8(rels([{ id: "rId1", type: `${REL}/officeDocument`, target: "xl/workbook.xml" }, { id: "rId2", type: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", target: "docProps/core.xml" }])) },
    { name: "docProps/core.xml", data: utf8(core) },
    { name: "xl/workbook.xml", data: utf8(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: utf8(rels([...sheets.map((_, i) => ({ id: `rId${i + 1}`, type: `${REL}/worksheet`, target: `worksheets/sheet${i + 1}.xml` })), { id: `rId${sheets.length + 1}`, type: `${REL}/styles`, target: "styles.xml" }])) },
    { name: "xl/styles.xml", data: utf8(stylesXml(doc)) },
    ...sheetParts,
    ...files,
  ]);
}
