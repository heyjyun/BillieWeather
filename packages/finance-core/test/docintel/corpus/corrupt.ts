// OCR corruptions. Each takes a Draft (a case before materialisation), a PRNG and a severity, and returns a new Draft with the
// corruption recorded; when the document offers nothing to damage it returns its input unchanged (same object).
// Severity 1 = one or two damaged cells; severity 2 = roughly 10-20 % of the relevant cells. The truth is never changed;
// only `truth.support` is recomputed by `judge` from what the corruptions did to the information in the document.
//
// SUPPORT RULES (conservative; when in doubt "ambiguous")
//   clean         no corruption changed value-bearing text or structure (noise lines, skew, low confidence, lossless format
//                 changes such as "12.30-" or "(12.30)" or a dropped thousands separator, noise-only duplicates are not counted).
//   recoverable   every damage is pinned by redundancy. Value cells are related by the document's own arithmetic (`Draft.eqs`:
//                 balance chain, opening + sum = closing, subtotal + tax + tip - discount = total, qty x unit = amount, card
//                 summary, tender = total). A damaged cell is pinned when (a) some equation contains it and no other damaged
//                 cell, and (b) either the damage is self-identifying (malformed token, missing cell) or no other cell has
//                 the same pattern of equation membership (so the violated equations single it out). Also recoverable: a split
//                 or merged cell whose pieces all survive in reading order, a duplicated row that an equation exposes, a
//                 currency symbol damaged where equally strong evidence remains elsewhere.
//   ambiguous     more than one reading fits: damage not localised by the equations, a damaged date (no redundancy for dates),
//                 a shifted or merged numeric cell, currency evidence weakened, a dropped label, a duplicate nothing exposes.
//   unrecoverable information is gone with no redundancy: a dropped amount, description or date that no equation restores,
//                 a digit swapped for another digit in a cell no equation covers.
import type { Prng } from "./prng";
import { evidenceOf, textWidth, type DLine, type DPage, type Draft } from "./render";
import type { H1Corruption, H1Truth } from "./types";

export interface CorruptOptions { severity: 1 | 2 }
export type Corruptor = (draft: Draft, prng: Prng, options: CorruptOptions) => Draft;

export function judge(d: Draft): H1Truth["support"] {
  if (d.damage.length === 0) return "clean";
  let worst = 1;
  const nums = d.damage.filter((x) => x.cls === "num" && x.key);
  const damaged = new Set(nums.map((x) => x.key!));
  const membership = (key: string) => d.eqs.map((e, i) => (e.includes(key) ? i : -1)).filter((i) => i >= 0);
  const allKeys = [...new Set(d.eqs.flat())];
  for (const x of nums) {
    const mine = membership(x.key!);
    const alone = (i: number) => d.eqs[i].filter((k) => damaged.has(k)).length === 1;
    const pattern = mine.join(",");
    const pinned = mine.length > 0 && (x.selfId ? mine.some(alone) : mine.every(alone) && !allKeys.some((k) => k !== x.key && membership(k).join(",") === pattern));
    if (!pinned) worst = Math.max(worst, x.lost && mine.length === 0 ? 3 : 2);
  }
  for (const x of d.damage) {
    if (x.cls === "date" || x.cls === "text") worst = Math.max(worst, x.lost ? 3 : 2);
    else if (x.cls === "dup" && !(x.key && d.eqs.some((e) => e.includes(x.key!)))) worst = Math.max(worst, 2);
    else if (x.cls === "cur" && evidenceOf(d) < d.cur0) worst = Math.max(worst, 2);
  }
  return (["clean", "recoverable", "ambiguous", "unrecoverable"] as const)[worst];
}

