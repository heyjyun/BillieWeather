import { CURRENCIES } from "@billie/shared-types";
import {
  centsToDecimalString,
  convertFx,
  currencyExponent,
  decimalToMinor,
  isIsoDate,
  minorToDecimalString,
} from "@billie/finance-core";
import { FxCache } from "./fxCache";
import { postedMovements } from "./fxLedger";
import { randomId } from "./ids";
import type { FinanceStore, SqlDriver, SqlStatement } from "./store";

export const assetCategories = [
  "real_estate",
  "vehicle",
  "equipment",
  "precious_metals",
  "other",
] as const;
export const assetUses = [
  "unspecified",
  "personal",
  "investment",
  "business",
  "mixed",
] as const;
export const disposalMethods = [
  "sale",
  "trade_in",
  "donation",
  "retirement",
  "write_off",
  "other",
] as const;
export const frequencies = {
  weekly: 52,
  biweekly: 26,
  semimonthly: 24,
  monthly: 12,
  quarterly: 4,
  annually: 1,
} as const;
type Frequency = keyof typeof frequencies;
type Category = (typeof assetCategories)[number];
type AssetUse = (typeof assetUses)[number];
type Financing = "unspecified" | "fully_owned" | "financed";
type Basis = "owner_estimate" | "professional_appraisal" | "completed_sale";
export interface AssetDraft {
  name: string;
  category: Category;
  use: AssetUse;
  currency: string;
  ownership: string;
  financing: Financing;
  acquiredOn: string | null;
  purchase: string | null;
  costs: string | null;
  included: boolean;
}
export interface Asset {
  uuid: string;
  name: string;
  category: Category;
  asset_use: AssetUse;
  currency: string;
  ownership_bps: number;
  financing_status: Financing;
  acquired_on: string | null;
  purchase_minor: number | null;
  costs_minor: number | null;
  include_in_net_worth: number;
  disposed_on: string | null;
  disposal_method: string | null;
  proceeds_minor: number | null;
  disposal_costs_minor: number | null;
  version: number;
}
export interface Valuation {
  uuid: string;
  asset_uuid: string;
  valued_on: string;
  value_minor: number;
  basis: Basis;
  note: string;
}
interface LoanLink {
  asset_uuid: string;
  account_id: number;
  debt_share_bps: number;
}
export interface LoanTerms {
  account_id: number;
  effective_on: string;
  principal_minor: number;
  annual_percent: string;
  frequency: Frequency;
  periods: number;
  first_payment_on: string;
  payment_minor: number | null;
  version: number;
}
export interface TermsDraft {
  effectiveOn: string;
  principal: string;
  annualPercent: string;
  frequency: Frequency;
  periods: number;
  firstPaymentOn: string;
  payment: string | null;
}
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("invalid_financial_value");
}
export function nativeMinor(value: string, currency: string) {
  const parsed = decimalToMinor(value.trim(), currencyExponent(currency));
  check(parsed.ok && parsed.minor >= 0);
  return parsed.minor;
}
const optional = (text: string | null, code: string) =>
  text == null || !text.trim() ? null : nativeMinor(text, code);
const ratio = (text: string) => {
  const result = decimalToMinor(text.trim(), 2);
  check(result.ok && result.minor > 0 && result.minor <= 10000);
  return result.minor;
};
const signedRound = (n: bigint, d: bigint) =>
  n < 0n ? -((-n + d / 2n) / d) : (n + d / 2n) / d;
const share = (n: number, p: number) =>
  Number(signedRound(BigInt(n) * BigInt(p), 10000n));
export const money = (amount: number, code: string) =>
  minorToDecimalString(amount, currencyExponent(code));
export const percentage = (bps: number) => minorToDecimalString(bps, 2);
const changed = (count: number) => {
  if (count !== 1) throw new Error("asset_changed_since_review");
};

