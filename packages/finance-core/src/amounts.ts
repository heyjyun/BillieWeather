// Amount resolution for the unified multi-currency ledger (docs/architecture/multi-currency-ledger.md §4).
// Exact port of app/services/finance/amounts/resolver.rb (Resolver) and display.rb (Display); both suites
// replay fixtures/amount-resolution.json. Money is handled as bigint fractions and decimal strings only,
// never as Number. Output keys are snake_case, exactly as the Ruby hashes serialize.
import registry from "../schema/currencies.json";
import { convertFx, type FxSnapshot } from "./fx";

const units: Readonly<Record<string, number>> = { ...registry.iso, ...registry.market, ...registry.historical };

export const POSTING_STATUSES = ["pending", "posted", "cancelled", "reversed"] as const;
export const SETTLEMENT_STATUSES = ["not_required", "unsettled", "partially_settled", "settled"] as const;
export const RATE_SOURCES = ["disclosed", "derived", "none"] as const;
export type BankPostingStatus = typeof POSTING_STATUSES[number];
export type SettlementStatus = typeof SETTLEMENT_STATUSES[number];
export type RateSource = typeof RATE_SOURCES[number];

export interface AmountMoneyInput { amount: string | null; currency: string | null }
export interface AllocationFacts {
  settled_amount: string;
  settled_currency: string;
  original_amount?: string | null;
  settlement_date?: string | null;
  rate?: string | null;
  rate_from?: string | null;
  rate_source?: RateSource | null;
}
export interface AmountFacts {
  recorded: AmountMoneyInput;
  original?: AmountMoneyInput | null;
  user_entered?: boolean;
  bank_posting_status?: BankPostingStatus;
  settlement_status?: SettlementStatus;
  allocations?: AllocationFacts[] | null;
}

export interface ResolvedMoney { amount: string; currency: string | null }
export interface ResolvedComponent extends ResolvedMoney { kind: "confirmed" | "estimated" }
export interface EffectiveRate { rate: string; from: string | null; to: string; source: "disclosed" | "derived" }
export interface AmountResolution {
  original: { amount: string | null; currency: string | null; basis: "original" | "recorded" | "unknown" };
  recorded: { amount: string | null; currency: string | null };
  confirmed: ResolvedMoney | null;
  estimated: ResolvedMoney | null;
  estimate_incomplete: boolean;
  posting: ResolvedMoney | null;
  display_basis: ResolvedComponent[];
  estimated_display: boolean;
  effective_rate: EffectiveRate | null;
  bank_posting_status: BankPostingStatus;
  settlement_status: SettlementStatus;
  warnings: string[];
}

type Fraction = [bigint, bigint]; // denominator always > 0
const ZERO: Fraction = [0n, 1n];

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a || 1n;
}
function norm([n, d]: Fraction): Fraction {
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d);
  return [n / g, d / g];
}
const add = (a: Fraction, b: Fraction): Fraction => norm([a[0] * b[1] + b[0] * a[1], a[1] * b[1]]);
const sub = (a: Fraction, b: Fraction): Fraction => add(a, [-b[0], b[1]]);
const div = (a: Fraction, b: Fraction): Fraction => norm([a[0] * b[1], a[1] * b[0]]);
const isZero = (a: Fraction) => a[0] === 0n;

/** Fx::Registry.decimal: a decimal string (never a Number) as an exact fraction. */
function decimal(value: unknown): Fraction {
  if (typeof value !== "string" || !/^[+-]?\d{1,30}(?:\.\d{1,30})?$/.test(value)) throw new Error("invalid_decimal");
  const [whole, fraction = ""] = value.split(".");
  return norm([BigInt(whole + fraction), 10n ** BigInt(fraction.length)]);
}

/** Fx::Registry.fixed: half-even to `places`. */
function fixedPlaces([n, d]: Fraction, places: number): string {
  const scaled = (n < 0n ? -n : n) * 10n ** BigInt(places);
  let rounded = scaled / d;
  const twiceRemainder = 2n * (scaled % d);
  if (twiceRemainder > d || (twiceRemainder === d && rounded % 2n !== 0n)) rounded++;
  const digits = rounded.toString().padStart(places + 1, "0");
  const text = places ? digits.slice(0, -places) + "." + digits.slice(-places) : digits;
  return n < 0n && rounded ? "-" + text : text;
}

/** Native precision of the currency (ISO 4217 minor units), half-even. Unknown codes keep 4 places. */
function fixed(value: Fraction, currency: string | null): string {
  const places = currency !== null && Object.hasOwn(units, currency) ? units[currency] : 4;
  return fixedPlaces(value, Math.min(places, 4));
}

const rateText = (rate: Fraction) => fixedPlaces(rate, 12).replace(/\.?0+$/, "");

