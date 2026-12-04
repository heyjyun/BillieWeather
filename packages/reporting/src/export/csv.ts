// CSV (RFC 4180): CRLF records, quoted fields where needed, UTF-8 BOM so spreadsheet apps detect the
// encoding, a header row of translated column labels, and formula-injection neutralization for every
// text cell (safeText: = + - @ tab CR and full-width forms get a leading apostrophe). Numbers are written
// as exact, unlocalized decimals in major units (money) or fractions (percent), so they re-import as
// numbers; unknown values are "—", never 0.
import { csvField } from "@billie/finance-core";
import { CSV_BOM, safeText } from "../transactionCsv";
import { UNKNOWN } from "../studio/format";
import type { DocCell, DocTable } from "./document";
import { minorToDecimal } from "./shared";

function numericText(cell: DocCell, exponent: number): string {
  if (cell.value === null) return cell.text === "" ? "" : cell.text === UNKNOWN ? UNKNOWN : safeText(cell.text);
  if (cell.unit === "money") return minorToDecimal(cell.value, exponent);
  return String(cell.value);
}

export function tableCsv(table: DocTable, exponent: number): string {
  const line = (cells: string[]) => cells.map(csvField).join(",");
  const lines = [line(table.columns.map((c) => safeText(c.label)))];
  const row = (cells: DocCell[]) => line(cells.map((cell, i) => (table.columns[i].align === "right" && cell.unit ? numericText(cell, exponent) : safeText(cell.text))));
  for (const cells of table.rows) lines.push(row(cells));
  if (table.totals) lines.push(row(table.totals));
  return CSV_BOM + lines.join("\r\n") + "\r\n";
}

/** Minimal RFC 4180 parser (used by tests and import checks). Strips the BOM. */
export function parseCsv(text: string): string[][] {
  const source = text.startsWith(CSV_BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\r" && source[i + 1] === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}