export async function saveAsset(
  store: FinanceStore,
  draft: AssetDraft,
  existing?: Pick<Asset, "uuid" | "version" | "currency">,
) {
  check(
    draft.name.trim().length > 0 &&
      draft.name.trim().length <= 100 &&
      assetCategories.includes(draft.category) &&
      assetUses.includes(draft.use),
  );
  check(
    (CURRENCIES as readonly string[]).includes(draft.currency) &&
      (!existing || existing.currency === draft.currency),
  );
  check(!draft.acquiredOn || isIsoDate(draft.acquiredOn));
  const values = [
    draft.name.trim(),
    draft.category,
    draft.use,
    draft.currency,
    ratio(draft.ownership),
    draft.financing,
    draft.acquiredOn,
    optional(draft.purchase, draft.currency),
    optional(draft.costs, draft.currency),
    Number(draft.included),
  ];
  const uuid = existing?.uuid ?? randomId();
  await store.record(existing ? "edit" : "create", async (scoped) => {
    if (existing) {
      const result = await scoped.sql.execute(
        `UPDATE local_fixed_assets SET name=?,category=?,asset_use=?,currency=?,ownership_bps=?,financing_status=?,acquired_on=?,purchase_minor=?,costs_minor=?,include_in_net_worth=?,version=version+1
        WHERE uuid=? AND version=? AND disposed_on IS NULL AND (?<>'fully_owned' OR NOT EXISTS(SELECT 1 FROM local_asset_loans WHERE asset_uuid=?))`,
        [...values, uuid, existing.version, draft.financing, uuid],
      );
      changed(result.rowsAffected);
    } else
      await scoped.sql.execute(
        "INSERT INTO local_fixed_assets(name,category,asset_use,currency,ownership_bps,financing_status,acquired_on,purchase_minor,costs_minor,include_in_net_worth,uuid) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        [...values, uuid],
      );
  });
  return uuid;
}
export async function addValuation(
  store: FinanceStore,
  asset: Asset,
  on: string,
  value: string,
  basis: Basis,
  note = "",
) {
  check(
    isIsoDate(on) &&
      ["owner_estimate", "professional_appraisal", "completed_sale"].includes(
        basis,
      ) &&
      note.trim().length <= 500,
  );
  const minor = nativeMinor(value, asset.currency);
  const identity = [asset.uuid, on, minor, basis, note.trim()];
  const same =
    "asset_uuid=? AND valued_on=? AND value_minor=? AND basis=? AND note=?";
  const result = await store.record("create", (s) =>
    s.sql.execute(
      `INSERT INTO local_asset_valuations(uuid,asset_uuid,valued_on,value_minor,basis,note)
    SELECT ?,uuid,?,?,?,? FROM local_fixed_assets WHERE uuid=? AND version=? AND (acquired_on IS NULL OR acquired_on<=?) AND (disposed_on IS NULL OR disposed_on>=?)
    AND NOT EXISTS(SELECT 1 FROM local_asset_valuations WHERE ${same})`,
      [
        randomId(),
        on,
        minor,
        basis,
        note.trim(),
        asset.uuid,
        asset.version,
        on,
        on,
        ...identity,
      ],
    ),
  );
  if (
    !result.rowsAffected &&
    !(
      await store.sql.select(
        `SELECT 1 FROM local_asset_valuations WHERE ${same}`,
        identity,
      )
    ).length
  )
    changed(0);
}
export async function disposeAsset(
  store: FinanceStore,
  asset: Asset,
  on: string,
  method: (typeof disposalMethods)[number],
  proceeds: string | null,
  costs: string | null,
) {
  check(isIsoDate(on) && disposalMethods.includes(method));
  const result = await store.record("edit", (s) =>
    s.sql.execute(
      `UPDATE local_fixed_assets SET disposed_on=?,disposal_method=?,proceeds_minor=?,disposal_costs_minor=?,version=version+1
    WHERE uuid=? AND version=? AND disposed_on IS NULL AND (acquired_on IS NULL OR acquired_on<=?) AND NOT EXISTS (SELECT 1 FROM local_asset_valuations WHERE asset_uuid=? AND valued_on>?)`,
      [
        on,
        method,
        optional(proceeds, asset.currency),
        optional(costs, asset.currency),
        asset.uuid,
        asset.version,
        on,
        asset.uuid,
        on,
      ],
    ),
  );
  changed(result.rowsAffected);
}
export async function setAssetLoan(
  store: FinanceStore,
  asset: Asset,
  accountId: number,
  allocation: string | null,
) {
  const portion = allocation === null ? null : ratio(allocation);
  await store.record("edit", async (s) => {
    const statements: SqlStatement[] = [
      {
        sql: `UPDATE local_fixed_assets
      SET version=CASE WHEN version=? AND disposed_on IS NULL THEN version+1 ELSE -1 END,
          financing_status=CASE WHEN ? IS NULL THEN financing_status ELSE 'financed' END WHERE uuid=?`,
        params: [asset.version, portion, asset.uuid],
      },
    ];
    if (portion === null)
      statements.push({
        sql: "DELETE FROM local_asset_loans WHERE asset_uuid=? AND account_id=?",
        params: [asset.uuid, accountId],
      });
    else
      statements.push({
        sql: `INSERT INTO local_asset_loans(asset_uuid,account_id,debt_share_bps) VALUES(?,?,?) ON CONFLICT(asset_uuid,account_id) DO UPDATE SET debt_share_bps=excluded.debt_share_bps`,
        params: [asset.uuid, accountId, portion],
      });
    changed((await s.sql.transaction(statements))[0].rowsAffected);
  });
}