// ---------------------------------------------------------------------------------------------------------------------
interface Target { page: DPage; line: DLine }
const linesOf = (d: Draft): Target[] => d.pages.flatMap((page) => page.lines.map((line) => ({ page, line })));
const keyOf = (line: DLine) => (line.tags.length === 1 ? line.tags[0].key : undefined);
const damagedKeys = (d: Draft) => new Set(d.damage.flatMap((x) => (x.key ? [x.key] : [])));
const numericTargets = (d: Draft) => {
  const done = damagedKeys(d);
  return linesOf(d).filter(({ line }) => keyOf(line) && line.tags[0].num && !done.has(keyOf(line)!));
};
function howMany(prng: Prng, sev: 1 | 2, n: number): number {
  return Math.min(n, sev === 1 ? prng.int(1, 2) : Math.max(3, Math.round((n * prng.int(10, 20)) / 100)));
}
const sample = <T>(prng: Prng, items: T[], count: number) => prng.shuffle(items).slice(0, count);
const fontOf = (line: DLine) => line.height / 1.06;

/** Replaces a line's text keeping its right edge (numeric cells) or its left edge. */
function retext(line: DLine, text: string, keepRight: boolean): void {
  const right = line.x + line.width;
  line.text = text;
  line.width = Math.max(6, Math.round(textWidth(text, fontOf(line))));
  if (keepRight) line.x = right - line.width;
}

function commit(d: Draft, name: H1Corruption): Draft {
  d.corruptions = [...d.corruptions, name];
  d.truth = { ...d.truth, support: judge(d) };
  return d;
}
const fresh = (d: Draft): Draft => structuredClone(d);

/** Number token of an amount text ("-1,234.56 CR" -> "1,234.56"). */
const TOKEN = /\d[\d.,' ]*\d|\d/;
function wellFormed(token: string, d: Draft): boolean {
  const esc = (s: string) => s.replace(/[.,'\s]/g, (c) => `\\${c === " " ? "s" : c}`);
  const th = d.nf.th === "" ? null : esc(d.nf.th);
  const frac = d.truth.exponent > 0 ? `(?:${esc(d.nf.dec)}\\d{${d.truth.exponent}})?` : "";
  return new RegExp(`^(?:\\d+${frac}${th ? `|\\d{1,3}(?:${th}\\d{3})+${frac}` : ""})$`).test(token);
}

// ---------------------------------------------------------------------------------------------------------------------
const LETTER: Record<string, string> = { "0": "O", "1": "l", "5": "S", "8": "B", "2": "Z", "6": "G" };
const DIGIT: Record<string, string> = { "0": "8", "8": "0", "5": "6", "6": "5", "1": "7", "3": "8" };

export const charConfusion: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const targets = sample(prng, numericTargets(d), howMany(prng, severity, numericTargets(d).length));
  let changed = false;
  for (const { line } of targets) {
    const letter = prng.chance(0.6);
    const map = letter ? LETTER : DIGIT;
    const spots = [...line.text].flatMap((ch, i) => (ch in map ? [i] : []));
    if (spots.length === 0) continue;
    const at = prng.pick(spots);
    retext(line, line.text.slice(0, at) + map[line.text[at]] + line.text.slice(at + 1), true);
    d.damage.push({ cls: "num", key: keyOf(line), selfId: letter, lost: !letter });
    changed = true;
  }
  return changed ? commit(d, "char_confusion") : draft;
};

export const decimalSeparator: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const exp = d.truth.exponent;
  if (exp === 0) return draft;
  const pool = numericTargets(d).filter(({ line }) => new RegExp(`[.,]\\d{${exp}}(?!\\d)`).test(line.text));
  let changed = false;
  for (const { line } of sample(prng, pool, howMany(prng, severity, pool.length))) {
    const at = line.text.search(new RegExp(`[.,]\\d{${exp}}(?!\\d)(?!.*[.,]\\d{${exp}}(?!\\d))`));
    if (at < 0) continue;
    const variant = prng.pick(["swap", "drop", "blank"] as const);
    const sep = line.text[at];
    const text = line.text.slice(0, at) + (variant === "swap" ? (sep === "." ? "," : ".") : variant === "blank" ? " " : "") + line.text.slice(at + 1);
    retext(line, text, true);
    const ok = wellFormed(TOKEN.exec(text)![0], d);
    d.damage.push({ cls: "num", key: keyOf(line), selfId: !ok, lost: ok });
    changed = true;
  }
  return changed ? commit(d, "decimal_separator") : draft;
};

export const thousandsSeparator: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const { th, dec } = d.nf;
  if (th === "") return draft;
  const pool = numericTargets(d).filter(({ line }) => new RegExp(`\\d${th === " " ? " " : `\\${th}`}\\d{3}`).test(line.text));
  let changed = false;
  for (const { line } of sample(prng, pool, howMany(prng, severity, pool.length))) {
    const at = line.text.indexOf(th, line.text.search(/\d/));
    if (at < 0) continue;
    const variant = prng.pick(["swap", "drop", "blank"] as const);
    const swapTo = th === "." ? "," : dec === "." || dec === "" ? "." : ",";
    const text = line.text.slice(0, at) + (variant === "swap" ? swapTo : variant === "blank" ? " " : "") + line.text.slice(at + 1);
    retext(line, text, true);
    changed = true;
    // Dropping or blanking the separator leaves the value readable; a swapped one is malformed (or, with no decimals, a decimal point).
    if (variant === "swap") d.damage.push({ cls: "num", key: keyOf(line), selfId: d.truth.exponent > 0, lost: d.truth.exponent === 0 });
  }
  return changed ? commit(d, "thousands_separator") : draft;
};

