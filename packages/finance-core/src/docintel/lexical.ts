// Candidate readings of one recognized token as an amount or a date.
//
// OCR engines confuse a small, well-known set of glyphs inside numbers (O/0, I/l/1, S/5, B/8, Z/2,
// G/6), lose or swap separators, and misread currency signs and minus signs. Instead of "fixing"
// the text, this module lists every plausible reading with what was changed and how far it is from
// the recognized text (`cost`). It decides nothing: the constraint solvers pick a non-literal
// reading only when the document's arithmetic proves it, and report every edit.
import { conventionDate } from "./conventions";
import { parseAmount, type DecimalSeparator } from "../universal/amount";
import { KNOWN_CURRENCIES } from "../universal/currency";
import { parseDate, yearlessShape, type DateOrder } from "../universal/dates";

export interface AmountReading {
  /** Signed as printed (a debit column's sign is applied by the caller). */
  minor: number;
  /** 0 = the recognized text says exactly this. */
  cost: number;
  edits: string[];
  currencyHint: string | null;
  explicitSign: "negative" | "positive" | null;
  /** A CR/DR marker fixed the direction. */
  absolute: boolean;
}

export interface AmountContext {
  /** The document's decimal mark when known; null tries both. */
  decimal: DecimalSeparator | null;
  exponent: number;
}

/** Letters engines return for digits, inside a token that is otherwise a number. */
const DIGIT_FOR: Record<string, string> = {
  O: "0", o: "0", Q: "0", D: "0", I: "1", l: "1", "|": "1", "!": "1", i: "1", S: "5", s: "5", B: "8", Z: "2", z: "2", G: "6", b: "6", g: "9", q: "9",
};
const CONFUSABLE = /[OoQDIl|!iSsBZzGbgq]/;
/** A currency sign read as a letter in front of the digits. */
const SIGN_FOR: Record<string, string> = { S: "$", E: "€", Y: "¥" };
const MAX_READINGS = 8;

interface Variant { text: string; cost: number; edits: string[] }

/** Splits "USD 1O.50 CR" into what surrounds the digits and the digits themselves. */
function core(text: string): { before: string; body: string; after: string } | null {
  const match = /^(\(?\s*[-+]?\s*(?:[A-Z]{3}\s+|US\$|HK\$|NT\$|CA\$|[$€£¥₩₹])?\s*[-+]?\s*)(.*?)(\s*(?:CR|DR|Cr|Dr|cr|dr)?\.?\s*(?:[€£¥₩₹円元원]|\s[A-Z]{3})?\s*[-+]?\s*\)?)$/su.exec(text);
  if (!match) return null;
  const code = /[A-Z]{3}/.exec(match[1]);
  if (code && !KNOWN_CURRENCIES.has(code[0])) return { before: "", body: text, after: "" };
  return { before: match[1], body: match[2], after: match[3] };
}