interface Money { amount: Fraction; currency: string | null }
interface Allocation { settled_amount: Fraction; settled_currency: string; original_amount: Fraction | null; settlement_date: string | null; rate: Fraction | null; rate_from: string | null; rate_source: RateSource }
interface Normalized {
  recorded: { amount: Fraction | null; currency: string | null };
  original: { amount: Fraction | null; currency: string | null } | null;
  user_entered: boolean;
  bank_posting_status: BankPostingStatus;
  settlement_status: SettlementStatus;
  allocations: Allocation[];
}

function normalize(facts: AmountFacts): Normalized {
  const raw = facts as unknown as Record<string, unknown>;
  const posting = Object.hasOwn(raw, "bank_posting_status") ? String(raw.bank_posting_status) : "posted";
  const settlement = Object.hasOwn(raw, "settlement_status") ? String(raw.settlement_status) : "not_required";
  if (!(POSTING_STATUSES as readonly string[]).includes(posting) || !(SETTLEMENT_STATUSES as readonly string[]).includes(settlement)) throw new Error("invalid_status");
  if (!facts.recorded) throw new Error("key not found: :recorded");
  const rec = facts.recorded;
  const orig = facts.original;
  return {
    recorded: { amount: rec.amount == null ? null : decimal(rec.amount), currency: rec.currency ?? null },
    original: orig ? { amount: orig.amount == null ? null : decimal(orig.amount), currency: orig.currency ?? null } : null,
    user_entered: facts.user_entered === true,
    bank_posting_status: posting as BankPostingStatus,
    settlement_status: settlement as SettlementStatus,
    allocations: (facts.allocations ?? []).map((a) => {
      const source = String(a.rate_source || "none");
      if (!(RATE_SOURCES as readonly string[]).includes(source)) throw new Error("invalid_rate_source");
      if (a.settled_amount === undefined || a.settled_currency === undefined) throw new Error("key not found: settled");
      return {
        settled_amount: decimal(a.settled_amount), settled_currency: a.settled_currency,
        original_amount: a.original_amount == null ? null : decimal(a.original_amount),
        settlement_date: a.settlement_date ?? null, rate: a.rate == null ? null : decimal(a.rate),
        rate_from: a.rate_from ?? null, rate_source: source as RateSource,
      };
    }),
  };
}

function originalOf(f: Normalized): { amount: Fraction | null; currency: string | null; basis: "original" | "recorded" | "unknown" } {
  const o = f.original;
  if (o && o.currency) return { amount: o.amount, currency: o.currency, basis: o.amount ? "original" : "unknown" };
  if (f.user_entered && f.recorded.amount) return { amount: f.recorded.amount, currency: f.recorded.currency, basis: "recorded" };
  return { amount: null, currency: null, basis: "unknown" };
}

const sum = (values: Fraction[]) => values.reduce(add, ZERO);
const stringMoney = (m: Money): ResolvedMoney => ({ amount: fixed(m.amount, m.currency), currency: m.currency });

function effectiveRate(allocations: Allocation[], original: { currency: string | null }): EffectiveRate | null {
  if (allocations.length === 0) return null;
  const disclosed = allocations.filter((a) => a.rate_source === "disclosed" && a.rate);
  if (disclosed.length) {
    const first = disclosed[0];
    return { rate: rateText(first.rate!), from: first.rate_from, to: first.settled_currency, source: "disclosed" };
  }
  const derived = allocations.filter((a) => a.rate_source === "derived" && a.rate);
  if (derived.length === allocations.length) {
    const settled = sum(allocations.map((a) => a.settled_amount));
    const origin = sum(allocations.map((a) => a.original_amount ?? ZERO));
    if (isZero(origin) || allocations.some((a) => a.original_amount === null)) return null;
    return { rate: rateText(div(settled, origin)), from: original.currency, to: allocations[0].settled_currency, source: "derived" };
  }
  return null;
}

