// @vitest-environment jsdom
// Reviewed field provenance ("origins") travels from the reviewed plan to the saved batch record: the assistant
// forwards `CaptureRow.origins` (fromCaptureRow), the website backend sends it to AccountCapture (d3da1978),
// and the desktop ledger stores it with its batch receipt (localBackend batch context). Mirrors the Rails system
// test test/system/finance_assistant_test.rb. Mocked backend or in-memory SQLite; synthetic data only.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { WEB_PRODUCT } from "@billie/commands";
import { AccountAssistant } from "../src/accounts/AccountAssistant";
import { pageCopy } from "../src/accounts/pageMessages";
import type { AccountBackend, NewAccount } from "../src/accounts/backend";
import { batchOrigins, localBackend } from "../src/accounts/localBackend";
import { newStore } from "./helpers";

afterEach(cleanup);

const typeNames = { checking: "Checking", savings: "Savings", credit_card: "Credit card", cash: "Cash", payment_app: "Payment app", loan: "Loan", investment: "Investment", other: "Other" };
const groups = { liquid: ["checking", "savings", "cash", "payment_app"], financial: ["investment"], liabilities: ["credit_card", "loan"], other: ["other"] };
const groupNames = { liquid: "Liquid", financial: "Financial", liabilities: "Liabilities", other: "Other" };
const key = "f0564110-cb23-4cc4-bf96-40be7c3a12ae";

it("the reviewed plan's provenance reaches createAccounts: an edited name is 'edited', stated facts are 'text'", async () => {
  const backend = {
    preview: vi.fn(), refresh: vi.fn(async () => {}), execute: vi.fn(),
    createAccounts: vi.fn(async (rows: NewAccount[]) => ({ ids: rows.map((_, i) => String(100 + i)) })),
  };
  render(<AccountAssistant copy={pageCopy("en")} env={{ rows: [], typeNames, typeOrder: Object.keys(typeNames), currency: "USD", locale: "en", product: WEB_PRODUCT, tenant: "t", today: "2026-12-02" }}
    backend={backend as unknown as AccountBackend} groups={groups} groupNames={groupNames} currencies={["USD", "EUR"]} learningKey="origins" empty={false}
    methods={{ statement: vi.fn(), manual: vi.fn() }} money={(minor, currency) => `${currency} ${(minor / 100).toFixed(2)}`}
    initialText="A Chase credit card with $500 outstanding and an Alipay wallet" />);
  fireEvent.submit(document.querySelector("form.ba-input-row")!);
  const chase = (await screen.findAllByRole("group")).find((fieldset) => /Chase/i.test(fieldset.textContent ?? "") && fieldset.matches("fieldset.ba-proposal"))!;
  fireEvent.change(within(chase).getByLabelText("Account name"), { target: { value: "My reviewed card" } });
  fireEvent.click(screen.getByRole("button", { name: "Create 2 account(s)" }));
  await waitFor(() => expect(backend.createAccounts).toHaveBeenCalledTimes(1));
  const [rows, source] = backend.createAccounts.mock.calls[0] as unknown as [NewAccount[], string];
  expect(source).toBe("text");
  const card = rows.find((row) => row.name === "My reviewed card")!;
  expect(card.origins).toBeDefined();
  expect([card.origins!.name, card.origins!.currency, card.origins!.amount]).toEqual(["edited", "text", "text"]);
  expect(Object.keys(card.origins!).every((field) => ["name", "type", "institution", "currency", "amount", "date", "last4"].includes(field))).toBe(true);
});

describe("localBackend batch context", () => {
  it("translates the stated 'text' origin to a screenshot source and leaves the rest alone", () => {
    const rows = [{ origins: { name: "edited", amount: "text" } }, {}] as NewAccount[];
    expect(batchOrigins(rows, "text")).toEqual({ origins: [{ name: "edited", amount: "text" }, {}] });
    expect(batchOrigins(rows, "screenshot")).toEqual({ origins: [{ name: "edited", amount: "screenshot" }, {}] });
    expect(batchOrigins([{}, {}] as NewAccount[], "text")).toEqual({});
  });

  it.each(["text", "screenshot"] as const)("stores the origins with the %s batch receipt in the device ledger", async (source) => {
    const { db, store } = await newStore();
    try {
      await store.ledger.setBookCurrency("USD");
      const backend = localBackend({ ledger: store.ledger, credit: store.credit, rows: () => [], today: () => "2026-12-02", primary: () => "USD", refresh: async () => {} });
      const row = (name: string, origins?: Record<string, string>): NewAccount => ({ name, type: "checking", currency: "USD", institution: "", last4: "", amount: "10.00", date: "2026-12-01", ...(origins ? { origins } : {}) });
      await backend.createAccounts([row("Everyday", { name: "edited", amount: "text", currency: "text" }), row("Spare")], source, key);
      const receipt = JSON.parse((await store.ledger.setting("account_capture:" + key))!);
      expect(JSON.parse(receipt.signature)[2]).toEqual([{ name: "edited", amount: source, currency: source }, {}]);
    } finally {
      db.close();
    }
  });

  it("a batch without any origins is recorded exactly as before", async () => {
    const { db, store } = await newStore();
    try {
      await store.ledger.setBookCurrency("USD");
      const backend = localBackend({ ledger: store.ledger, credit: store.credit, rows: () => [], today: () => "2026-12-02", primary: () => "USD", refresh: async () => {} });
      await backend.createAccounts([{ name: "Plain", type: "cash", currency: "USD", institution: "", last4: "", amount: "", date: "" }], "text", key);
      const receipt = JSON.parse((await store.ledger.setting("account_capture:" + key))!);
      // JSON.stringify([source, inputs, undefined]) records the absent origins as null, as before this change.
      expect(JSON.parse(receipt.signature)[2]).toBeNull();
    } finally {
      db.close();
    }
  });
});
