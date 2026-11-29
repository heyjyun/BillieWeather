import registry from "../schema/currencies.json";

const units: Readonly<Record<string, number>> = { ...registry.iso, ...registry.market, ...registry.historical };
export const valuationCurrencies = Object.freeze([...Object.keys(registry.iso), ...Object.keys(registry.market)].sort());

export interface FxSnapshot {
  id: string;
  base: string;
  effective_on: string;
  published_at: string | null;
  fetched_at: string;
  provider: string;
  rate_type: "daily_reference";
  rates: Record<string, string>;
  observed_on: Record<string, string>;
  quote_dates?: Record<string, string>;
}

function decimal(value: string): [bigint, bigint] {
  if (typeof value !== "string" || !/^[+-]?\d{1,30}(?:\.\d{1,30})?$/.test(value)) throw new Error("invalid_decimal");
  const [whole, fraction = ""] = value.split(".");
  return [BigInt(whole + fraction), 10n ** BigInt(fraction.length)];
}

function fixed(n: bigint, d: bigint, places: number): string {
  const scaled = (n < 0n ? -n : n) * 10n ** BigInt(places);
  let rounded = scaled / d;
  const twiceRemainder = 2n * (scaled % d);
  if (twiceRemainder > d || (twiceRemainder === d && rounded % 2n !== 0n)) rounded++;
  const digits = rounded.toString().padStart(places + 1, "0");
  const text = places ? digits.slice(0, -places) + "." + digits.slice(-places) : digits;
  return n < 0n && rounded ? "-" + text : text;
}

function dateValue(day: string): number {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error("invalid_date");
  const value = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== day) throw new Error("invalid_date");
  return value;
}

export function validateFxSnapshot(sheet: FxSnapshot): void {
  const effective = dateValue(sheet.effective_on);
  const instant = (time: string) => {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(time) || !Number.isFinite(Date.parse(time))) throw new Error("invalid_time");
    dateValue(time.slice(0, 10));
    return Date.parse(time);
  };
  const fetched = instant(sheet.fetched_at);
  if (effective > fetched || (sheet.published_at !== null && instant(sheet.published_at) > fetched) ||
      sheet.rate_type !== "daily_reference" || !sheet.provider || !/^[0-9a-f]{64}$/.test(sheet.id) ||
      !Object.hasOwn(units, sheet.base) || sheet.rates[sheet.base] !== "1") throw new Error("invalid_snapshot");
  for (const [code, value] of Object.entries(sheet.rates)) {
    if (!Object.hasOwn(units, code) || decimal(value)[0] <= 0n) throw new Error("invalid_rate");
  }
  if (sheet.quote_dates !== undefined) {
    const codes = Object.keys(sheet.rates).filter(code => code !== sheet.base);
    if (Object.keys(sheet.quote_dates).length !== codes.length ||
        codes.some(code => dateValue(sheet.quote_dates![code]) > effective)) throw new Error("invalid_quote_date");
  }
  for (const [code, date] of Object.entries(sheet.observed_on)) {
    if (!Object.hasOwn(sheet.rates, code) || dateValue(date) > effective || (sheet.quote_dates && (!sheet.quote_dates[code] || date > sheet.quote_dates[code]))) throw new Error("invalid_observation");
  }
}

// Takes the immutable, validated sheet downloaded from BillieWeather or its local cache.
export interface FxTransactionQuote {
  from: string;
  to: string;
  rate: string;
  source: string;
  on: string;
}

export interface FxEvidence {
  settlement?: FxTransactionQuote | null;
  confirmed?: FxTransactionQuote | null;
}

export interface FxConversion {
  transaction_rate?: FxTransactionQuote;
  reference_leg?: FxConversion;
  original_amount: string | null;
  original_currency: string | null;
  converted_currency: string;
  converted_amount: string | null;
  valuation_on: string;
  warnings: string[];
  source_leg?: string;
  target_leg?: string;
  rate?: string;
  rate_type?: string;
  freshness?: string;
  snapshot_id?: string;
  effective_on?: string;
  snapshot_effective_on?: string;
  observed_on?: string | null;
  published_at?: string | null;
  fetched_at?: string;
  provider?: string;
}

