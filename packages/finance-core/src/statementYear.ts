// Which year a date printed without one belongs to, from the statement's own period wording.
// Port of statement_year_resolver.rb (text PDFs, English wording, "MM/DD" rows), generalised so
// OCR drafts can pass a reader for other languages and ask for dates inside the period window.
import type { IsoDate } from "@billie/shared-types";

/** How period wording is found in a statement's text. */
export interface PeriodReader {
  /** A line naming the statement period or closing date. The line after it is read too. */
  label: RegExp;
  /** Full dates (with a year) written in a piece of text. */
  datesIn(text: string): IsoDate[];
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Which part of a slash date comes first: month (03/04 = March 4) or day (03/04 = 3 April). */
export type SlashDateOrder = "mdy" | "dmy";

/** The Rails wording: English labels, ISO, slash dates in `order` and "Mon D, YYYY" dates. */
export function englishPeriodReader(order: SlashDateOrder = "mdy"): PeriodReader {
  return {
  label: /statement\s+(?:period|date)|billing\s+(?:period|cycle)|closing\s+date|period\s+(?:ending|covered)|for\s+the\s+period|(?:through|thru)\b|\bending\b/i,
  datesIn(text: string): IsoDate[] {
    const dates: Array<IsoDate | null> = [];
    for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) dates.push(build(m[1], m[2], m[3]));
    for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)) dates.push(order === "dmy" ? build(m[3], m[2], m[1]) : build(m[3], m[1], m[2]));
    const long = new RegExp(String.raw`\b(${MONTHS.join("|")})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b`, "gi");
    for (const m of text.matchAll(long)) dates.push(build(m[3], MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)) + 1, m[2]));
    return dates.filter((date): date is IsoDate => date !== null);
  },
  };
}

/** The Rails wording with month-first slash dates. */
export const ENGLISH_PERIOD_READER: PeriodReader = englishPeriodReader("mdy");

/**
 * Port of statement_year_resolver.rb: which year short "MM/DD" dates belong to. The
 * closing date comes from statement-period wording when present (confident); otherwise
 * the latest plausible full date, or today (not confident). With a confident period,
 * `startDate` is the earliest labelled date (equal to `endDate` when only one is printed).
 */
export class StatementYearResolver {
  readonly endDate: IsoDate;
  readonly startDate: IsoDate | null;
  readonly confident: boolean;

  constructor(text: string, private readonly today: IsoDate, reader: PeriodReader = ENGLISH_PERIOD_READER) {
    const lines = text.split("\n");
    const labelled = this.plausible(lines.flatMap((line, index) =>
      reader.label.test(line) ? reader.datesIn([line, lines[index + 1]].filter((part) => part !== undefined).join(" ")) : []));
    if (labelled.length > 0) {
      this.endDate = maxDate(labelled);
      this.startDate = labelled.reduce((best, date) => (date < best ? date : best));
      this.confident = true;
    } else {
      const any = this.plausible(reader.datesIn(text));
      this.endDate = any.length > 0 ? maxDate(any) : today;
      this.startDate = null;
      this.confident = false;
    }
  }

  /** Year for a month/day that appears without a year, or null if it is not a real date. */
  yearFor(month: number, day: number): number | null {
    const endYear = Number(this.endDate.slice(0, 4));
    const latest = addDays(this.endDate, 7);
    for (let year = endYear; year >= endYear - 4; year -= 1) {
      if (validDate(year, month, day) && isoDate(year, month, day) <= latest) return year;
    }
    return null;
  }

  /**
   * Every reading of a month/day that falls inside the confident period, widened by `slackDays`
   * on both sides (rows booked just before the period starts or posted just after it ends). When
   * only one date is printed, the window is the year before it, like `yearFor`. Empty when the
   * period is not confident. More than one result means the year cannot be told.
   */
  datesWithin(month: number, day: number, slackDays = 7): IsoDate[] {
    if (!this.confident || this.startDate === null) return [];
    const latest = addDays(this.endDate, slackDays);
    const earliest = this.startDate === this.endDate ? addDays(this.endDate, slackDays - 365) : addDays(this.startDate, -slackDays);
    const found: IsoDate[] = [];
    for (let year = Number(latest.slice(0, 4)); year >= Number(earliest.slice(0, 4)); year -= 1) {
      if (!validDate(year, month, day)) continue;
      const date = isoDate(year, month, day);
      if (date >= earliest && date <= latest) found.push(date);
    }
    return found;
  }

  private plausible(dates: IsoDate[]): IsoDate[] {
    const latest = addDays(this.today, 45);
    const earliestYear = Number(this.today.slice(0, 4)) - 20;
    return dates.filter((date) => date <= latest && Number(date.slice(0, 4)) >= earliestYear);
  }
}

function build(year: string | number, month: string | number, day: string | number): IsoDate | null {
  const [y, m, d] = [Number(year), Number(month), Number(day)];
  return validDate(y, m, d) ? isoDate(y, m, d) : null;
}

export function validDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCFullYear(year); // Date.UTC maps years 0–99 to 1900–1999
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isoDate(year: number, month: number, day: number): IsoDate {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDays(date: IsoDate, days: number): IsoDate {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function maxDate(dates: IsoDate[]): IsoDate {
  return dates.reduce((best, date) => (date > best ? date : best));
}

export function localToday(): IsoDate {
  const now = new Date();
  return isoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}