const MARK = /US\$|NT\$|CHF ?|KD |[$€£¥￥円元]|\b(?:USD|EUR|GBP|JPY|CNY|TWD|KWD)\b/;
export const currencySymbol: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  if (d.cur0 === 0) return draft;
  const pool = linesOf(d).filter(({ line }) => MARK.test(line.text));
  let changed = false;
  for (const { line } of sample(prng, pool, severity === 1 ? Math.min(pool.length, prng.int(1, 2)) : Math.max(1, Math.round(pool.length * 0.6)))) {
    const mark = MARK.exec(line.text)![0];
    const misread: Record<string, string> = { "$": "S", "€": "E", "£": "E", "¥": "Y", "￥": "Y", "円": "H", USD: "U5D", EUR: "FUR", GBP: "G8P", JPY: "JFY", CNY: "CNV", TWD: "TW0", KWD: "KW0" };
    const to = prng.chance(0.5) && misread[mark.trim()] !== undefined ? misread[mark.trim()] : "";
    retext(line, line.text.replace(mark, to).trim(), line.tags[0].num === true);
    d.damage.push({ cls: "cur", selfId: false, lost: false });
    changed = true;
  }
  return changed ? commit(d, "currency_symbol") : draft;
};

export const negativeFormat: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const pool = numericTargets(d).filter(({ line }) => /^[-−]/.test(line.text) || /(?:\sCR|-)$/.test(line.text));
  let changed = false;
  for (const { line } of sample(prng, pool, howMany(prng, severity, pool.length))) {
    const t = line.text;
    const lead = /^[-−]/.test(t);
    const bare = lead ? t.slice(1) : t.replace(/(?:\sCR|-)$/, "");
    const variant = prng.pick(lead ? (["trailing", "paren", "drop", "tilde"] as const) : (["drop"] as const));
    if (variant === "trailing") retext(line, `${bare}-`, true);
    else if (variant === "paren") retext(line, `(${bare})`, true);
    else if (variant === "tilde") { retext(line, `${prng.pick(["~", "—"])}${bare}`, true); d.damage.push({ cls: "num", key: keyOf(line), selfId: true, lost: false }); }
    else { retext(line, bare, true); d.damage.push({ cls: "num", key: keyOf(line), selfId: false, lost: true }); }
    changed = true;
  }
  return changed ? commit(d, "negative_format") : draft;
};

