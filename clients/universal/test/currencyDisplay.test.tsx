// @vitest-environment jsdom
// Currency Display (docs/architecture/multi-currency-ledger.md §7): the shared table's single / multi rendering,
// the drawer's native balances, the form choice, and the local preference + native balances (migration 0017).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { FxSnapshot } from "@billie/finance-core";
import { CurrencyBalanceCell, CurrencyDisplayChoice, NativeBalanceList, shownDecimal } from "../src/accounts/CurrencyBalances";
import type { AccountRow } from "../src/accounts/model";
import { multiCurrencyMessages } from "../src/i18n/multiCurrency";
import { consolidate, localNativeBalances, readCurrencyDisplayModes, setCurrencyDisplayMode } from "../src/services/currencyDisplay";
import { newStore } from "./helpers";

afterEach(cleanup);

function row(patch: Partial<AccountRow> = {}): AccountRow {
  return {
    id: "1", name: "CMB Debit", institution: null, last4: null, type: "checking", liability: false, currency: "CNY", balance: 100_000,
    archived: false, includeInNetWorth: true, origin: "manual", confirmedOn: null, confirmedBy: null, lastEntryOn: null, statementDiffers: false,
    creditLimit: null, sortOrder: 1, canDelete: true,
    currencies: [{ currency: "CNY", native_balance: "1000.00", primary: true, observed_on: null }, { currency: "USD", native_balance: "50.00", primary: false, observed_on: "2026-11-30" }],
    consolidated: { amount: "1360.00", currency: "CNY", complete: true, market: true }, currency_display: "single", ...patch,
  };
}

const sheet: FxSnapshot = { id: "fixture", base: "USD", provider: "Fixture", effective_on: "2026-11-29", rates: { USD: "1", CNY: "7.2" }, observed_on: {},
  fetched_at: "2026-11-29T22:00:00Z", published_at: null, rate_type: "daily_reference" };