function variants(raw: string): Variant[] {
  const found = new Map<string, Variant>();
  const add = (text: string, cost: number, edits: string[]) => {
    const known = found.get(text);
    if (!known || known.cost > cost) found.set(text, { text, cost, edits });
  };
  const base = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  add(base, 0, []);
  // A minus read as a tilde, a long dash or an underscore.
  const dashed = base.replace(/^[~—_]\s*(?=[\d($€£¥])/, "-").replace(/(?<=[\d)])\s*[~—_]$/, "-");
  if (dashed !== base) add(dashed, 1, ["dash->minus"]);
  for (const start of [...found.values()]) {
    // A currency sign read as a letter ("S12.50"): the letter may also be a digit, so both readings are kept.
    const sign = /^([-+(]?\s*)([SEY])(?=\s?\d)/.exec(start.text);
    if (sign) add(start.text.replace(sign[0], `${sign[1]}${SIGN_FOR[sign[2]]}`), start.cost + 1, [...start.edits, `${sign[2]}->${SIGN_FOR[sign[2]]}`]);
    // The same after the number ("60.706,35 E").
    const trailing = /(?<=\d\)?)\s?([SEY])$/.exec(start.text);
    if (trailing) add(`${start.text.slice(0, trailing.index)} ${SIGN_FOR[trailing[1]]}`, start.cost + 1, [...start.edits, `${trailing[1]}->${SIGN_FOR[trailing[1]]}`]);
  }
  for (const start of [...found.values()]) {
    const parts = core(start.text);
    if (!parts || !CONFUSABLE.test(parts.body)) continue;
    const body = parts.body;
    const digits = (body.match(/\d/g) ?? []).length;
    const letters = [...body].filter((char) => DIGIT_FOR[char] !== undefined);
    // Only a token that is a number apart from a few look-alike letters: "1O.5l", never "Solo" or "ID".
    if (digits === 0 || letters.length > digits || !/^[\dOoQDIl|!iSsBZzGbgq.,' ’]+$/.test(body)) continue;
    const folded = [...body].map((char) => DIGIT_FOR[char] ?? char).join("");
    add(`${parts.before}${folded}${parts.after}`, start.cost + letters.length, [...start.edits, ...letters.map((char) => `${char}->${DIGIT_FOR[char]}`)]);
  }
  return [...found.values()];
}

/** Readings of the bare number text under one decimal mark, including separator repairs. */
function numberForms(text: string, decimal: DecimalSeparator, exponent: number): Variant[] {
  const forms: Variant[] = [{ text, cost: 0, edits: [] }];
  const parts = core(text);
  if (!parts) return forms;
  const { before, body, after } = parts;
  const rebuilt = (value: string) => `${before}${value}${after}`;
  const compact = body.replace(/ /g, "");
  // "12 .50", "1,234 .56": a blank the engine put next to a separator.
  if (compact !== body && /[.,'] | [.,']/.test(body)) forms.push({ text: rebuilt(compact), cost: 1, edits: ["space_removed"] });
  if (exponent > 0) {
    // "12 50" / "1250" where every other amount has decimals: the decimal mark was lost.
    const bare = /^\d+ \d+$/.test(body) ? compact : /^\d+$/.test(body) ? body : null;
    if (bare && bare.length > exponent) {
      forms.push({ text: rebuilt(`${bare.slice(0, -exponent)}${decimal}${bare.slice(-exponent)}`), cost: 2, edits: ["decimal_restored"] });
    }
    // Several separators that do not form a number ("1.234.56", "1,234,56", "1 234.56" in a comma document):
    // the last one followed by exactly the currency's decimals is the decimal mark.
    const tail = new RegExp(`^(\\d[\\d.,' ]*)[.,' ](\\d{${exponent}})$`).exec(body);
    if (tail && /[.,' ]/.test(tail[1])) {
      const whole = tail[1].replace(/[.,' ]/g, "");
      if (whole !== "") forms.push({ text: rebuilt(`${whole}${decimal}${tail[2]}`), cost: 2, edits: ["separators_normalized"] });
    } else if (tail) {
      // One separator of the other kind ("12,50" in a point document).
      forms.push({ text: rebuilt(`${tail[1]}${decimal}${tail[2]}`), cost: 2, edits: ["decimal_mark_swapped"] });
    }
  } else if (/^\d{1,3}(?:[.,' ]\d{3})+$/.test(body)) {
    // No minor unit (JPY, KRW): every separator groups thousands.
    forms.push({ text: rebuilt(body.replace(/[.,' ]/g, "")), cost: 0, edits: [] });
  }
  return forms;
}

/**
 * Every plausible reading of `raw` as an amount, cheapest first; the first one with cost 0 (if any)
 * is the literal reading. Empty when the text is not an amount under any reading.
 */
export function amountReadings(printed: string, context: AmountContext): AmountReading[] {
  // Asterisks before a figure are protective fill ("****351.76" in a passbook or on a cheque), not part of it.
  const raw = printed.replace(/^\s*\*{2,}\s?(?=[-+(−]?\d)/, "");
  if (raw.length > 32 || !/[\dOoQDIlSBZG]/.test(raw)) return [];
  const best = new Map<number, AmountReading>();
  const decimals: Array<[DecimalSeparator, number]> = context.decimal ? [[context.decimal, 0]] : [[".", 0], [",", 0]];
  for (const variant of variants(raw)) {
    for (const [decimal, extra] of decimals) {
      for (const form of numberForms(variant.text, decimal, context.exponent)) {
        const parsed = parseAmount(form.text, decimal, context.exponent);
        if (!parsed.ok) continue;
        const cost = variant.cost + form.cost + extra;
        const known = best.get(parsed.value.minor);
        if (known && known.cost <= cost) continue;
        best.set(parsed.value.minor, {
          minor: parsed.value.minor, cost, edits: [...variant.edits, ...form.edits], currencyHint: parsed.value.currencyHint,
          explicitSign: parsed.value.explicitSign, absolute: parsed.value.absolute,
        });
      }
    }
  }
  return [...best.values()].sort((a, b) => a.cost - b.cost || Math.abs(a.minor) - Math.abs(b.minor)).slice(0, MAX_READINGS);
}

/**
 * H5: the readings of a segment as an amount, with what other engines read in its place added as candidates. An
 * alternate enters only with its literal reading (an engine's text is not repaired on another engine's behalf), costs
 * more than the primary text, and carries the engine's name in its edits, so that a value chosen from it is always
 * reported as differing from the primary reading.
 */
export function segmentAmountReadings(segment: { text: string; alternates?: ReadonlyArray<{ engine: string; text: string }> }, context: AmountContext): AmountReading[] {
  const own = amountReadings(segment.text, context);
  if (!segment.alternates || segment.alternates.length === 0) return own;
  const out = [...own];
  for (const alternate of segment.alternates) {
    const literal = amountReadings(alternate.text, context).find((reading) => reading.cost === 0);
    if (!literal || out.some((known) => known.minor === literal.minor)) continue;
    out.push({ ...literal, cost: 1, edits: [`engine_alternate:${alternate.engine}`] });
  }
  return out.sort((a, b) => a.cost - b.cost).slice(0, MAX_READINGS + 2);
}

export interface DateReading {
  /** Full ISO date, or null for a day and month printed without a year. */
  iso: string | null;
  /** Day and month of a yearless date; `a`/`b` when their order is not proven. */
  partial: { kind: "exact"; month: number; day: number } | { kind: "pair"; a: number; b: number } | null;
  cost: number;
  edits: string[];
  /** The day/month order is not proven by this value (both orders are valid dates). */
  orderAmbiguous: boolean;
  /** H4: the calendar convention the token was converted from (Japanese era, Minguo, Buddhist era…), with its detail. */
  convention?: { name: string; detail: string };
}

const MONTH_WORD = /\p{L}{3,}/u;

function dateVariants(raw: string): Variant[] {
  const found = new Map<string, Variant>();
  const add = (text: string, cost: number, edits: string[]) => {
    const known = found.get(text);
    if (!known || known.cost > cost) found.set(text, { text, cost, edits });
  };
  const base = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  add(base, 0, []);
  if (!MONTH_WORD.test(base.replace(/[OoIlSBZ]/g, ""))) {
    // A separator read as a letter or bar ("03l04l2026"), then look-alike letters inside the digits.
    const barred = base.replace(/(?<=\d)[lI|](?=\d)/g, "/");
    if (barred !== base && /^\d{1,4}\/\d{1,2}\/\d{1,4}$/.test(barred)) add(barred, 1, ["l->/"]);
    const letters = [...base].filter((char) => /[OoIlSBZ]/.test(char));
    if (letters.length > 0 && letters.length <= 2 && /\d/.test(base)) {
      add([...base].map((char) => (/[OoIlSBZ]/.test(char) ? DIGIT_FOR[char] : char)).join(""), letters.length, letters.map((char) => `${char}->${DIGIT_FOR[char]}`));
    }
  }
  for (const start of [...found.values()]) {
    const text = start.text;
    // Separators read as other punctuation, or with blanks around them.
    const tidy = text.replace(/\s*([-/.,;:])\s*/g, "$1").replace(/(?<=\d)[,;:](?=\d)/g, ".");
    if (tidy !== text) add(tidy, start.cost + 1, [...start.edits, "separator_normalized"]);
    // "/" read as "1": dd1mm1yyyy or yyyy1mm1dd.
    let match = /^(\d{2})1(\d{2})1(\d{4})$/.exec(text);
    if (match) add(`${match[1]}/${match[2]}/${match[3]}`, start.cost + 2, [...start.edits, "1->/"]);
    match = /^(\d{4})1(\d{2})1(\d{2})$/.exec(text);
    if (match) add(`${match[1]}-${match[2]}-${match[3]}`, start.cost + 2, [...start.edits, "1->/"]);
    // Separators lost: ddmmyyyy (yyyymmdd is read by parseDate itself).
    match = /^(\d{2})(\d{2})(\d{4})$/.exec(text);
    if (match && Number(match[3]) >= 1900 && Number(match[3]) <= 2100) add(`${match[1]}/${match[2]}/${match[3]}`, start.cost + 2, [...start.edits, "separator_restored"]);
    // One separator lost: "0304/2026", "03/042026".
    match = /^(\d{2})(\d{2})([-/.])(\d{4})$/.exec(text) ?? null;
    if (match) add(`${match[1]}${match[3]}${match[2]}${match[3]}${match[4]}`, start.cost + 2, [...start.edits, "separator_restored"]);
    match = /^(\d{2})([-/.])(\d{2})(\d{4})$/.exec(text) ?? null;
    if (match) add(`${match[1]}${match[2]}${match[3]}${match[2]}${match[4]}`, start.cost + 2, [...start.edits, "separator_restored"]);
  }
  return [...found.values()];
}

/** Every plausible reading of `raw` as a date, cheapest first. `order` is the document's day/month order when known. */
export function dateReadings(raw: string, order: DateOrder | null): DateReading[] {
  if (raw.length > 40 || !/\d/.test(raw)) return [];
  const best = new Map<string, DateReading>();
  const put = (key: string, reading: DateReading) => {
    const known = best.get(key);
    if (!known || known.cost > reading.cost) best.set(key, reading);
  };
  // A regional calendar convention is the literal reading of the token, not a repair.
  const regional = conventionDate(raw);
  if (regional) return [{ iso: regional.iso, partial: null, cost: 0, edits: [], orderAmbiguous: false, convention: { name: regional.convention, detail: regional.detail } }];
  for (const variant of dateVariants(raw)) {
    const parsed = parseDate(variant.text, order);
    if (parsed.ok) put(parsed.iso, { iso: parsed.iso, partial: null, cost: variant.cost, edits: variant.edits, orderAmbiguous: false });
    else if (parsed.problem === "ambiguous") {
      // Both orders are valid: keep both, flagged, so the document's context can choose.
      for (const candidate of ["dmy", "mdy"] as const) {
        const read = parseDate(variant.text, candidate);
        if (read.ok) put(read.iso, { iso: read.iso, partial: null, cost: variant.cost, edits: variant.edits, orderAmbiguous: true });
      }
    } else {
      const partial = yearlessShape(variant.text);
      const valid = partial && (partial.kind === "exact" ? partial.month <= 12 && partial.day <= 31 : (partial.a <= 12 || partial.b <= 12) && partial.a <= 31 && partial.b <= 31 && partial.a >= 1 && partial.b >= 1);
      if (partial && valid) put(`partial:${JSON.stringify(partial)}`, { iso: null, partial, cost: variant.cost, edits: variant.edits, orderAmbiguous: partial.kind === "pair" && partial.a !== partial.b && partial.a <= 12 && partial.b <= 12 });
    }
  }
  return [...best.values()].sort((a, b) => a.cost - b.cost);
}

export type TokenKind = "date" | "amount" | "text";

/**
 * What a cell most plausibly is on its own. A value like "12.10" is both a yearless date and an
 * amount; it is reported as `amount` with `alsoDate`, and the column it sits in decides.
 */
export function tokenKind(raw: string, context: AmountContext): { kind: TokenKind; alsoDate: boolean; alsoAmount: boolean } {
  const text = raw.trim();
  const dates = dateReadings(text, null).filter((reading) => reading.cost <= 2);
  const amounts = amountReadings(text, context).filter((reading) => reading.cost <= 2);
  const full = dates.some((reading) => reading.iso !== null);
  // A long bare digit run is a reference or account number, not money.
  const reference = /^\d{9,}$/.test(text.replace(/\s/g, ""));
  if (full && (amounts.length === 0 || amounts[0].cost >= dates[0].cost)) return { kind: "date", alsoDate: true, alsoAmount: amounts.length > 0 };
  if (amounts.length > 0 && !reference) return { kind: "amount", alsoDate: dates.length > 0, alsoAmount: true };
  if (dates.length > 0) return { kind: "date", alsoDate: true, alsoAmount: false };
  return { kind: "text", alsoDate: false, alsoAmount: false };
}