export const dateSeparator: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const pool = linesOf(d).filter(({ line }) => line.tags.length === 1 && (line.tags[0].role === "date" || line.tags[0].role === "pdate") && /\d[/.-]\d/.test(line.text));
  let changed = false;
  for (const { line } of sample(prng, pool, howMany(prng, severity, pool.length))) {
    const spots = [...line.text].flatMap((ch, i) => (/[/.-]/.test(ch) && /\d/.test(line.text[i - 1] ?? "") && /\d/.test(line.text[i + 1] ?? "") ? [i] : []));
    const at = prng.pick(spots);
    retext(line, line.text.slice(0, at) + prng.pick(["1", "l", "I", ".", ""]) + line.text.slice(at + 1), false);
    d.damage.push({ cls: "date", selfId: false, lost: false });
    changed = true;
  }
  return changed ? commit(d, "date_separator") : draft;
};

export const columnShift: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const pool = numericTargets(d).filter(({ line }) => line.tags[0].role !== "opening" && line.tags[0].role !== "closing");
  let changed = false;
  for (const { page, line } of sample(prng, pool, howMany(prng, severity, pool.length))) {
    const role = line.tags[0].role;
    let lost = false;
    if (page.width <= 1100) line.y += prng.pick([-1, 1]) * Math.round(line.height * (page.width < 700 ? 0.8 : 2));
    else {
      const swap = (role === "debit" || role === "credit") && prng.chance(0.5);
      lost = swap;
      const dx = swap ? (role === "debit" ? 1 : -1) * 238 : prng.pick([-1, 1]) * prng.int(100, 150);
      line.x += line.x + line.width + dx > page.width - 40 ? -Math.abs(dx) : dx;
    }
    line.x = Math.min(Math.max(0, line.x), page.width - line.width);
    d.damage.push({ cls: "num", key: keyOf(line), selfId: false, lost });
    changed = true;
  }
  return changed ? commit(d, "column_shift") : draft;
};

export const mergedCells: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const pairs: Array<{ page: DPage; a: DLine; b: DLine }> = [];
  for (const page of d.pages) {
    const sorted = page.lines.filter((l) => l.tags.length === 1 && l.tags[0].role !== "furniture" && l.tags[0].role !== "header").sort((p, q) => p.y - q.y);
    const rows: DLine[][] = [];
    for (const line of sorted) {
      const row = rows[rows.length - 1];
      if (row && line.y - row[0].y < line.height * 0.4) row.push(line);
      else rows.push([line]);
    }
    for (const row of rows) {
      row.sort((p, q) => p.x - q.x);
      for (let i = 0; i + 1 < row.length; i++) {
        const [a, b] = [row[i], row[i + 1]];
        if (b.x >= a.x + a.width && b.x - a.x - a.width < 350 && (keyOf(a) || keyOf(b) || a.tags[0].role === "date")) pairs.push({ page, a, b });
      }
    }
  }
  const chosen = sample(prng, pairs, howMany(prng, severity, pairs.length));
  const used = new Set<DLine>();
  let changed = false;
  for (const { page, a, b } of chosen) {
    if (used.has(a) || used.has(b)) continue;
    used.add(a).add(b);
    const right = b.x + b.width;
    const top = Math.min(a.y, b.y);
    const merged: DLine = { text: `${a.text} ${b.text}`, x: a.x, y: top, width: right - a.x, height: Math.max(a.y + a.height, b.y + b.height) - top, confidence: Math.min(a.confidence, b.confidence), tags: [...a.tags, ...b.tags] };
    page.lines.splice(page.lines.indexOf(a), 1, merged);
    page.lines.splice(page.lines.indexOf(b), 1);
    // Two numeric cells in one token stream lose their column; a numeric cell next to a label or description stays separable.
    if (keyOf(a) && keyOf(b)) for (const t of [a.tags[0], b.tags[0]]) d.damage.push({ cls: "num", key: t.key, selfId: false, lost: false });
    else d.damage.push({ cls: "struct", selfId: true, lost: false });
    changed = true;
  }
  return changed ? commit(d, "merged_cells") : draft;
};

