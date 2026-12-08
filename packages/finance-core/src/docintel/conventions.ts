// OCR Stage H4: regional date conventions.
//
// A date printed in a calendar convention other than the Gregorian year-month-day forms is converted here, and the
// conversion is named in the reading so that a reviewer sees "Reiwa 8 → 2026", never a silently different year. Only
// conventions whose printed form cannot be read as anything else are converted:
//
//   Japanese eras    令和8年5月6日, 令和8.5.6, R8.05.06, 平成31年4月30日, H31/4/30, 昭和64年1月7日, 令和元年5月1日
//   Minguo (ROC)     民國115年5月6日, 中華民國115年05月06日, 115/05/06, 115.05.06 (a three-digit year is no Gregorian form)
//   Buddhist era     06/05/2569, 6 พ.ค. 2569 (a year 2400-2699 is 543 ahead of the Gregorian year)
//   compact          05FEB26, 05FEB2026 (day, English month abbreviation, year, with no separator)
//
// A two-digit year with no era marker ("08-05-06" in a passbook) is NOT converted: nothing on the token says which
// calendar it is in, and choosing one would invent a year.

export type DateConvention = "japanese_era" | "minguo" | "buddhist_era" | "compact_day_month_year";

export interface ConventionDate { iso: string; convention: DateConvention; detail: string }

const ERAS: Array<{ names: string[]; letter: string; start: number; last: number; key: string }> = [
  { names: ["令和"], letter: "R", start: 2018, last: 99, key: "reiwa" },
  { names: ["平成"], letter: "H", start: 1988, last: 31, key: "heisei" },
  { names: ["昭和"], letter: "S", start: 1925, last: 64, key: "showa" },
];
const MONTHS: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const THAI_MONTHS: Record<string, number> = { "ม.ค.": 1, "ก.พ.": 2, "มี.ค.": 3, "เม.ย.": 4, "พ.ค.": 5, "มิ.ย.": 6, "ก.ค.": 7, "ส.ค.": 8, "ก.ย.": 9, "ต.ค.": 10, "พ.ย.": 11, "ธ.ค.": 12 };

const pad = (value: number) => String(value).padStart(2, "0");
function iso(year: number, month: number, day: number): string | null {
  if (!(year >= 1900 && year <= 2200 && month >= 1 && month <= 12 && day >= 1 && day <= 31)) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/** The Gregorian date of a token printed in one of the conventions above, or null. */
export function conventionDate(raw: string): ConventionDate | null {
  const text = raw.normalize("NFKC").replace(/\s+/g, "").trim();
  if (text.length < 5 || text.length > 24) return null;
  for (const era of ERAS) {
    const named = new RegExp(`^(?:${era.names.join("|")})(元|\\d{1,2})[年./-](\\d{1,2})[月./-](\\d{1,2})日?$`).exec(text);
    const lettered = new RegExp(`^${era.letter}(\\d{1,2})[./-](\\d{1,2})[./-](\\d{1,2})$`).exec(text);
    const match = named ?? lettered;
    if (!match) continue;
    const eraYear = match[1] === "元" ? 1 : Number(match[1]);
    if (eraYear < 1 || eraYear > era.last) return null;
    const value = iso(era.start + eraYear, Number(match[2]), Number(match[3]));
    return value ? { iso: value, convention: "japanese_era", detail: `${era.key}:${eraYear}` } : null;
  }
  const minguo = /^(?:中華民國|中华民国|民國|民国)(\d{2,3})[年./-](\d{1,2})[月./-](\d{1,2})日?$/.exec(text) ?? /^(1\d{2})[./-](\d{1,2})[./-](\d{1,2})$/.exec(text);
  if (minguo) {
    const value = iso(1911 + Number(minguo[1]), Number(minguo[2]), Number(minguo[3]));
    return value ? { iso: value, convention: "minguo", detail: `minguo:${Number(minguo[1])}` } : null;
  }
  const buddhist = /^(\d{1,2})[./-](\d{1,2})[./-](2[4-6]\d{2})$/.exec(text);
  if (buddhist) {
    const value = iso(Number(buddhist[3]) - 543, Number(buddhist[2]), Number(buddhist[1]));
    return value ? { iso: value, convention: "buddhist_era", detail: `be:${buddhist[3]}` } : null;
  }
  const thai = /^(\d{1,2})(ม\.ค\.|ก\.พ\.|มี\.ค\.|เม\.ย\.|พ\.ค\.|มิ\.ย\.|ก\.ค\.|ส\.ค\.|ก\.ย\.|ต\.ค\.|พ\.ย\.|ธ\.ค\.)(2[4-6]\d{2})$/.exec(text);
  if (thai) {
    const value = iso(Number(thai[3]) - 543, THAI_MONTHS[thai[2]], Number(thai[1]));
    return value ? { iso: value, convention: "buddhist_era", detail: `be:${thai[3]}` } : null;
  }
  const compact = /^(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2}|\d{4})$/i.exec(text);
  if (compact) {
    const year = compact[3].length === 2 ? 2000 + Number(compact[3]) : Number(compact[3]);
    const value = iso(year, MONTHS[compact[2].toUpperCase()], Number(compact[1]));
    return value ? { iso: value, convention: "compact_day_month_year", detail: compact[2].toUpperCase() } : null;
  }
  return null;
}