export function convertFx(amount: string | null, from: string | null, to: string, on: string, sheet: FxSnapshot | null, evidence?: FxEvidence): FxConversion {
  const original = {original_amount: amount, original_currency: from, converted_currency: to, valuation_on: on};
  const missing = (warning: string) => ({ ...original, converted_amount: null, warnings: [warning] });
  const day = dateValue(on);
  if (amount === null) return missing("missing_amount");
  if (!from || !Object.hasOwn(units, from) || !Object.hasOwn(units, to)) return missing("unsupported_currency");
  const [n, d] = decimal(amount);
  if (from === to) return {...original, converted_amount: fixed(n, d, units[to]), rate: "1", rate_type: "identity", freshness: "not_applicable", warnings: []};
  for (const kind of ["settlement", "confirmed"] as const) {
    const quote = evidence?.[kind];
    if (!quote || quote.from !== from || !Object.hasOwn(units, quote.to)) continue;
    if (quote.to !== to && !(sheet?.rates[quote.to] && sheet.rates[to])) continue;
    if (quote.on !== on || typeof quote.source !== "string" || !quote.source.trim()) return missing("invalid_transaction_rate");
    let rate: [bigint, bigint];
    try { rate = decimal(quote.rate); } catch { return missing("invalid_transaction_rate"); }
    if (rate[0] <= 0n) return missing("invalid_transaction_rate");
    if (quote.to === to) return {...original, converted_amount: fixed(n * rate[0], d * rate[1], units[to]), rate: quote.rate,
      rate_type: kind, effective_on: on, provider: quote.source, freshness: "transaction", warnings: []};
    const leg = convertFx("1", quote.to, to, on, sheet);
    if (leg.converted_amount === null || !leg.source_leg || !leg.target_leg) return missing("missing_rate");
    const [sn, sd] = decimal(leg.source_leg), [tn, td] = decimal(leg.target_leg);
    const numerator = rate[0] * tn * sd, denominator = rate[1] * td * sn;
    return {...leg, ...original, converted_amount: fixed(n * numerator, d * denominator, units[to]),
      rate: fixed(numerator, denominator, 20), rate_type: kind + "_and_reference", transaction_rate: quote, reference_leg: leg};
  }
  if (!sheet || sheet.effective_on > on || !sheet.rates[from] || !sheet.rates[to]) return missing("missing_rate");
  const [sourceN, sourceD] = decimal(sheet.rates[from]);
  const [targetN, targetD] = decimal(sheet.rates[to]);
  if (sourceN <= 0n || targetN <= 0n) throw new Error("invalid_rate");
  const numerator = targetN * sourceD, denominator = targetD * sourceN;
  const legs = [from, to].filter(code => code !== sheet.base);
  const observed = legs.map(code => sheet.observed_on[code]).filter(Boolean).sort()[0];
  const effective = sheet.quote_dates ? legs.map(code => sheet.quote_dates![code]).sort()[0] : sheet.effective_on;
  const warnings: string[] = [];
  if (effective < on) warnings.push("prior_reference_date");
  if (observed && observed < sheet.effective_on) warnings.push("observation_carried_forward");
  if (sheet.quote_dates && legs.some(code => !sheet.observed_on[code])) warnings.push("observation_date_unavailable");
  if (sheet.provider === "Frankfurter" && !sheet.quote_dates) warnings.push("legacy_observation_metadata");
  if (day - dateValue(observed && observed < effective ? observed : effective) > 3 * 86400000) warnings.push("stale_reference");
  return {...original, converted_amount: fixed(n * numerator, d * denominator, units[to]), rate: fixed(numerator, denominator, 20),
    source_leg: sheet.rates[from], target_leg: sheet.rates[to], snapshot_id: sheet.id, effective_on: effective, snapshot_effective_on: sheet.effective_on,
    observed_on: observed ?? null, fetched_at: sheet.fetched_at, published_at: sheet.published_at, provider: sheet.provider, rate_type: sheet.rate_type,
    freshness: warnings.includes("stale_reference") ? "stale" : "reference", warnings};
}

export interface FxHolding {
  account: string;
  amount: string | null;
  currency: string | null;
  liability: boolean;
}

type Fraction = [bigint, bigint];
function addFraction([a,b]: Fraction, [c,d]: Fraction): Fraction {
  let x = b, y = d;
  while (y !== 0n) [x,y] = [y, x % y];
  return [a * (d / x) + c * (b / x), b * (d / x)];
}

export function fxPosition(holdings: FxHolding[], to: string, on: string, sheet: FxSnapshot | null) {
  if (!Object.hasOwn(units, to)) throw new Error("unsupported_currency");
  let assets: Fraction = [0n,1n], debt: Fraction = [0n,1n];
  const rows = holdings.map(h => {
    const result = convertFx(h.amount, h.currency, to, on, sheet);
    if (result.converted_amount !== null) {
      const [amount,scale] = decimal(h.amount!);
      const [a,b] = decimal(result.source_leg ?? "1");
      const [c,d] = decimal(result.target_leg ?? "1");
      const n = amount * c * b, denominator = scale * a * d;
      if (h.liability) debt = addFraction(debt, [-n, denominator]);
      else assets = addFraction(assets, [n, denominator]);
    }
    return {account: h.account, ...result};
  });
  const net = addFraction(assets, [-debt[0],debt[1]]);
  const display = ([n,d]: Fraction) => fixed(n,d,units[to]);
  const missing = rows.filter(r => r.converted_amount === null).length;
  const known = {assets: display(assets), liabilities: display(debt), net_worth: display(net)};
  return {rows, missing, totals: missing ? null : known, known_totals: known};
}

// Revalue the opening quantities at closing rates. Differences use the same displayed
// net-worth boundaries as the report, so the two changes add to the total exactly.
export function fxPositionChange(opening: FxHolding[], closing: FxHolding[], to: string, on: string,
  previous: FxSnapshot, latest: FxSnapshot) {
  const first = fxPosition(opening, to, previous.effective_on, previous).totals;
  const middle = fxPosition(opening, to, on, latest).totals;
  const end = fxPosition(closing, to, on, latest).totals;
  if (!first || !middle || !end) return null;
  const [a, scale] = decimal(first.net_worth);
  const [b] = decimal(middle.net_worth);
  const [c] = decimal(end.net_worth);
  return {from: previous.effective_on, fx_change: fixed(b - a, scale, units[to]),
    balance_change: fixed(c - b, scale, units[to]), total_change: fixed(c - a, scale, units[to])};
}
