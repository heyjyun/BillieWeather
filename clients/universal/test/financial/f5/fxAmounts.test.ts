// Native foreign-currency accounts (Stage F, F5): each account keeps its own currency and its amounts are
// converted to the ledger's storage cents exactly, by string-based decimal parsing at the currency's ISO 4217
// exponent (JPY/KRW 0, USD 2, BHD/KWD 3). Never a float, never a silent rounding. Synthetic values only.
import { BackendError, type NewAccount } from "../../../src/accounts/backend";
import { bookAccountBackend } from "../../../src/accounts/bookAccountBackend";
import { exactStorageCents, localBackend } from "../../../src/accounts/localBackend";
import type { AccountInput } from "../../../src/services/ledger";

type Options = Parameters<typeof localBackend>[0];

function fakeLedger() {
  const created: Array<{ inputs: AccountInput[]; batch: unknown }> = [];
  let id = 0;
  const ledger = {
    createAccounts: vi.fn(async (inputs: AccountInput[], _actor?: string, batch?: unknown) => {
      created.push({ inputs, batch });
      return inputs.map((input) => ({ id: ++id, ...input })) as never;
    }),
    updateAccount: vi.fn(), setAccountArchived: vi.fn(), adjustBalance: vi.fn(), userInstitutions: vi.fn(async () => []),
    accountCategories: vi.fn(async () => []), restoreAccountCategoryDefaults: vi.fn(async () => {}), dimensions: vi.fn(async () => []),
  } as unknown as Options["ledger"];
  return { ledger, created };
}
const options = (ledger: Options["ledger"], primary = "USD"): Options => ({ ledger, rows: () => [], today: () => "2026-12-03", primary: () => primary, refresh: async () => {} });
const account = (over: Partial<NewAccount>): NewAccount => ({ name: "Synthetic", type: "checking", currency: "USD", institution: "", last4: "", amount: "", date: "", ...over });

describe("exactStorageCents: string decimals at the currency's own precision", () => {
  it.each([
    ["JPY", "1200", 120_000], ["JPY", "1,234,567", 123_456_700], ["KRW", "50000", 5_000_000], ["KRW", "１２３", 12_300],
    ["USD", "1234.56", 123_456], ["USD", "0.1", 10], ["USD", "12.340", 1_234], ["USD", "-5.25", -525], ["USD", "1 234.50", 123_450],
    ["BHD", "1.230", 123], ["KWD", "10.500", 1_050], ["EUR", "0.07", 7],
  ])("%s %s -> %i storage cents", (currency, text, cents) => {
    expect(exactStorageCents(text, currency)).toBe(cents);
  });

  it("is exact where floats are not (0.29 * 100 = 28.999999999999996)", () => {
    expect(0.29 * 100).not.toBe(29);
    expect(exactStorageCents("0.29", "USD")).toBe(29);
    expect(exactStorageCents("4503599627370.49", "USD")).toBe(450_359_962_737_049);
  });

  it.each([
    ["JPY", "1200.5", "decimals in a zero-decimal currency"], ["KRW", "100.01", "decimals in a zero-decimal currency"],
    ["USD", "12.345", "more decimals than the currency has"], ["BHD", "1.234", "a fils the ledger's scale of 2 cannot hold"],
    ["USD", "4,20", "a decimal comma is not guessed"], ["USD", "12abc", "not a number"], ["USD", "1e3", "exponent notation"],
  ])("%s %s is refused (%s), never rounded", (currency, text) => {
    expect(() => exactStorageCents(text, currency)).toThrow(BackendError);
  });

  it("empty means unknown", () => {
    expect(exactStorageCents("", "USD")).toBeNull();
    expect(exactStorageCents(undefined, "JPY")).toBeNull();
    expect(exactStorageCents("  ", "JPY")).toBeNull();
  });
});