/** Finance::Amounts::Resolver.resolve. Throws Error("mixed_settlement") when allocations disagree on currency. */
export function resolveAmounts(facts: AmountFacts): AmountResolution {
  const f = normalize(facts);
  const recorded = f.recorded;
  const original = originalOf(f);
  const allocations = f.allocations;
  const posting = f.bank_posting_status;
  const settlement = f.settlement_status;
  const warnings: string[] = [];

  let confirmed: Money | null = null;
  let estimated: Money | null = null;
  let estimateIncomplete = false;

  if (settlement === "not_required") {
    if (posting === "posted" || posting === "reversed") {
      if (recorded.amount) confirmed = { amount: recorded.amount, currency: recorded.currency };
    } else if (posting === "pending") {
      if (recorded.amount) estimated = { amount: recorded.amount, currency: recorded.currency };
    }
  } else {
    const currencies = [...new Set(allocations.map((a) => a.settled_currency))];
    if (currencies.length > 1) throw new Error("mixed_settlement");
    if (allocations.length) confirmed = { amount: sum(allocations.map((a) => a.settled_amount)), currency: currencies[0] };
    if (!(settlement === "settled" || posting === "cancelled")) {
      const basis = original.amount ? { amount: original.amount, currency: original.currency } : recorded.amount ? { amount: recorded.amount, currency: recorded.currency } : null;
      if (basis === null) {
        estimateIncomplete = true;
      } else if (allocations.length === 0) {
        estimated = { amount: basis.amount, currency: basis.currency };
      } else if (allocations.every((a) => a.original_amount !== null)) {
        const remaining = sub(basis.amount, sum(allocations.map((a) => a.original_amount!)));
        if (!isZero(remaining)) estimated = { amount: remaining, currency: basis.currency };
      } else {
        estimateIncomplete = true;
        warnings.push("allocation_original_unknown");
      }
    }
  }
  if (original.basis === "unknown") warnings.push("original_unknown");
  if (allocations.length && allocations.every((a) => a.rate === null) && original.currency && original.currency !== (confirmed?.currency ?? null)) warnings.push("settlement_rate_unknown");

  const components: ResolvedComponent[] = [];
  if (confirmed) components.push({ ...stringMoney(confirmed), kind: "confirmed" });
  if (estimated) components.push({ ...stringMoney(estimated), kind: "estimated" });
  return {
    original: { amount: original.amount ? fixed(original.amount, original.currency) : null, currency: original.currency, basis: original.basis },
    recorded: recorded.amount ? stringMoney({ amount: recorded.amount, currency: recorded.currency }) : { amount: null, currency: recorded.currency },
    confirmed: confirmed && stringMoney(confirmed),
    estimated: estimated && stringMoney(estimated),
    estimate_incomplete: estimateIncomplete,
    posting: confirmed && stringMoney(confirmed),
    display_basis: components,
    estimated_display: estimated !== null || estimateIncomplete,
    effective_rate: effectiveRate(allocations, original),
    bank_posting_status: posting,
    settlement_status: settlement,
    warnings: [...new Set(warnings)],
  };
}

/**
 * Resolver.derive_rate: settled ÷ original for one allocation, or null. Requires both amounts, the same sign,
 * different currencies and no separately identified fee. Returned as the Resolver's rate text (≤ 12 places).
 */
export function deriveRate(input: { settled_amount: string | null; original_amount: string | null; settled_currency: string; original_currency: string | null; fee_amount?: string | null }): string | null {
  if (input.settled_amount == null || input.original_amount == null || input.original_currency == null) return null;
  if (input.settled_currency === input.original_currency) return null;
  if (input.fee_amount != null && !isZero(decimal(input.fee_amount))) return null;
  const s = decimal(input.settled_amount), o = decimal(input.original_amount);
  if (isZero(o) || (s[0] > 0n) !== (o[0] > 0n)) return null;
  return rateText(div(s, o));
}

export interface DisplayComponent extends ResolvedComponent {
  converted_amount: string | null;
  converted_currency: string;
  rate_type: string | null;
  rate?: string | null;
  snapshot_id?: string | null;
  warnings?: string[];
}
export interface DisplayConversion {
  amount: string | null;
  known_amount: string;
  currency: string;
  estimated: boolean;
  market: boolean;
  complete: boolean;
  components: DisplayComponent[];
}

/**
 * Finance::Amounts::Display.convert: a resolution in a display/reporting currency, valued with the market
 * sheet for `on` (current day for display, transaction day for historical reports). Derived only.
 */
export function displayConvert(resolution: AmountResolution, to: string, sheet: FxSnapshot | null, on: string): DisplayConversion {
  if (!Object.hasOwn(units, to)) throw new Error("unsupported_currency");
  const places = units[to];
  let total: Fraction = ZERO;
  let complete = !resolution.estimate_incomplete;
  let market = false;
  const components: DisplayComponent[] = resolution.display_basis.map((c) => {
    if (c.currency === to) {
      const value = decimal(c.amount);
      total = add(total, value);
      return { ...c, converted_amount: fixedPlaces(value, places), converted_currency: to, rate_type: "identity" };
    }
    const result = convertFx(c.amount, c.currency, to, on, sheet);
    if (result.converted_amount !== null) {
      market = true;
      total = add(total, decimal(result.converted_amount));
    } else {
      complete = false;
    }
    return { ...c, converted_amount: result.converted_amount, converted_currency: to, rate_type: result.rate_type ?? null,
      rate: result.rate ?? null, snapshot_id: result.snapshot_id ?? null, warnings: result.warnings };
  });
  if (components.length === 0) complete = false;
  return { amount: complete ? fixedPlaces(total, places) : null, known_amount: fixedPlaces(total, places), currency: to,
    estimated: resolution.estimated_display || components.some((c) => c.kind === "estimated"), market, complete, components };
}