describe("shared accounts table", () => {
  it("Single Currency shows one consolidated value labelled as converted, not the native lines", () => {
    const { container } = render(<CurrencyBalanceCell row={row()} locale="en" hidden={false} />);
    expect(container.querySelectorAll(".mc-native")).toHaveLength(0);
    expect(container.querySelector(".mc-converted")!.textContent).toMatch(/≈ CN¥1,360\.00 Converted/);
    expect(container.textContent).toContain("+1 currencies");
  });

  it("Multi-Currency shows each native balance on its own line plus the consolidated value", () => {
    const { container } = render(<CurrencyBalanceCell row={row({ currency_display: "multi" })} locale="en" hidden={false} />);
    const lines = [...container.querySelectorAll(".mc-native")].map((n) => n.textContent);
    expect(lines).toEqual(["CN¥1,000.00 Native balance", "$50.00 Native balance"]);
    expect(container.querySelector(".mc-converted")!.textContent).toContain("≈ CN¥1,360.00");
  });

  it("keeps the liability sign convention and shows a dash for unknown values, never 0", () => {
    const card = row({ liability: true, currency_display: "multi", currencies: [{ currency: "CNY", native_balance: "-725.00", primary: true, observed_on: null },
      { currency: "USD", native_balance: null, primary: false, observed_on: null }], consolidated: { amount: null, currency: "CNY", complete: false, market: false } });
    const { container } = render(<CurrencyBalanceCell row={card} locale="en" hidden={false} />);
    const lines = [...container.querySelectorAll(".mc-line")].map((n) => n.textContent);
    expect(lines[0]).toContain("CN¥725.00");
    expect(lines[1]).toContain("—");
    expect(lines[2]).toContain("—");
    expect(container.textContent).not.toMatch(/[^\d]0\.00/);
    expect(shownDecimal("-0.00", true)).toBe("0.00");
    expect(shownDecimal("12.50", true)).toBe("-12.50");
  });

  it("leaves single-currency accounts to the table's own rendering", () => {
    const { container } = render(<CurrencyBalanceCell row={row({ currencies: [{ currency: "CNY", native_balance: "1000.00", primary: true, observed_on: null }] })} locale="en" hidden={false} />);
    expect(container.innerHTML).toBe("");
  });

  it("lists the native balances in the account details in either mode", () => {
    render(<NativeBalanceList row={row()} locale="zh-CN" hidden={false} date={(iso) => iso} />);
    expect(screen.getByRole("heading", { name: "各币种余额" })).toBeTruthy();
    expect(screen.getAllByText("原币余额", { exact: false })).toHaveLength(2);
    expect(screen.getByText("折算")).toBeTruthy();
  });

  it("offers the two Currency Display choices with their descriptions and no multiple-currency checkbox", () => {
    const onChange = vi.fn();
    const { container } = render(<CurrencyDisplayChoice value="single" onChange={onChange} locale="en" />);
    expect(screen.getByRole("group", { name: "Currency Display" })).toBeTruthy();
    expect(screen.getByText("Display a consolidated value in the selected currency.")).toBeTruthy();
    expect(screen.getByText("Display individual currency balances and a consolidated value.")).toBeTruthy();
    expect(container.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
    fireEvent.click(screen.getByRole("radio", { name: /Multi-Currency/ }));
    expect(onChange).toHaveBeenCalledWith("multi");
  });

  it("has every string in every supported locale", () => {
    const keys = (value: object, prefix = ""): string[] => Object.entries(value).flatMap(([k, v]) => (typeof v === "object" ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
    const expected = keys(multiCurrencyMessages.en).sort();
    for (const [locale, copy] of Object.entries(multiCurrencyMessages)) {
      expect(keys(copy).sort(), locale).toEqual(expected);
      for (const text of Object.values(copy.display)) expect(text.trim(), locale).not.toBe("");
    }
  });
});

describe("local Currency Display storage and native balances", () => {
  it("writes only the preference row and reads it back", async () => {
    const { db, store } = await newStore();
    try {
      await store.ledger.setBookCurrency("CNY");
      const account = await store.ledger.createAccount({ name: "CMB Debit", type: "checking", currency: "CNY", openingBalanceCents: 100_000 });
      const before = await store.sql.select("SELECT * FROM accounts ORDER BY id");
      expect((await readCurrencyDisplayModes(store.sql)).get(account.id)).toBeUndefined();
      await setCurrencyDisplayMode(store.sql, account.id, "multi");
      await setCurrencyDisplayMode(store.sql, account.id, "multi");
      expect((await readCurrencyDisplayModes(store.sql)).get(account.id)).toBe("multi");
      expect(await store.sql.select("SELECT * FROM accounts ORDER BY id")).toEqual(before);
      await expect(setCurrencyDisplayMode(store.sql, 9999, "single")).rejects.toThrow("invalid_account");
      await expect(setCurrencyDisplayMode(store.sql, account.id, "both" as never)).rejects.toThrow("invalid_mode");
    } finally { db.close(); }
  });

  it("builds native balances from observations and posted rows, never from pending ones, and consolidates at market", async () => {
    const { db, store } = await newStore();
    try {
      await store.ledger.setBookCurrency("CNY");
      const account = await store.ledger.createAccount({ name: "CMB Debit", type: "checking", currency: "CNY", openingBalanceCents: 100_000 });
      await store.sql.execute("INSERT INTO fx_currency_balances(account_id,currency,amount,observed_on) VALUES (?,?,?,?)", [account.id, "USD", "50.00", "2026-11-20"]);
      const [posted] = await store.ledger.createEntry({ kind: "income", amountCents: 1_000, occurredOn: "2026-11-25", accountId: account.id, category: "Uncategorized", description: "USD IN" });
      const [pending] = await store.ledger.createEntry({ kind: "income", amountCents: 9_000, occurredOn: "2026-11-26", accountId: account.id, category: "Uncategorized", description: "USD PENDING" });
      await store.sql.execute("UPDATE transactions SET currency='USD' WHERE id=?", [posted]);
      await store.sql.execute("UPDATE transactions SET currency='USD', bank_posting_status='pending', settlement_status='unsettled' WHERE id=?", [pending]);
      const natives = (await localNativeBalances(store.sql, [{ id: account.id, currency: "CNY", balanceCents: 100_000 }], "2026-11-30")).get(account.id)!;
      expect(natives).toEqual([
        { currency: "CNY", native_balance: "1000.00", primary: true, observed_on: null },
        { currency: "USD", native_balance: "60.00", primary: false, observed_on: "2026-11-20" },
      ]);
      expect(consolidate(natives, "CNY", "2026-11-30", sheet)).toEqual({ amount: "1432.00", currency: "CNY", complete: true, market: true });
      expect(consolidate(natives, "CNY", "2026-11-30", null)).toMatchObject({ amount: null, complete: false });
      expect(consolidate([{ currency: "CNY", native_balance: null, primary: true, observed_on: null }], "CNY", "2026-11-30", sheet).amount).toBeNull();
    } finally { db.close(); }
  });
});