describe("bookAccountBackend: manual, text and screenshot accounts in their own currency", () => {
  it("a JPY savings account, a JPY card and CNY/EUR accounts in a USD book keep their currencies and exact amounts", async () => {
    const { ledger, created } = fakeLedger();
    const backend = bookAccountBackend(options(ledger));
    await backend.createAccounts([
      account({ name: "Yen savings", type: "savings", currency: "JPY", amount: "1200", date: "2026-12-01" }),
      account({ name: "Yen card", type: "credit_card", currency: "JPY", amount: "35,000", creditLimit: "500000" }),
      account({ name: "Yuan account", type: "checking", currency: "CNY", amount: "12.340" }),
      account({ name: "Dollar account", type: "checking", currency: "USD", amount: "1234.56" }),
    ], "manual", "key-1");
    const [batch] = created;
    expect(batch.inputs.map((input) => [input.currency, input.openingBalanceCents, input.creditLimitCents])).toEqual([
      ["JPY", 120_000, null], ["JPY", -3_500_000, 50_000_000], ["CNY", 1_234, null], ["USD", 123_456, null],
    ]);
    // Typed by hand: an opening balance, not a dated snapshot; no batch receipt.
    expect(batch.inputs.every((input) => input.balanceSnapshot === false)).toBe(true);
    expect(batch.batch).toBeUndefined();
  });

  it("refuses the whole batch before anything is written when one amount is not exact", async () => {
    const { ledger, created } = fakeLedger();
    const backend = bookAccountBackend(options(ledger));
    await expect(backend.createAccounts([
      account({ name: "OK", currency: "USD", amount: "10.00" }), account({ name: "Yen", currency: "JPY", amount: "1200.50" }),
    ], "text", "key-2")).rejects.toMatchObject({ kind: "invalid" });
    await expect(backend.createAccounts([account({ name: "Euro", currency: "EUR", amount: "1.234" })], "manual", "key-3")).rejects.toMatchObject({ kind: "invalid" });
    expect(created).toEqual([]);
  });

  it("a currency the ledger cannot store (KRW, BHD are not in CURRENCIES) is refused, not converted", async () => {
    const { ledger, created } = fakeLedger();
    const backend = bookAccountBackend(options(ledger));
    for (const currency of ["KRW", "BHD", "KWD"]) {
      await expect(backend.createAccounts([account({ name: currency, currency, amount: "100" })], "manual", `key-${currency}`)).rejects.toMatchObject({ kind: "invalid" });
    }
    expect(created).toEqual([]);
  });

  it("reviewed text: a keyed batch with the reviewed provenance", async () => {
    const { ledger, created } = fakeLedger();
    await bookAccountBackend(options(ledger)).createAccounts([
      { ...account({ name: "Yen savings", currency: "JPY", amount: "1000000" }), origins: { name: "edited", currency: "text", amount: "text" } },
    ], "text", "key-4");
    expect(created[0].inputs[0]).toMatchObject({ currency: "JPY", openingBalanceCents: 100_000_000, balanceSnapshot: true });
    expect(created[0].batch).toEqual({ key: "key-4", source: "text", origins: [{ name: "edited", currency: "text", amount: "text" }] });
  });

  it("a reviewed screenshot in a foreign currency is saved in that currency (it was refused before), with screenshot provenance", async () => {
    const { ledger, created } = fakeLedger();
    await bookAccountBackend(options(ledger)).createAccounts([
      { ...account({ name: "Yen card", type: "credit_card", currency: "JPY", amount: "45000" }), origins: { amount: "text", name: "edited" } },
    ], "screenshot", "key-5");
    expect(created[0].inputs[0]).toMatchObject({ currency: "JPY", openingBalanceCents: -4_500_000, balanceSnapshot: true });
    expect(created[0].batch).toEqual({ key: "key-5", source: "screenshot", origins: [{ amount: "screenshot", name: "edited" }] });
  });
});

describe("localBackend (single-currency book): exact, never Math.round", () => {
  it("converts the book currency exactly and refuses extra precision instead of rounding it", async () => {
    const { ledger, created } = fakeLedger();
    const backend = localBackend(options(ledger, "USD"));
    await backend.createAccounts([account({ name: "Checking", amount: "0.29", creditLimit: "1,000.10" })], "manual", "k1");
    expect(created[0].inputs[0]).toMatchObject({ openingBalanceCents: 29, creditLimitCents: 100_010 });
    await expect(backend.createAccounts([account({ name: "Rounded", amount: "10.005" })], "manual", "k2")).rejects.toMatchObject({ kind: "invalid" });
    expect(created).toHaveLength(1);
  });

  it("a yen book stores ¥1200 as 120000 storage cents and refuses ¥1200.5", async () => {
    const { ledger, created } = fakeLedger();
    const backend = localBackend(options(ledger, "JPY"));
    await backend.createAccounts([account({ name: "Wallet", type: "cash", currency: "JPY", amount: "1200" })], "manual", "k3");
    expect(created[0].inputs[0].openingBalanceCents).toBe(120_000);
    await expect(backend.createAccounts([account({ name: "Half yen", type: "cash", currency: "JPY", amount: "1200.5" })], "manual", "k4")).rejects.toBeInstanceOf(BackendError);
  });
});
