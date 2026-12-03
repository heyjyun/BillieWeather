// @vitest-environment jsdom
// Quick Add Account's institution/category/tags/crypto-holdings UI (accounts-redesign spec §4/§8/§9/
// §10/§13): shown only when the backend exposes `classification` (local SQLite backend only — the
// website backend does not read these NewAccount fields yet, see backend.ts/localBackend.ts).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QuickAdd } from "../src/accounts/QuickAdd";
import { pageCopy } from "../src/accounts/pageMessages";
import type { AccountBackend } from "../src/accounts/backend";

afterEach(cleanup);
const typeNames = { checking: "Checking", investment: "Investment" };
const groups = { liquid: ["checking"], financial: ["investment"] };
const groupNames = { liquid: "Liquid", financial: "Financial" };

function setup() {
  const backend = {
    preview: vi.fn(), execute: vi.fn(), createAccounts: vi.fn(async () => ({ ids: ["9"] })), refresh: vi.fn(async () => {}),
    classification: {
      institutionNames: vi.fn(async () => ["Chase", "My Credit Union"]),
      categories: vi.fn(async () => [{ id: 1, name: null, builtInKey: "liquid", parentId: null }, { id: 2, name: "Family", builtInKey: null, parentId: null }]),
      tags: vi.fn(async () => [{ id: 5, name: "Joint" }]),
    },
  };
  const onAdded = vi.fn();
  render(<QuickAdd copy={pageCopy("en")} locale="en" currency="USD" currencies={["USD", "EUR"]} typeNames={typeNames} groups={groups} groupNames={groupNames}
    today="2026-11-28" backend={backend as unknown as AccountBackend} onClose={vi.fn()} onAdded={onAdded} other={{ billie: vi.fn(), statement: vi.fn() }} />);
  return { backend, onAdded };
}

async function lastRow(backend: { createAccounts: ReturnType<typeof vi.fn> }) {
  await waitFor(() => expect(backend.createAccounts).toHaveBeenCalled());
  const [[rows]] = backend.createAccounts.mock.calls as unknown as [[Array<Record<string, unknown>>]];
  return rows[0];
}

it("resolves a typed institution that exactly matches a global name to globalInstitutionId", async () => {
  const { backend } = setup();
  await waitFor(() => expect(screen.getByPlaceholderText("e.g. Chase, HSBC")).toBeTruthy());
  fireEvent.change(screen.getByPlaceholderText("e.g. Chase, HSBC"), { target: { value: "Chase" } });
  fireEvent.change(document.querySelector<HTMLSelectElement>(".qa-form select")!, { target: { value: "checking" } });
  fireEvent.submit(document.querySelector("form")!);
  const row = await lastRow(backend);
  expect(row.globalInstitutionId).toBe("chase");
  expect(row.institutionPick).toBeUndefined();
});

it.each(["My Credit Union", "ZXQ Local Member Bank"])("keeps ambiguous or unknown institution %s as a personal pick", async (label) => {
  const { backend } = setup();
  await waitFor(() => expect(screen.getByPlaceholderText("e.g. Chase, HSBC")).toBeTruthy());
  fireEvent.change(screen.getByPlaceholderText("e.g. Chase, HSBC"), { target: { value: label } });
  fireEvent.change(document.querySelector<HTMLSelectElement>(".qa-form select")!, { target: { value: "checking" } });
  fireEvent.submit(document.querySelector("form")!);
  const row = await lastRow(backend);
  expect(row.institutionPick).toBe(label);
  expect(row.globalInstitutionId).toBeUndefined();
});

it("sends an explicit category pick and selected tags", async () => {
  const { backend } = setup();
  await waitFor(() => expect(screen.getByText("Family")).toBeTruthy());
  fireEvent.change(document.querySelector<HTMLSelectElement>(".qa-form select")!, { target: { value: "checking" } });
  fireEvent.change(screen.getByText("Family").closest("select")!, { target: { value: "2" } });
  fireEvent.change(screen.getByText("Joint").closest("select")!, { target: { value: ["5"] } });
  fireEvent.submit(document.querySelector("form")!);
  const row = await lastRow(backend);
  expect(row.accountCategoryId).toBe(2);
  expect(row.tagIds).toEqual([5]);
});

it("shows crypto fields only for an investment account and omits incomplete holding rows", async () => {
  const { backend } = setup();
  await waitFor(() => expect(screen.getByText("Family")).toBeTruthy());
  fireEvent.change(document.querySelector<HTMLSelectElement>(".qa-form select")!, { target: { value: "investment" } });
  expect(screen.getByText("Crypto Holdings")).toBeTruthy();
  fireEvent.click(screen.getByText("+ Add Asset"));
  fireEvent.submit(document.querySelector("form")!);
  const row = await lastRow(backend);
  expect(row.cryptoHoldings).toBeUndefined();
});

it("sends a chosen crypto kind and a completed holding row", async () => {
  const { backend } = setup();
  await waitFor(() => expect(screen.getByText("Family")).toBeTruthy());
  fireEvent.change(document.querySelector<HTMLSelectElement>(".qa-form select")!, { target: { value: "investment" } });
  const cryptoKindSelect = screen.getByText("Not a crypto account").closest("select")!;
  fireEvent.change(cryptoKindSelect, { target: { value: "self_custody" } });
  fireEvent.click(screen.getByText("+ Add Asset"));
  const holdingRow = document.querySelector(".qa-crypto-row")!;
  fireEvent.change(holdingRow.querySelector("select")!, { target: { value: "btc" } });
  fireEvent.change(holdingRow.querySelector("input")!, { target: { value: "0.5" } });
  fireEvent.submit(document.querySelector("form")!);
  const row = await lastRow(backend);
  expect(row.cryptoKind).toBe("self_custody");
  expect(row.cryptoHoldings).toEqual([{ cryptoAssetId: "btc", quantity: "0.5" }]);
});
