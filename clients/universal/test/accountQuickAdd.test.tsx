// @vitest-environment jsdom
// Quick Add Account (src/accounts/QuickAdd.tsx): example placeholders are hints only, the default currency is
// preselected and editable, an empty balance stays unknown, and nothing calls AI.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QuickAdd } from "../src/accounts/QuickAdd";
import { pageCopy } from "../src/accounts/pageMessages";
import type { AccountBackend } from "../src/accounts/backend";

afterEach(cleanup);
const typeNames = { checking: "Checking", savings: "Savings", credit_card: "Credit card" };
const groups = { liquid: ["checking", "savings"], liabilities: ["credit_card"] };
const groupNames = { liquid: "Liquid", liabilities: "Liabilities" };

function setup(locale = "en") {
  const backend = { preview: vi.fn(), execute: vi.fn(), createAccounts: vi.fn(async () => ({ ids: ["9"] })), refresh: vi.fn(async () => {}), ai: { available: true, consented: true, interpret: vi.fn() } };
  const onAdded = vi.fn();
  const onClose = vi.fn();
  render(<QuickAdd copy={pageCopy(locale)} locale={locale} currency="EUR" currencies={["EUR", "USD", "JPY"]} typeNames={typeNames} groups={groups} groupNames={groupNames}
    today="2026-11-28" backend={backend as unknown as AccountBackend} onClose={onClose} onAdded={onAdded} other={{ billie: vi.fn(), statement: vi.fn() }} />);
  return { backend, onAdded, onClose };
}

it("shows example placeholders with visible labels, in the person's language", () => {
  setup("zh-CN");
  expect(screen.getByPlaceholderText("例如：日常储蓄")).toBeTruthy();
  expect(screen.getByPlaceholderText("例如：招商银行、Chase")).toBeTruthy();
  expect(screen.getByLabelText("账户名称")).toBeTruthy();
});

it("never submits a placeholder, keeps an empty balance unknown and uses the preselected currency", async () => {
  const { backend, onAdded } = setup();
  const select = document.querySelector<HTMLSelectElement>(".qa-form select")!;
  fireEvent.change(select, { target: { value: "savings" } });
  fireEvent.submit(document.querySelector("form")!);
  await waitFor(() => expect(backend.createAccounts).toHaveBeenCalled());
  const [[rows, source]] = backend.createAccounts.mock.calls as unknown as [[Array<Record<string, string>>, string]];
  expect(source).toBe("manual");
  expect(rows[0].currency).toBe("EUR");
  expect(rows[0].amount).toBe("");
  expect(JSON.stringify(rows)).not.toMatch(/e\.g\.|Everyday Savings|HSBC|5,000|1234/);
  expect(backend.ai.interpret).not.toHaveBeenCalled();
  await waitFor(() => expect(onAdded).toHaveBeenCalled());
});

it("requires a type before saving, and closes with the X", () => {
  const { backend, onClose } = setup();
  fireEvent.submit(document.querySelector("form")!);
  expect(backend.createAccounts).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: pageCopy("en").quick.close }));
  expect(onClose).toHaveBeenCalled();
});