function parseRate(text: string) {
  check(/^\d{1,3}(?:\.\d{1,8})?$/.test(text));
  const [whole, frac = ""] = text.split(".");
  const den = 10n ** BigInt(frac.length),
    num = BigInt(whole + frac);

  return { num, den };
}
export async function saveLoanTerms(
  store: FinanceStore,
  accountId: number,
  draft: TermsDraft,
  version?: number,
) {
  const account = await store.ledger.account(accountId);
  check(
    account.type === "loan" &&
      !account.archived &&
      isIsoDate(draft.effectiveOn) &&
      isIsoDate(draft.firstPaymentOn) &&
      draft.firstPaymentOn >= draft.effectiveOn,
  );
  parseRate(draft.annualPercent);
  check(
    Object.hasOwn(frequencies, draft.frequency) &&
      Number.isInteger(draft.periods) &&
      draft.periods >= 1 &&
      draft.periods <= 1200,
  );
  const row: LoanTerms = {
    account_id: accountId,
    effective_on: draft.effectiveOn,
    principal_minor: nativeMinor(draft.principal, account.currency),
    annual_percent: draft.annualPercent,
    frequency: draft.frequency,
    periods: draft.periods,
    first_payment_on: draft.firstPaymentOn,
    payment_minor: optional(draft.payment, account.currency),
    version: version ?? 1,
  };
  check(
    row.principal_minor > 0 &&
      (row.payment_minor === null || row.payment_minor > 0),
  );
  projectLoan(row);
  const fields = [
    row.principal_minor,
    row.annual_percent,
    row.frequency,
    row.periods,
    row.first_payment_on,
    row.payment_minor,
    accountId,
    row.effective_on,
  ];
  await store.record(version ? "edit" : "create", async (s) => {
    if (version)
      changed(
        (
          await s.sql.execute(
            "UPDATE local_loan_terms SET principal_minor=?,annual_percent=?,frequency=?,periods=?,first_payment_on=?,payment_minor=?,version=version+1 WHERE account_id=? AND effective_on=? AND version=?",
            [...fields, version],
          )
        ).rowsAffected,
      );
    else
      await s.sql.execute(
        "INSERT INTO local_loan_terms(principal_minor,annual_percent,frequency,periods,first_payment_on,payment_minor,account_id,effective_on) VALUES(?,?,?,?,?,?,?,?)",
        fields,
      );
  });
}
function installmentDate(anchor: string, freq: Frequency, i: number) {
  const [y, m, d] = anchor.split("-").map(Number);
  const calendar = (months: number) =>
    new Date(
      Date.UTC(
        y,
        m - 1 + months,
        Math.min(d, new Date(Date.UTC(y, m + months, 0)).getUTCDate()),
      ),
    );
  const day =
    freq === "weekly" || freq === "biweekly"
      ? new Date(Date.UTC(y, m - 1, d + i * (freq === "weekly" ? 7 : 14)))
      : calendar(i * (freq === "annually" ? 12 : freq === "quarterly" ? 3 : 1));
  if (freq === "semimonthly") {
    const half = calendar(Math.floor(i / 2));
    half.setUTCDate(half.getUTCDate() + (i % 2) * 15);
    return half.toISOString().slice(0, 10);
  }
  return day.toISOString().slice(0, 10);
}
// Fixed nominal annual interest and a level installment. All intermediates are exact rationals;
// the scheduled payment and each lender-period interest are rounded half-up to native minor units.
function safeMinor(value: bigint) {
  if (
    value > BigInt(Number.MAX_SAFE_INTEGER) ||
    value < BigInt(Number.MIN_SAFE_INTEGER)
  )
    throw new Error("loan_projection_out_of_range");
  return Number(value);
}

