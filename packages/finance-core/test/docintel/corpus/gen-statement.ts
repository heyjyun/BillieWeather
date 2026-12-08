// Bank and card statement generators. Geometry follows real PP-OCR output on A4 scans (1654x2338 px, text ~35 px high,
// rows ~46 px apart, right-aligned numeric columns sharing one right edge).
import { CJK_LANGS, KUWAIT, LOCALES, VOCAB, addDays, biasedDigits, daysInMonth, fmtDate, fmtNum, genAmount, label, money, type DateFmt, type Locale } from "./locale";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, textWidth, type DPage, type Draft, type Tag } from "./render";
import type { H1Transaction, H1Truth } from "./types";

export type Col = "date" | "pdate" | "desc" | "debit" | "credit" | "amount" | "balance";
export interface StmtSpec {
  family: string;
  langs: readonly string[];
  colSets: readonly (readonly Col[])[];
  header: boolean;
  /** Print opening and closing balance lines (otherwise the truth has null for both). */
  openClose: boolean;
  rows: [number, number];
  /** Table lines per page: a statement longer than this becomes multi-page. */
  pageLines?: [number, number];
  /** Let a wrapped description run across a page break. */
  cross?: boolean;
  /** Probability a row wraps to 2-3 lines. */
  wrap: number;
  side?: "left" | "right";
  kwd?: boolean;
}

export const A4 = { width: 1654, height: 2338 };
const FONT = 34;
const PITCH = 46;

/** Greedy wrap by pixel width; text without spaces (CJK) breaks between characters. */
export function wrapPx(text: string, font: number, maxPx: number): string[] {
  const tokens = text.includes(" ") ? text.split(" ") : Array.from(text);
  const glue = text.includes(" ") ? " " : "";
  const lines: string[] = [];
  let current = "";
  for (const token of tokens) {
    const candidate = current === "" ? token : current + glue + token;
    if (current !== "" && textWidth(candidate, font) > maxPx) {
      lines.push(current);
      current = token;
    } else current = candidate;
  }
  if (current !== "") lines.push(current);
  return lines;
}

export function refPhrase(prng: Prng, lang: string): string {
  return `${prng.pick(VOCAB[lang].ref)} ${biasedDigits(prng, prng.int(8, 10))}`;
}

/** Description lines for a row: grown with reference text until it needs `wanted` lines. */
function describe(prng: Prng, lang: string, base: string, wanted: number, maxPx: number): string[] {
  let text = base;
  while (wanted > 1 && textWidth(text, FONT) < (wanted - 1) * maxPx + maxPx * 0.55) text += ` ${refPhrase(prng, lang)}`;
  return wrapPx(text, FONT, maxPx);
}

const maskedAccount = (prng: Prng) => `****${biasedDigits(prng, 4)}`;
const pageLabel = (lang: string, page: number, total: number) =>
  lang === "zh-Hans" ? `第${page}页 共${total}页` : lang === "zh-Hant" ? `第${page}頁 共${total}頁` : lang === "ja" ? `${page}/${total} ページ` : `${VOCAB[lang].page} ${page}/${total}`;
const colon = (lang: string) => (CJK_LANGS.includes(lang) ? "：" : ": ");

