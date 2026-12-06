// OCR statements often print rows as day and month only ("02.10.", "01/06", "03-01") and give the
// year once, in the statement period ("Zeitraum: 01.10.2026 - 28.10.2026"). This reads that period
// in the languages the importer supports and gives each row its year — only when the period is
// labelled and exactly one reading of the row falls inside it. Anything less stays with a person.
import type { IsoDate } from "@billie/shared-types";
import { ENGLISH_PERIOD_READER, isoDate, StatementYearResolver, validDate, type PeriodReader } from "../statementYear";
import { monthFromName, yearlessShape, type DateOrder } from "./dates";

/** Period wording in the importer's languages (the English Rails wording included). */
const PERIOD_LABEL = new RegExp([
  ENGLISH_PERIOD_READER.label.source,
  String.raw`\bperiod\b`, "zeitraum", "abrechnungszeitraum", String.raw`p[ée]r[ií]od[eo]`, "期间", "期間", "対象期間", "账单周期", "帳單週期", "照会期間",
  "기간", "조회기간", "거래기간",
].join("|"), "i");

/**
 * How sure the OCR engine was of the period wording: the lowest cell confidence over the rows that
 * carry a period label and a four-digit year. The year of every inferred row rests on these digits,
 * and the running balances prove amounts, not years, so a doubtful period must keep its rows with a
 * person (the caller lowers the date confidence below LOW_CONFIDENCE). 1 when nothing qualifies.
 */
export function periodLineConfidence(rows: ReadonlyArray<ReadonlyArray<{ text: string; confidence?: number | null }>>): number {
  let lowest = 1;
  for (const cells of rows) {
    const text = cells.map((value) => value.text).join(" ").normalize("NFKC");
    if (!PERIOD_LABEL.test(text) || !/(?:^|\D)\d{4}(?:\D|$)/.test(text)) continue;
    for (const value of cells) if (typeof value.confidence === "number") lowest = Math.min(lowest, value.confidence);
  }
  return lowest;
}

/**
 * Full dates in a period line. Year-first and month-name dates are read as written; numeric
 * day/month dates ("01/06/2026", "28.10.2026") use the order the line itself proves (a part above
 * 12), else `order` (the person's choice for the document). A line that proves nothing and has no
 * chosen order gives no numeric dates rather than a guess.
 */
export function periodReader(order: DateOrder | null): PeriodReader {
  return {
    label: PERIOD_LABEL,
    datesIn(text: string): IsoDate[] {
      const value = text.normalize("NFKC");
      const dates: Array<IsoDate | null> = [];
      const exact = (year: string | number, month: string | number, day: string | number) => {
        const [y, m, d] = [Number(year), Number(month), Number(day)];
        dates.push(validDate(y, m, d) ? isoDate(y, m, d) : null);
      };
      for (const m of value.matchAll(/(\d{4})\s*[年년]\s*(\d{1,2})\s*[月월]\s*(\d{1,2})\s*[日일]?/g)) exact(m[1], m[2], m[3]);
      for (const m of value.matchAll(/(?<![\d.])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?![\d])/g)) exact(m[1], m[2], m[3]);
      for (const m of value.matchAll(/(?<![\d])(\d{1,2})(?:\.|er|st|nd|rd|th)?\s+(?:de\s+)?(\p{L}+)\.?\s+(?:de\s+)?(\d{4})(?!\d)/gu)) {
        const month = monthFromName(m[2]);
        if (month) exact(m[3], month, m[1]);
      }
      for (const m of value.matchAll(/(\p{L}+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/gu)) {
        const month = monthFromName(m[1]);
        if (month) exact(m[3], month, m[2]);
      }
      const pairs = [...value.matchAll(/(?<![\d.])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?![\d])/g)].map((m) => ({ a: Number(m[1]), b: Number(m[2]), year: Number(m[3]) }));
      const dayFirst = pairs.some(({ a, b }) => a > 12 && b <= 12);
      const monthFirst = pairs.some(({ a, b }) => b > 12 && a <= 12);
      const lineOrder = dayFirst && !monthFirst ? "dmy" : monthFirst && !dayFirst ? "mdy" : null;
      const numeric = lineOrder ?? (order === "dmy" || order === "mdy" ? order : null);
      for (const { a, b, year } of pairs) {
        if (a === b) exact(year, a, b);
        else if (numeric === "dmy") exact(year, b, a);
        else if (numeric === "mdy") exact(year, a, b);
      }
      return dates.filter((date): date is IsoDate => date !== null);
    },
  };
}