export const splitCell: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const numeric = numericTargets(d).filter(({ line }) => /[.,]\d+$|\d[,.' ]\d{3}/.test(line.text));
  const words = linesOf(d).filter(({ line }) => line.tags.length === 1 && line.tags[0].role === "desc" && line.text.includes(" "));
  const wanted = howMany(prng, severity, numeric.length + words.length);
  let changed = false;
  for (let n = 0; n < wanted; n++) {
    const useNumeric = numeric.length > 0 && (words.length === 0 || prng.chance(0.6));
    const pick = (useNumeric ? numeric : words).splice(prng.int(0, (useNumeric ? numeric : words).length - 1), 1)[0];
    if (!pick) continue;
    const { page, line } = pick;
    let at: number;
    if (useNumeric) {
      const match = /[.,](\d+)$/.exec(line.text) ?? /[,.' ]\d{3}(?!\d)/.exec(line.text);
      at = match ? match.index : -1;
    } else at = line.text.indexOf(" ", Math.floor(line.text.length / 3));
    if (at <= 0) continue;
    const [left, right] = [line.text.slice(0, at), line.text.slice(at).trimStart()];
    const wLeft = Math.round((line.width * left.length) / line.text.length);
    const gap = useNumeric ? 3 : 12;
    const a: DLine = { ...line, text: left, width: wLeft };
    const b: DLine = { ...line, text: right, x: line.x + wLeft + gap, width: Math.max(6, line.width - wLeft - gap), tags: [...line.tags] };
    page.lines.splice(page.lines.indexOf(line), 1, a, b);
    d.damage.push(useNumeric ? { cls: "num", key: keyOf(line), selfId: true, lost: false } : { cls: "struct", selfId: true, lost: false });
    changed = true;
  }
  return changed ? commit(d, "split_cell") : draft;
};

export const droppedLine: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const done = damagedKeys(d);
  const pool = linesOf(d).filter(({ line }) => {
    const [t] = line.tags;
    return line.tags.length === 1 && !(t.key && done.has(t.key)) && (t.key !== undefined || t.role === "date" || t.role === "desc" || t.role === "label");
  });
  const chosen = sample(prng, pool, howMany(prng, severity, pool.length));
  for (const { page, line } of chosen) {
    const [t] = line.tags;
    page.lines.splice(page.lines.indexOf(line), 1);
    if (t.key) d.damage.push({ cls: "num", key: t.key, selfId: true, lost: true });
    else if (t.role === "label") d.damage.push({ cls: "text", selfId: true, lost: false });
    else d.damage.push({ cls: t.role === "date" ? "date" : "text", selfId: true, lost: true });
  }
  return chosen.length > 0 ? commit(d, "dropped_line") : draft;
};

export const lowConfidence: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const all = linesOf(d);
  if (all.length === 0) return draft;
  const coarse = d.engine === "apple-vision";
  const lower = (line: DLine) => { line.confidence = coarse ? prng.pick([0.5, 0.3]) : Math.round((0.35 + prng.next() * 0.3) * 1000) / 1000; };
  if (severity === 1) {
    const numeric = numericTargets(d);
    for (const { line } of sample(prng, numeric.length > 0 ? numeric : all, prng.int(1, 2))) lower(line);
  } else for (const { line } of all) if (coarse ? prng.chance(0.7) : true) line.confidence = coarse ? prng.pick([0.5, 0.3]) : Math.round(line.confidence * (0.55 + prng.next() * 0.3) * 1000) / 1000;
  return commit(d, "low_confidence");
};

export const skew: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const degrees = (severity === 1 ? 0.6 + prng.next() * 0.8 : 1.8 + prng.next() * 1.4) * (prng.chance(0.5) ? 1 : -1);
  const [sin, cos] = [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180)];
  for (const page of d.pages) {
    const [cx, cy] = [page.width / 2, page.height / 2];
    for (const line of page.lines) {
      const [mx, my] = [line.x + line.width / 2 - cx, line.y + line.height / 2 - cy];
      line.x = Math.round(Math.min(Math.max(0, cx + mx * cos - my * sin - line.width / 2), page.width - line.width));
      line.y = Math.round(Math.min(Math.max(0, cy + mx * sin + my * cos - line.height / 2), page.height - line.height));
    }
  }
  return commit(d, "skew");
};

