// Shared number/date formatting for every Reports surface (screen, print, exports) so one report never
// mixes formats. Locale-aware through Intl; amounts are integer minor units. Unknown (null) values are
// shown as an em dash, never as zero.
export const UNKNOWN = "—";

const cache = new Map<string, Intl.NumberFormat>();
function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = cache.get(key);
  if (!format) {
    try { format = new Intl.NumberFormat(locale, options); } catch { format = new Intl.NumberFormat("en", options); }
    cache.set(key, format);
  }
  return format;
}

export function minorToNumber(minor: number, exponent: number): number {
  return minor / 10 ** exponent;
}

export interface MoneyOptions { signed?: boolean; compact?: boolean; showCurrency?: boolean }

export function formatMoney(minor: number | null | undefined, currency: string, exponent: number, locale: string, options: MoneyOptions = {}): string {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return UNKNOWN;
  const value = minorToNumber(minor, exponent);
  const base: Intl.NumberFormatOptions = options.showCurrency === false
    ? { minimumFractionDigits: options.compact ? 0 : exponent, maximumFractionDigits: options.compact ? 1 : exponent }
    : { style: "currency", currency, minimumFractionDigits: options.compact ? 0 : exponent, maximumFractionDigits: options.compact ? 1 : exponent };
  if (options.compact) base.notation = "compact";
  if (options.signed) base.signDisplay = "exceptZero";
  return numberFormat(locale, base).format(value);
}

/** `ratio` is a fraction (0.25 = 25 %). */
export function formatPercent(ratio: number | null | undefined, locale: string, options: { signed?: boolean; digits?: number } = {}): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return UNKNOWN;
  return numberFormat(locale, { style: "percent", minimumFractionDigits: options.digits ?? 1, maximumFractionDigits: options.digits ?? 1, ...(options.signed ? { signDisplay: "exceptZero" } : {}) }).format(ratio);
}

export function formatCount(value: number | null | undefined, locale: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return UNKNOWN;
  return numberFormat(locale, { maximumFractionDigits: 0 }).format(value);
}

export function formatValue(value: number | null | undefined, unit: "money" | "percent" | "count" | "ratio" | undefined, ctx: { currency: string; exponent: number; locale: string }, options: MoneyOptions = {}): string {
  switch (unit) {
    case "money": return formatMoney(value, ctx.currency, ctx.exponent, ctx.locale, options);
    case "percent": case "ratio": return formatPercent(value, ctx.locale, { signed: options.signed });
    default: return formatCount(value, ctx.locale);
  }
}

/** ISO date (YYYY-MM-DD) or month (YYYY-MM) → localized text; time-zone independent. */
export function formatDate(iso: string | null | undefined, locale: string, style: "day" | "month" | "year" | "quarter" = "day"): string {
  if (!iso) return UNKNOWN;
  const [y, m = "01", d = "01"] = iso.split("-");
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (Number.isNaN(date.getTime())) return iso;
  if (style === "quarter") return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${y}`;
  const options: Intl.DateTimeFormatOptions = style === "year" ? { year: "numeric", timeZone: "UTC" }
    : style === "month" ? { year: "numeric", month: "short", timeZone: "UTC" }
    : { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" };
  try { return new Intl.DateTimeFormat(locale, options).format(date); } catch { return iso; }
}