function makeDates(prng: Prng, count: number, month: number): string[] {
  const days = Array.from({ length: count }, () => prng.int(1, daysInMonth(2026, month))).sort((a, b) => a - b);
  return days.map((day) => `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
}

export function currencyOptions(loc: Locale): string[] | undefined {
  return { CNY: ["CNY", "JPY"], TWD: ["TWD", "CNY"], JPY: ["JPY", "CNY"] }[loc.currency];
}

interface Row { date: string; post: string | null; desc: string; amount: number; lines: string[] }

export function buildStatement(prng: Prng, ordinal: number, spec: StmtSpec): Draft {
  const lang = spec.langs[ordinal % spec.langs.length];
  const loc = spec.kwd ? KUWAIT : prng.pick(LOCALES[lang]);
  const V = VOCAB[loc.lang];
  const cols = prng.pick(spec.colSets);
  const hasBal = cols.includes("balance");
  const split = cols.includes("debit");
  const { exp } = loc;
  const unit = 10 ** exp;
  const cjk = CJK_LANGS.includes(lang);
  const curMode = cjk && prng.chance(0.4) ? "none" : prng.chance(0.65) ? "line" : "symbol";
  const dateFmt: DateFmt = prng.chance(0.3) ? loc.yearless : prng.pick(loc.dates);
  const yearless = dateFmt === loc.yearless;
  const periodFmt: DateFmt = yearless ? loc.dates[0] : dateFmt;
  const month = prng.int(1, 11);
  const periodStart = `2026-${String(month).padStart(2, "0")}-01`;
  const periodEnd = addDays(periodStart, daysInMonth(2026, month) - 1);
  const printPeriod = yearless || prng.chance(0.85);
  const minus = prng.chance(0.15) ? "−" : "-";
  const plus = prng.chance(0.3);

  // Transactions: arithmetic is exact by construction (opening + sum = closing, each balance = previous + amount).
  const count = prng.int(...spec.rows);
  const dates = makeDates(prng, count, month);
  const bigIndex = prng.int(0, count - 1);
  const smallIndex = (bigIndex + 1 + prng.int(0, count - 2)) % count;
  const amounts = dates.map((_, i) => {
    const credit = prng.chance(0.22);
    let value = genAmount(prng, exp, credit ? 2 : 1);
    if (i === bigIndex) value = Math.max(value, 1000 * unit + prng.int(0, 50 * unit));
    if (i === smallIndex && exp > 0) value = prng.int(Math.max(1, unit / 20), unit - 1);
    return credit ? value : -value;
  });
  let low = 0;
  amounts.reduce((sum, a) => { low = Math.min(low, sum + a); return sum + a; }, 0);
  const opening = -low + prng.int(200 * unit, 8000 * unit);
  const balances = amounts.map((_, i) => opening + amounts.slice(0, i + 1).reduce((s, a) => s + a, 0));
  const closing = balances[balances.length - 1];

  // Column geometry.
  const left = spec.side === "left" ? 520 : 102;
  const right = spec.side === "right" ? 1120 : 1549;
  const numeric = cols.filter((c) => c === "debit" || c === "credit" || c === "amount" || c === "balance");
  const edge = new Map<Col, number>(numeric.map((c, i) => [c, right - (numeric.length - 1 - i) * 250]));
  const dateX = left;
  const pdateX = left + 228;
  const descX = left + (cols.includes("pdate") ? 458 : 224);
  const maxDescPx = (edge.get(numeric[0])! - 210) - descX - 20;

  const rows: Row[] = dates.map((date, i) => {
    const credit = amounts[i] > 0;
    return { date, post: cols.includes("pdate") ? (addDays(date, prng.int(0, 3)) > periodEnd ? periodEnd : addDays(date, prng.int(0, 3))) : null, desc: prng.pick(credit ? V.inn : V.out), amount: amounts[i], lines: [] };
  });

  // Pagination: pass 1 decides which page and line every row line sits on; furniture is added afterwards, when the page count is known.
  const multi = spec.pageLines !== undefined;
  const cap = multi ? prng.int(...spec.pageLines!) : 999;
  const firstHdrY = spec.openClose ? 436 : 390;
  const rowY0 = [firstHdrY + (spec.header ? 52 : 0), 302 - (spec.header ? 0 : 52)];
  const pages: DPage[] = [{ ...A4, lines: [] }];
  let used = 0;
  const lineY = (page: number, slot: number) => rowY0[page === 0 ? 0 : 1] + slot * PITCH;
  const newPage = () => { pages.push({ ...A4, lines: [] }); used = 0; };
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  const numTag = (role: Tag["role"], key: string, row: number): Tag => ({ role, key, row, table: true, num: true });
  const symbolOn = curMode === "symbol";

  rows.forEach((row, i) => {
    const wanted = prng.chance(spec.wrap) ? prng.int(2, 3) : 1;
    const forced = multi && spec.cross && used === cap - 1 && wanted === 1;
    row.lines = describe(prng, lang, row.desc, forced ? 2 : wanted, maxDescPx);
    if (used >= cap || (!(spec.cross && multi) && used + row.lines.length > cap)) newPage();
    const startPage = pages.length - 1;
    row.lines.forEach((text, k) => {
      if (used >= cap) newPage();
      const page = pages.length - 1;
      const y = lineY(page, used);
      const base: Tag = { role: "desc", row: i, table: true };
      put(prng, pages[page], { text, x: descX, y, tag: base });
      if (k === 0) {
        put(prng, pages[page], { text: fmtDate(row.date, dateFmt, lang), x: dateX, y, tag: { role: "date", row: i, table: true } });
        if (row.post) put(prng, pages[page], { text: fmtDate(row.post, dateFmt, lang), x: pdateX, y, tag: { role: "pdate", row: i, table: true } });
        const abs = Math.abs(row.amount);
        const num = fmtNum(abs, exp, loc.nf);
        if (split) {
          const role = row.amount < 0 ? "debit" : "credit";
          put(prng, pages[page], { text: num, right: edge.get(role)!, y, tag: numTag(role, `a${i}`, i) });
        } else {
          const text2 = row.amount < 0 ? `${minus}${num}` : plus ? `+${num}` : num;
          put(prng, pages[page], { text: text2, right: edge.get("amount")!, y, tag: numTag("amount", `a${i}`, i) });
        }
        if (hasBal) put(prng, pages[page], { text: symbolOn ? money(balances[i], loc, "symbol") : fmtNum(balances[i], exp, loc.nf), right: edge.get("balance")!, y, tag: numTag("balance", `b${i}`, i) });
      }
      used++;
    });
    txs.push({ date: row.date, ...(row.post ? { postingDate: row.post } : {}), description: row.lines.join(" "), amountMinor: row.amount, balanceMinor: hasBal ? balances[i] : null, page: startPage + 1 });
  });

  // Closing line after the last row (two slots below it, on a new page when the page is full).
  const summaryCell = (page: DPage, text: string, y: number, key: string, role: "opening" | "closing", labelText: string) => {
    put(prng, page, { text: labelText, x: 105, y, tag: { role: "label", row: -1 } });
    put(prng, page, { text, right: 1549, y, tag: { role: role, key, num: true } });
  };
  const money1 = (v: number) => (curMode === "symbol" ? money(v, loc, "symbol") : fmtNum(v, exp, loc.nf));
  if (spec.openClose) {
    if (used + 2 > cap) newPage();
    summaryCell(pages[pages.length - 1], money1(closing), lineY(pages.length - 1, used + 1), "c", "closing", label(prng, V.closing));
    summaryCell(pages[0], money1(opening), 357, "o", "opening", label(prng, V.opening));
  }

  if (hasBal) {
    amounts.forEach((_, i) => { if (i > 0) eqs.push([`a${i}`, `b${i}`, `b${i - 1}`]); else if (spec.openClose) eqs.push(["a0", "b0", "o"]); });
    if (spec.openClose) eqs.push(["c", `b${count - 1}`]);
  } else if (spec.openClose) eqs.push(["o", "c", ...amounts.map((_, i) => `a${i}`)]);

  // Furniture, headers, side panel.
  const total = pages.length;
  const institution = prng.pick(V.institutions);
  const holder = prng.pick(V.holders);
  const title = prng.pick(V.title);
  const headerLabels: Array<[Col, string]> = cols.map((c) => [c, label(prng, c === "date" ? V.date : c === "pdate" ? V.pdate : c === "desc" ? V.desc : c === "debit" ? V.debit : c === "credit" ? V.credit : c === "amount" ? V.amount : V.balance)]);
  pages.forEach((page, p) => {
    put(prng, page, { text: institution, x: 105, y: 88, font: 40, tag: { role: "furniture" } });
    put(prng, page, { text: title, x: 102, y: 168, font: 38, tag: { role: "furniture" } });
    if (multi || prng.chance(0.5)) put(prng, page, { text: pageLabel(lang, p + 1, total), right: 1549, y: 167, tag: { role: "furniture" } });
    if (multi || prng.chance(0.3)) put(prng, page, { text: `${institution} · ${pageLabel(lang, p + 1, total)}`, x: 105, y: 2230, font: 28, tag: { role: "furniture" } });
    const hy = p === 0 ? firstHdrY : 250;
    if (spec.header) for (const [c, text] of headerLabels) {
      if (c === "date") put(prng, page, { text, x: dateX, y: hy, tag: { role: "header" } });
      else if (c === "pdate") put(prng, page, { text, x: pdateX, y: hy, tag: { role: "header" } });
      else if (c === "desc") put(prng, page, { text, x: descX, y: hy, tag: { role: "header" } });
      else put(prng, page, { text, right: edge.get(c)!, y: hy, tag: { role: "header" } });
    }
  });
  const first = pages[0];
  put(prng, first, { text: `${V.holder}${colon(lang)}${holder}`, x: 104, y: 223, tag: { role: "meta" } });
  put(prng, first, { text: `${V.account}${colon(lang)}${maskedAccount(prng)}`, x: 105, y: 269, tag: { role: "meta" } });
  if (printPeriod) put(prng, first, { text: `${V.period}${colon(lang)}${fmtDate(periodStart, periodFmt, lang)} - ${fmtDate(periodEnd, periodFmt, lang)}`, x: 105, y: 313, tag: { role: "meta" } });
  if (curMode === "line") put(prng, first, { text: `${V.currency}${colon(lang)}${loc.currency}`, right: 1549, y: 223, tag: { role: "meta" } });
  if (spec.side) {
    const [block1, block2] = V.panel;
    const x = spec.side === "left" ? 105 : 1200;
    block1.forEach((text, k) => put(prng, first, { text, x, y: 520 + k * 42, font: 30, tag: { role: "furniture" } }));
    block2.forEach((text, k) => put(prng, first, { text, x, y: 1000 + k * 42, font: 30, tag: { role: "furniture" } }));
  }

  const truth: H1Truth = {
    docType: "bank_statement", currency: curMode === "none" ? null : loc.currency, ...(curMode === "none" ? { currencyOptions: currencyOptions(loc) } : {}), exponent: exp,
    institution, support: "clean",
    statement: { openingMinor: spec.openClose ? opening : null, closingMinor: spec.openClose ? closing : null, periodStart: printPeriod ? periodStart : null, periodEnd: printPeriod ? periodEnd : null, transactions: txs },
  };
  return newDraft(prng, { family: spec.family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages, eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// Card statement: purchases positive in the printed column, payments marked "CR" or with a trailing minus, and a summary block
// (new = previous - payments + purchases + fees). Truth amounts are account-signed (purchase negative); opening/closing are
// account-signed too (owing 100.00 is -10000).
export function buildCard(prng: Prng, ordinal: number, family: string, langs: readonly string[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = prng.pick(LOCALES[lang]);
  const V = VOCAB[loc.lang];
  const { exp } = loc;
  const unit = 10 ** exp;
  const dateFmt: DateFmt = prng.chance(0.5) ? loc.yearless : prng.pick(loc.dates);
  const month = prng.int(1, 11);
  const periodStart = `2026-${String(month).padStart(2, "0")}-01`;
  const periodEnd = addDays(periodStart, daysInMonth(2026, month) - 1);
  const creditStyle = prng.pick(["CR", "minus"] as const);
  const sym = prng.chance(0.5);
  const kinds: Array<"purchase" | "payment" | "fee"> = [];
  const n = prng.int(8, 14);
  for (let i = 0; i < n; i++) kinds.push(i === 0 && prng.chance(0.7) ? "payment" : prng.chance(0.12) ? "fee" : "purchase");
  const dates = makeDates(prng, n, month);
  const rows = kinds.map((kind, i) => ({
    kind, date: dates[i],
    value: kind === "fee" ? genAmount(prng, exp, 0.1) : kind === "payment" ? genAmount(prng, exp, 2) : i === 1 ? Math.max(genAmount(prng, exp), 1000 * unit + 5 * unit) : genAmount(prng, exp),
    desc: kind === "purchase" ? prng.pick(V.out) : prng.pick(kind === "payment" ? V.card.payRows : V.card.feeRows),
  }));
  if (!rows.some((r) => r.kind === "purchase" && r.value < unit) && exp > 0) rows[rows.length - 1] = { ...rows[rows.length - 1], kind: "purchase", desc: prng.pick(V.out), value: prng.int(Math.max(1, unit / 20), unit - 1) };
  const sum = (k: string) => rows.filter((r) => r.kind === k).reduce((s, r) => s + r.value, 0);
  const [purchases, payments, fees] = [sum("purchase"), sum("payment"), sum("fee")];
  const previous = prng.int(0, 4000 * unit) + payments;
  const next = previous - payments + purchases + fees;

  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  const text = (v: number) => (sym ? money(v, loc, "symbol") : fmtNum(v, exp, loc.nf));
  const institution = prng.pick(V.institutions);
  put(prng, page, { text: institution, x: 105, y: 88, font: 40, tag: { role: "furniture" } });
  put(prng, page, { text: prng.pick(V.card.title), x: 102, y: 168, font: 38, tag: { role: "furniture" } });
  put(prng, page, { text: `${V.account}${colon(lang)}${maskedAccount(prng)}`, x: 105, y: 223, tag: { role: "meta" } });
  if (!sym) put(prng, page, { text: `${V.currency}${colon(lang)}${loc.currency}`, right: 1549, y: 223, tag: { role: "meta" } });
  put(prng, page, { text: `${V.period}${colon(lang)}${fmtDate(periodStart, loc.dates[0], lang)} - ${fmtDate(periodEnd, loc.dates[0], lang)}`, x: 105, y: 269, tag: { role: "meta" } });
  const summary: Array<[string, number, string, Tag["role"]]> = [
    [label(prng, V.card.prev), previous, "o", "opening"], [V.card.pay, payments, "sy", "summary"], [V.card.purch, purchases, "sp", "summary"], [V.card.fees, fees, "sf", "summary"], [label(prng, V.card.next), next, "c", "closing"],
  ];
  summary.forEach(([name, value, key, role], i) => {
    put(prng, page, { text: name, x: 105, y: 340 + i * PITCH, tag: { role: "label" } });
    put(prng, page, { text: text(value), right: 760, y: 340 + i * PITCH, tag: { role, key, num: true } });
  });
  const hy = 340 + 5 * PITCH + 50;
  put(prng, page, { text: label(prng, V.date), x: 102, y: hy, tag: { role: "header" } });
  put(prng, page, { text: label(prng, V.desc), x: 326, y: hy, tag: { role: "header" } });
  put(prng, page, { text: label(prng, V.amount), right: 1549, y: hy, tag: { role: "header" } });
  const txs: H1Transaction[] = [];
  rows.forEach((row, i) => {
    const y = hy + 52 + i * PITCH;
    const num = fmtNum(row.value, exp, loc.nf);
    put(prng, page, { text: fmtDate(row.date, dateFmt, lang), x: 102, y, tag: { role: "date", row: i, table: true } });
    put(prng, page, { text: row.desc, x: 326, y, tag: { role: "desc", row: i, table: true } });
    const printed = row.kind === "payment" ? (creditStyle === "CR" ? `${num} CR` : `${num}-`) : num;
    put(prng, page, { text: printed, right: 1549, y, tag: { role: "amount", key: `a${i}`, row: i, table: true, num: true } });
    txs.push({ date: row.date, description: row.desc, amountMinor: row.kind === "payment" ? row.value : -row.value, balanceMinor: null, page: 1 });
  });
  eqs.push(["o", "sy", "sp", "sf", "c"]);
  for (const [kind, key] of [["purchase", "sp"], ["payment", "sy"], ["fee", "sf"]] as const) {
    const keys = rows.flatMap((r, i) => (r.kind === kind ? [`a${i}`] : []));
    if (keys.length > 0) eqs.push([key, ...keys]);
  }
  const truth: H1Truth = {
    docType: "card_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: -previous, closingMinor: -next, periodStart, periodEnd, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
