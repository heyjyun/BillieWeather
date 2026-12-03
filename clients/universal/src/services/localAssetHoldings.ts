import { currencyExponent, minorToDecimalString } from "@billie/finance-core";
import type { SqlDriver } from "./store";

/** The asset side includes only the owner's market share. Associated bank liabilities already appear in the loan accounts. */
export async function assetHoldings(db: SqlDriver, on: string) {
  const rows = await db.select<{
    uuid: string;
    currency: string;
    ownership_bps: number;
    market: number | null;
  }>(
    `
    SELECT a.uuid,a.currency,a.ownership_bps,(
      SELECT v.value_minor FROM local_asset_valuations v WHERE v.asset_uuid=a.uuid AND v.valued_on<=?
      ORDER BY v.valued_on DESC,(v.basis<>'owner_estimate') DESC,v.rowid DESC LIMIT 1
    ) AS market
    FROM local_fixed_assets a WHERE a.include_in_net_worth=1 AND (a.acquired_on IS NULL OR a.acquired_on<=?)
      AND (a.disposed_on IS NULL OR a.disposed_on>?)`,
    [on, on, on],
  );
  return rows.map((row) => {
    const owned =
      row.market === null
        ? null
        : Number(
            (BigInt(row.market) * BigInt(row.ownership_bps) + 5000n) / 10000n,
          );
    return {
      account: "fixed:" + row.uuid,
      currency: row.currency,
      liability: false,
      amount:
        owned === null
          ? null
          : minorToDecimalString(owned, currencyExponent(row.currency)),
    };
  });
}
