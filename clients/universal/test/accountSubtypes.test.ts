// Two-level account taxonomy (Liquid / Financial / Liabilities / Other): refined types are stored as an
// account_subtype beside the unchanged base type, so existing accounts keep their exact meaning.
import { ACCOUNT_GROUPS, ACCOUNT_SUBTYPES, ACCOUNT_TYPES, DISPLAY_TYPES, displayType, splitType } from "@billie/finance-core";
import { isDebt, proposeAccounts } from "../../../public/account-capture.mjs";
import { newStore } from "./helpers";

it("lists every type once, in the owner's groups, and every subtype names a real base type", () => {
  expect(ACCOUNT_GROUPS).toEqual({
    liquid: ["checking", "savings", "cash", "payment_app", "term_deposit"],
    financial: ["investment", "receivable", "retirement"],
    liabilities: ["credit_card", "mortgage", "auto_loan", "personal_loan", "loan"],
    other: ["other", "custom"],
  });
  expect(new Set(DISPLAY_TYPES).size).toBe(DISPLAY_TYPES.length);
  for (const base of ACCOUNT_TYPES) expect(DISPLAY_TYPES).toContain(base);
  for (const [subtype, base] of Object.entries(ACCOUNT_SUBTYPES)) {
    expect(ACCOUNT_TYPES).toContain(base);
    expect(splitType(subtype as keyof typeof ACCOUNT_SUBTYPES)).toEqual({ type: base, subtype });
  }
  expect(displayType("savings", "mortgage")).toBe("savings"); // a subtype that does not fit is ignored
});

it("stores a refined type as base + subtype, keeps liability semantics, and never reclassifies plain accounts", async () => {
  const { db, store } = await newStore();
  const [plain] = await store.ledger.createAccounts([{ name: "Old loan", type: "loan", currency: "USD" }]);
  const [home] = await store.ledger.createAccounts([{ name: "Home", type: "mortgage", currency: "USD", openingBalanceCents: -25000000 }]);
  expect(plain).toMatchObject({ type: "loan", subtype: null, displayType: "loan", accountClass: "liability" });
  expect(home).toMatchObject({ type: "loan", subtype: "mortgage", displayType: "mortgage", accountClass: "liability" });
  expect(db.exec("SELECT account_type, account_subtype FROM accounts ORDER BY id")[0].values).toEqual([["loan", null], ["loan", "mortgage"]]);

  const retyped = await store.ledger.updateAccount(home.id, { type: "auto_loan" });
  expect(retyped).toMatchObject({ type: "loan", subtype: "auto_loan" });
  const cleared = await store.ledger.updateAccount(home.id, { type: "loan" });
  expect(cleared).toMatchObject({ type: "loan", subtype: null, displayType: "loan" });
  await expect(store.ledger.updateAccount(home.id, { type: "nonsense" as never })).rejects.toMatchObject({ code: "invalid_account_type" });
  // The database refuses a subtype that does not belong to the base type.
  expect(() => db.run("UPDATE accounts SET account_subtype = 'retirement' WHERE id = ?", [home.id])).toThrow(/CHECK constraint/);
});

it("recognizes the refined types in AI capture and treats the new loans as debt", () => {
  expect(proposeAccounts("Chase mortgage $250,000").map((p) => p.type)).toEqual(["mortgage"]);
  expect(proposeAccounts("Toyota auto loan USD 12000").map((p) => p.type)).toEqual(["auto_loan"]);
  expect(proposeAccounts("Fidelity 401k 30000").map((p) => p.type)).toEqual(["retirement"]);
  expect(proposeAccounts("招商银行定期存款 5000元").map((p) => p.type)).toEqual(["term_deposit"]);
  expect(proposeAccounts("Toyota auto loan ••••1234\nCurrent balance $9,000", true)).toMatchObject([{ type: "auto_loan", amount: "9000" }]);
  expect([isDebt("mortgage"), isDebt("auto_loan"), isDebt("personal_loan"), isDebt("retirement")]).toEqual([true, true, true, false]);
});

it("groups refined types with their base type in the accounts table and overview", async () => {
  const { group } = await import("../src/overview/model");
  const row = (type: string, liability = false) => ({ type, liability }) as never;
  expect([group(row("term_deposit")), group(row("retirement")), group(row("custom")), group(row("mortgage", true))])
    .toEqual(["liquid", "financial", "other", "liabilities"]);
});