// ---- Dates printed as three two-digit groups ("26-06-07")
//
// Nothing in such a token says which group is the year: 7 June 2026 (year first, East Asia), 26 June 2007 (day first)
// and, when the numbers allow, a month-first reading are all dates. Reading it by habit silently moves a transaction by
// years. The document as a whole can settle it: under the right order its dates are valid, not in the future, inside
// the printed period when there is one, in sequence, and span a statement's length rather than decades. When exactly
// one order passes, it is used and named in the evidence; when several do, the date stays ambiguous for a person.

export type GroupOrder = "ymd" | "dmy" | "mdy";
const GROUP_ORDERS: GroupOrder[] = ["ymd", "dmy", "mdy"];
const MAX_STATEMENT_SPAN_DAYS = 400;

/** The three groups of an all-two-digit date token, or null when the token is not one. */
export function twoDigitGroups(raw: string): [number, number, number] | null {
  const match = /^(\d{2})[-/.](\d{2})[-/.](\d{2})$/.exec(raw.normalize("NFKC").replace(/\s+/g, ""));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function groupsToIso(groups: readonly [number, number, number], order: GroupOrder): string | null {
  const [year, month, day] = order === "ymd" ? [groups[0], groups[1], groups[2]] : order === "dmy" ? [groups[2], groups[1], groups[0]] : [groups[2], groups[0], groups[1]];
  return iso(2000 + year, month, day);
}

const dayOf = (value: string) => Math.round(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10))) / 86_400_000);

export interface GroupOrderVerdict { order: GroupOrder | null; survivors: GroupOrder[]; basis: "period" | "sequence_and_span" | null }

/** Which group order the document's own dates allow. `texts` are the date tokens in reading order. */
export function settleGroupOrder(texts: readonly string[], today: string, period: { start: string; end: string } | null): GroupOrderVerdict {
  const tokens = texts.map(twoDigitGroups).filter((item): item is [number, number, number] => item !== null);
  if (tokens.length === 0) return { order: null, survivors: [], basis: null };
  const inPeriod: GroupOrder[] = [];
  const survivors = GROUP_ORDERS.filter((order) => {
    const dates = tokens.map((groups) => groupsToIso(groups, order));
    if (dates.some((value) => value === null || value > today)) return false;
    const days = (dates as string[]).map(dayOf);
    let [up, down] = [0, 0];
    for (let index = 1; index < days.length; index += 1) { if (days[index] > days[index - 1]) up += 1; else if (days[index] < days[index - 1]) down += 1; }
    if (Math.min(up, down) * 10 > up + down) return false;
    if (Math.max(...days) - Math.min(...days) > MAX_STATEMENT_SPAN_DAYS) return false;
    if (period && days.every((day) => day >= dayOf(period.start) - 7 && day <= dayOf(period.end) + 7)) inPeriod.push(order);
    return true;
  });
  // Two orders that give the same dates for every token (all groups equal) are one reading.
  const distinct = survivors.filter((order, index) => !survivors.slice(0, index).some((other) => tokens.every((groups) => groupsToIso(groups, other) === groupsToIso(groups, order))));
  if (inPeriod.length >= 1 && distinct.filter((order) => inPeriod.includes(order)).length === 1) return { order: distinct.find((order) => inPeriod.includes(order))!, survivors: distinct, basis: "period" };
  if (distinct.length === 1 && tokens.length >= 2) return { order: distinct[0], survivors: distinct, basis: "sequence_and_span" };
  return { order: null, survivors: distinct, basis: null };
}