const NOISE = ["SCANNED COPY", "DRAFT", "Customer copy", "Page 2 of 3", "www.example-bank.test", "Hotline 0800 118 580", "Ref 4455 0185 8810", "Printed 08.12.2026 10:41", "Powered by ScanMate"];
export const noiseLines: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const texts = prng.shuffle(NOISE);
  let changed = false;
  for (const page of d.pages) {
    const content = page.lines.filter((l) => l.y < page.height * 0.9);
    const top = Math.max(0, ...content.map((l) => l.y + l.height)) + 50;
    const bottom = page.height * 0.92;
    const rows = Math.floor((bottom - top) / 60);
    if (rows < 1) continue;
    const count = Math.min(rows * (severity === 1 ? 1 : 2), severity === 1 ? 2 : prng.int(6, 8));
    for (let k = 0; k < count; k++) {
      const text = texts[k % texts.length];
      const font = k === 0 && severity === 1 ? 56 : 28;
      const width = Math.round(textWidth(text, font));
      const x = Math.round((severity === 2 && k % 2 === 1 ? page.width / 2 : 40) + prng.int(0, 40));
      if (x + width > page.width - 10) continue;
      page.lines.push({ text, x, y: Math.round(top + (k >> (severity === 2 ? 1 : 0)) * 60), width, height: Math.round(font * 1.06), confidence: d.engine === "apple-vision" ? 0.5 : 0.93, tags: [{ role: "furniture" }] });
      changed = true;
    }
  }
  return changed ? commit(d, "noise_lines") : draft;
};

export const duplicateRow: Corruptor = (draft, prng, { severity }) => {
  const d = fresh(draft);
  const wanted = severity === 1 ? 1 : 2;
  let changed = false;
  for (let n = 0; n < wanted; n++) {
    const candidates = d.pages.flatMap((page) => [...new Set(page.lines.flatMap((l) => l.tags.filter((t) => t.table && t.row !== undefined).map((t) => t.row!)))].map((row) => ({ page, row })));
    if (candidates.length === 0) break;
    const { page, row } = prng.pick(candidates);
    const mine = page.lines.filter((l) => l.tags.some((t) => t.table && t.row === row));
    const top = Math.min(...mine.map((l) => l.y));
    const bottom = Math.max(...mine.map((l) => l.y + l.height));
    const next = page.lines.filter((l) => l.y > bottom - 4 && l.tags.some((t) => t.table && t.row !== undefined && t.row !== row));
    const pitch = next.length > 0 ? Math.min(...next.map((l) => l.y)) - top : bottom - top + 10;
    const floor = Math.min(page.height - 120, ...page.lines.filter((l) => l.y > page.height * 0.9).map((l) => l.y - 20));
    const below = page.lines.filter((l) => l.y > bottom - 4 && l.y < page.height * 0.9 && !mine.includes(l) && l.tags.every((t) => t.role !== "furniture"));
    if (Math.max(bottom, ...below.map((l) => l.y + l.height)) + pitch > floor) continue;
    for (const l of below) l.y += pitch;
    page.lines.push(...mine.map((l) => ({ ...l, y: l.y + pitch, tags: l.tags.map((t) => ({ ...t })) })));
    d.damage.push({ cls: "dup", key: mine.flatMap((l) => l.tags).find((t) => t.key && t.num)?.key, selfId: false, lost: false });
    changed = true;
  }
  return changed ? commit(d, "duplicate_row") : draft;
};

export const CORRUPTORS: Record<H1Corruption, Corruptor> = {
  char_confusion: charConfusion, decimal_separator: decimalSeparator, thousands_separator: thousandsSeparator, currency_symbol: currencySymbol,
  negative_format: negativeFormat, date_separator: dateSeparator, column_shift: columnShift, merged_cells: mergedCells, split_cell: splitCell,
  dropped_line: droppedLine, low_confidence: lowConfidence, skew, noise_lines: noiseLines, duplicate_row: duplicateRow,
};