/**
 * The statement period of an OCR table, or null when no labelled period with a year is found.
 * `lines` are the page rows as text, in reading order.
 */
export function ocrStatementPeriod(lines: readonly string[], today: IsoDate, order: DateOrder | null): StatementYearResolver | null {
  const resolver = new StatementYearResolver(lines.join("\n"), today, periodReader(order));
  return resolver.confident ? resolver : null;
}

/** "order_unknown": day/month order not proven; "year_ambiguous": the period spans more than one reading. */
export type YearlessProblem = "no_period" | "order_unknown" | "outside_period" | "year_ambiguous";

/** Reads one yearless date with a known day/month order (null: not proven) and the period. */
export function resolveYearless(raw: string, order: "dmy" | "mdy" | null, period: StatementYearResolver | null):
  { ok: true; iso: IsoDate } | { ok: false; problem: YearlessProblem } | null {
  const parts = yearlessShape(raw);
  if (!parts) return null;
  if (!period) return { ok: false, problem: "no_period" };
  let month: number, day: number;
  if (parts.kind === "exact") [month, day] = [parts.month, parts.day];
  else if (parts.a === parts.b) [month, day] = [parts.a, parts.b];
  else if (order === "dmy") [month, day] = [parts.b, parts.a];
  else if (order === "mdy") [month, day] = [parts.a, parts.b];
  else return { ok: false, problem: "order_unknown" };
  const found = period.datesWithin(month, day);
  if (found.length === 1) return { ok: true, iso: found[0] };
  return { ok: false, problem: found.length === 0 ? "outside_period" : "year_ambiguous" };
}

/**
 * The day/month order of a column of yearless dates. A person's choice wins (year-first means
 * month before day, as in "03-01"). Otherwise an order is taken when it puts at least one value
 * inside the period and the other order puts none there, or when it puts every value inside the
 * period and the other order fewer than half of them (the period's slack days let a few values
 * fit either way: "03-04" in a March period is 4 March, or 3 April just after it). Values that
 * read the same either way prove nothing. `ambiguous` means a person must choose.
 */
export function yearlessOrder(values: readonly string[], period: StatementYearResolver | null, chosen: DateOrder | null):
  { order: "dmy" | "mdy" | null; ambiguous: boolean } {
  if (chosen) return { order: chosen === "dmy" ? "dmy" : "mdy", ambiguous: false };
  const pairs = values.map(yearlessShape).filter((parts): parts is { kind: "pair"; a: number; b: number } => parts?.kind === "pair" && parts.a !== parts.b);
  if (pairs.length === 0 || !period) return { order: null, ambiguous: false };
  const fits = (order: "dmy" | "mdy") => pairs.filter(({ a, b }) => period.datesWithin(order === "dmy" ? b : a, order === "dmy" ? a : b).length === 1).length;
  const [dmy, mdy] = [fits("dmy"), fits("mdy")];
  const n = pairs.length;
  if ((dmy > 0 && mdy === 0) || (dmy === n && mdy * 2 < n)) return { order: "dmy", ambiguous: false };
  if ((mdy > 0 && dmy === 0) || (mdy === n && dmy * 2 < n)) return { order: "mdy", ambiguous: false };
  return { order: null, ambiguous: dmy > 0 && mdy > 0 };
}
