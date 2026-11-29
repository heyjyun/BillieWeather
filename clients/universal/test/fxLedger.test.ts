import { it, expect } from "vitest";
import { FxCache, fxSnapshotId } from "../src/services/fxCache";
import { recordPocket, currencyPockets } from "../src/services/fxLedger";
import { createBackup, restoreInto } from "../src/services/backup";
import { newStore } from "./helpers";
import type { FxSnapshot } from "@billie/finance-core";

it("values local reports and historical balances using the dated cached sheet and discloses uncovered days", async () => {
  const {db, store} = await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const account = await store.ledger.createAccount({name:"Cash", type:"cash", openingBalanceCents:10000});
    for (const on of ["2024-03-01","2024-05-10"]) await store.ledger.createEntry({
      kind:"expense", occurredOn:on, amountCents:1000, accountId:account.id, category:"Uncategorized"
    });
    const sheet: FxSnapshot = {id:"", base:"USD", provider:"Fixture", effective_on:"2024-05-10",
      rates:{USD:"1",JPY:"150.0",KWD:"0.305"}, observed_on:{}, fetched_at:"2024-05-10T22:00:00Z", published_at:null, rate_type:"daily_reference"};
    sheet.id = await fxSnapshotId(sheet);
    await new FxCache(store.sql).save(sheet, sheet.fetched_at);
    const report = await store.ledger.report("month", {}, null, "KWD");
    expect(report).toMatchObject({currency:"KWD", missing:1, expenseMinor:3050});
    await recordPocket(store.sql, account.id, "KWD", "0.305", "2024-05-10");
    await expect(recordPocket(store.sql, account.id, "KWD", "9", "2024-05-10")).rejects.toThrow();
    expect(await currencyPockets(store.sql, "2024-05-09")).toHaveLength(0);
    const worth = await store.ledger.netWorthHistory(2, "2024-05-10", "JPY");
    expect(worth[0]).toMatchObject({totals:null, missing:1});
    expect(worth[1].totals?.net_worth).toBe("12150");
    const restored = await newStore();
    try {
      await restoreInto(restored.store.sql, await createBackup(store.sql));
      expect(await restored.store.ledger.netWorthHistory(2, "2024-05-10", "JPY")).toEqual(worth);
    } finally { restored.db.close(); }
  } finally { db.close(); }
});
