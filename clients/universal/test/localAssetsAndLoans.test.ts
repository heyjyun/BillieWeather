import { expect, it } from "vitest";
import { newStore } from "./helpers";
import { createBackup, restoreInto } from "../src/services/backup";
import { localAssetCopy } from "../src/i18n/localAssetsAndLoans";
import {
  addValuation,
  assetRecords,
  disposeAsset,
  privateAssetsOverview,
  projectLoan,
  localLoanEstimate,
  saveAsset,
  saveLoanTerms,
  setAssetLoan,
  type AssetDraft,
  type LoanTerms,
} from "../src/services/localAssetsAndLoans";
const asset: AssetDraft = {
  name: "Home",
  category: "real_estate",
  use: "personal",
  currency: "USD",
  ownership: "50",
  financing: "unspecified",
  acquiredOn: "2026-01-01",
  purchase: "10000",
  costs: null,
  included: true,
};

it("tracks ownership, valuation evidence, loan share, disposal, private restoration and reversible edits without duplicating debt", async () => {
  const { store, db } = await newStore(),
    restored = await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const loan = await store.ledger.createAccount({
      name: "Mortgage",
      type: "loan",
      openingBalanceCents: -200000,
      openingBalanceOn: "2026-01-01",
    });
    const id = await saveAsset(store, asset);
    const read = async () =>
      (await assetRecords(store.sql)).assets.find((a) => a.uuid === id)!;
    expect(
      (await privateAssetsOverview(store, "2026-04-01")).assets[0],
    ).toMatchObject({ market: null, debt: null, equity: null });
    await addValuation(
      store,
      await read(),
      "2026-02-01",
      "12000",
      "professional_appraisal",
    );
    await addValuation(
      store,
      await read(),
      "2026-02-01",
      "11000",
      "owner_estimate",
    );
    await setAssetLoan(store, await read(), loan.id, "75");
    let overview = await privateAssetsOverview(store, "2026-04-01");
    expect(overview.assets[0]).toMatchObject({
      market: 600000,
      debt: 150000,
      equity: 450000,
    });
    // Net worth includes the owner's whole share and the existing loan balance exactly once.
    expect(
      (await store.ledger.valuedNetWorth("USD", "2026-04-01")).totals,
    ).toMatchObject({
      assets: "6000.00",
      liabilities: "2000.00",
      net_worth: "4000.00",
    });
    const other = await saveAsset(store, {
      ...asset,
      name: "Vehicle",
      category: "vehicle",
      included: false,
    });
    const second = (await assetRecords(store.sql)).assets.find(
      (a) => a.uuid === other,
    )!;
    await expect(setAssetLoan(store, second, loan.id, "26")).rejects.toThrow(
      "invalid_asset_loan",
    );
    expect(
      (await assetRecords(store.sql)).assets.find((a) => a.uuid === other)
        ?.version,
    ).toBe(1);
    const stale = await read();
    await saveAsset(
      store,
      { ...asset, name: "House", financing: "financed" },
      stale,
    );
    await expect(
      disposeAsset(store, stale, "2026-04-01", "sale", "14000", null),
    ).rejects.toThrow();
    await disposeAsset(
      store,
      await read(),
      "2026-04-01",
      "sale",
      "14000",
      null,
    );
    expect(
      (await store.ledger.valuedNetWorth("USD", "2026-04-01")).totals
        ?.net_worth,
    ).toBe("-2000.00");
    expect(
      (await store.ledger.valuedNetWorth("USD", "2026-03-31")).totals
        ?.net_worth,
    ).toBe("4000.00");
    const undo = (await store.history.state()).undo!;
    expect(await store.history.step("undo", undo.id)).toBe("done");
    overview = await privateAssetsOverview(store, "2026-04-01");
    expect(overview.assets.find((a) => a.uuid === id)?.disposed_on).toBeNull();
    await restoreInto(restored.store.sql, await createBackup(store.sql));
    expect(await assetRecords(restored.store.sql)).toEqual(
      await assetRecords(store.sql),
    );
    expect(localAssetCopy["zh-CN"].title).toContain("固定资产");
  } finally {
    db.close();
    restored.db.close();
  }
});

it("keeps lender forecasts separate from the ledger, uses exact half-up interest and anchored dated terms", async () => {
  const { store, db } = await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const loan = await store.ledger.createAccount({
      name: "Mortgage",
      type: "loan",
      openingBalanceCents: -100000,
    });
    const draft = {
      effectiveOn: "2026-01-01",
      firstPaymentOn: "2026-01-31",
      principal: "1000",
      annualPercent: "12",
      periods: 3,
      frequency: "monthly" as const,
      payment: null,
    };
    await saveLoanTerms(store, loan.id, draft);
    const terms = (await assetRecords(store.sql)).terms[0];
    expect(() =>
      projectLoan({
        ...terms,
        principal_minor: 999999999999999,
        annual_percent: "999",
        periods: 1,
        frequency: "annually",
      }),
    ).toThrow("loan_projection_out_of_range");
    expect(
      await localLoanEstimate(
        store.sql,
        loan.id,
        "2026-01-31",
        "340.02",
        "USD",
      ),
    ).toEqual({ principal: "330.02", interest: "10.00" });
    expect(
      await localLoanEstimate(
        store.sql,
        loan.id,
        "2026-01-31",
        "340.01",
        "USD",
      ),
    ).toBeNull();
    expect(
      await localLoanEstimate(
        store.sql,
        loan.id,
        "2026-01-31",
        "340.02",
        "EUR",
      ),
    ).toBeNull();
    expect(projectLoan(terms)).toMatchObject({
      payment: 34002,
      remaining: 0,
      rows: [
        { on: "2026-01-31", interest: 1000, principal: 33002 },
        { on: "2026-02-28", interest: 670, principal: 33332 },
        { on: "2026-03-31", interest: 337, principal: 33666, balance: 0 },
      ],
    });
    expect(await store.sql.select("SELECT id FROM transactions")).toEqual([]);
    expect((await store.ledger.account(loan.id)).balanceCents).toBe(-100000);
    await saveLoanTerms(store, loan.id, {
      ...draft,
      effectiveOn: "2026-04-01",
      firstPaymentOn: "2026-04-30",
      annualPercent: "0",
    });
    expect((await assetRecords(store.sql)).terms).toHaveLength(2);
    await expect(
      saveLoanTerms(store, loan.id, { ...draft, annualPercent: "-1" }, 1),
    ).rejects.toThrow();
    const semi: LoanTerms = {
      ...terms,
      frequency: "semimonthly",
      first_payment_on: "2026-01-20",
      annual_percent: "0",
      periods: 3,
    };
    expect(projectLoan(semi).rows.map((r) => r.on)).toEqual([
      "2026-01-20",
      "2026-02-04",
      "2026-02-20",
    ]);
  } finally {
    db.close();
  }
});