export function projectLoan(terms: LoanTerms) {
  const rate = parseRate(terms.annual_percent),
    n = BigInt(terms.periods),
    principal = BigInt(terms.principal_minor);
  const denominator = rate.den * BigInt(100 * frequencies[terms.frequency]);
  const payment =
    terms.payment_minor != null
      ? BigInt(terms.payment_minor)
      : rate.num === 0n
        ? signedRound(principal, n)
        : (() => {
            const growth = (denominator + rate.num) ** n;
            return signedRound(
              principal * growth * rate.num,
              denominator * (growth - denominator ** n),
            );
          })();
  check(payment > 0n);
  let balance = principal;
  const rows = [];
  for (let i = 0; balance > 0n && i < terms.periods; i++) {
    const interest = signedRound(balance * rate.num, denominator);
    check(payment > interest);
    const regular = payment - interest;
    const repaid =
      regular >= balance || i === terms.periods - 1 ? balance : regular;
    balance -= repaid;
    rows.push({
      on: installmentDate(terms.first_payment_on, terms.frequency, i),
      principal: safeMinor(repaid),
      interest: safeMinor(interest),
      payment: safeMinor(repaid + interest),
      balance: safeMinor(balance),
    });
  }
  return { payment: safeMinor(payment), remaining: safeMinor(balance), rows };
}

export async function assetRecords(db: SqlDriver) {
  const [assets, values, links, terms] = await db.snapshot<unknown>([
    {
      sql: "SELECT * FROM local_fixed_assets ORDER BY name COLLATE NOCASE,uuid",
    },
    {
      sql: "SELECT * FROM local_asset_valuations ORDER BY valued_on DESC,(basis<>'owner_estimate') DESC,rowid DESC",
    },
    { sql: "SELECT * FROM local_asset_loans ORDER BY asset_uuid,account_id" },
    {
      sql: "SELECT * FROM local_loan_terms ORDER BY account_id,effective_on DESC",
    },
  ]);
  return {
    assets: assets as Asset[],
    values: values as Valuation[],
    links: links as LoanLink[],
    terms: terms as LoanTerms[],
  };
}
export function currentMarket(asset: Asset, values: Valuation[], on: string) {
  return (
    values.find((v) => v.asset_uuid === asset.uuid && v.valued_on <= on) ?? null
  );
}
export async function privateAssetsOverview(store: FinanceStore, on: string) {
  const records = await assetRecords(store.sql),
    accounts = await store.ledger.accounts({ includeArchived: true });
  const cache = new FxCache(store.sql);
  const sheet = records.links.length ? await cache.asOf(on) : null;
  const movement = await postedMovements(store.sql, null, on);
  const asOf = accounts
    .filter((a) => a.type === "loan")
    .map((a) => ({
      ...a,
      outstanding:
        a.openingBalanceSource === "unknown" ||
        !!(a.openingBalanceOn && a.openingBalanceOn > on)
          ? null
          : Math.max(0, -(a.openingBalanceCents + (movement.get(a.id) ?? 0))),
    }));
  const assets = records.assets.map((a) => {
    const valuation = currentMarket(a, records.values, on);
    const market = valuation
      ? share(valuation.value_minor, a.ownership_bps)
      : null;
    let debt: number | null = 0;
    const links = records.links.filter((l) => l.asset_uuid === a.uuid);
    if (!links.length && a.financing_status !== "fully_owned") debt = null;
    for (const link of links) {
      const loan = asOf.find((x) => x.id === link.account_id);
      if (!loan || loan.outstanding === null) {
        debt = null;
        break;
      }
      const quote = convertFx(
        centsToDecimalString(loan.outstanding),
        loan.currency,
        a.currency,
        on,
        sheet,
      );
      if (!quote.converted_amount) {
        debt = null;
        break;
      }
      debt! += share(
        nativeMinor(quote.converted_amount, a.currency),
        link.debt_share_bps,
      );
    }
    return {
      ...a,
      valuation,
      market,
      debt,
      equity: market == null || debt == null ? null : market - debt,
      links,
    };
  });
  return {
    ...records,
    assets,
    loans: asOf,
  };
}

/** A forecast can annotate only its exact loan, date, currency and contractual payment. Recording still requires lender evidence. */
export async function localLoanEstimate(
  db: SqlDriver,
  accountId: number,
  on: string,
  payment: string,
  currency: string,
) {
  const [term] = await db.select<LoanTerms>(
    "SELECT t.* FROM local_loan_terms t JOIN accounts a ON a.id=t.account_id WHERE t.account_id=? AND t.effective_on<=? AND a.currency=? ORDER BY t.effective_on DESC LIMIT 1",
    [accountId, on, currency],
  );
  if (!term) return null;
  const row = projectLoan(term).rows.find((r) => r.on === on);
  const entered = decimalToMinor(payment, currencyExponent(currency));
  if (!row || !entered.ok || row.payment !== Math.abs(entered.minor))
    return null;
  return {
    principal: money(row.principal, currency),
    interest: money(row.interest, currency),
  };
}
