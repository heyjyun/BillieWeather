import { expect, it } from "vitest";
import { newStore } from "./helpers";

// PWA-027: a single-currency book must not count an account whose balance is unknown as 0.
it("refuses a single-currency net worth when an included account's balance is unknown", async () => {
  const { db, store } = await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const known = await store.ledger.createAccount({ name: "Checking", type: "checking", openingBalanceCents: 50000 });
    await store.ledger.createAccount({ name: "Card", type: "credit_card", currency: "USD" });
    expect(await store.ledger.netWorth("2026-04-01")).toEqual({ assetsMinor: 50000, liabilitiesMinor: 0, netWorthMinor: 50000 });
    const card = (await store.ledger.accounts()).find(a => a.name === "Card")!;
    await store.ledger.updateAccount(card.id, { openingBalanceCents: null });
    expect((await store.ledger.account(card.id)).openingBalanceSource).toBe("unknown");
    await expect(store.ledger.netWorth("2026-04-01")).rejects.toThrow("balance is unknown");
    // Excluding the unknown account from net worth makes the total complete again.
    await store.ledger.updateAccount(card.id, { includeInNetWorth: false });
    expect(await store.ledger.netWorth("2026-04-01")).toEqual({ assetsMinor: 50000, liabilitiesMinor: 0, netWorthMinor: 50000 });
    expect(known.id).toBeGreaterThan(0);
  } finally { db.close(); }
});

