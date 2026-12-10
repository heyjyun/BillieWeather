import { afterEach, expect, it, vi } from "vitest";
import { fetchWebData } from "../src/services/webSync";

const summary = { currency: "USD" as const, version: "1", statement_count: 2, transaction_count: 0, statement_page_size: 2000 };
const statement = (id: number) => ({
  id, filename: id + ".csv", currency: "USD", sha256: "fixture-" + id, transaction_count: 0,
  closing_balance: null, closing_balance_on: null, imported_at: "2026-01-01T00:00:00Z",
});

function stubStatements(next: number) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input).split("/finance").at(-1);
    switch (path) {
      case "/statements?after_id=0": return Response.json({ statements: [statement(3)], next_after_id: next });
      case "/statements?after_id=3": return Response.json({ statements: [statement(6)], next_after_id: null });
      case "/rules": return Response.json({ rules: [] });
      case "/categories": return Response.json({ categories: [] });
      case "/transactions?after_id=0": return Response.json({ transactions: [], next_after_id: null });
      default: throw Error(path);
    }
  });
}

afterEach(() => vi.restoreAllMocks());

it("downloads every statement page in order", async () => {
  stubStatements(3);
  const result = await fetchWebData("fixture", summary);
  expect(result.statements.map(row => row.remoteId)).toEqual([3, 6]);
});

it("rejects an invalid statement cursor before returning partial data", async () => {
  const fetch = stubStatements(8);
  await expect(fetchWebData("fixture", summary)).rejects.toMatchObject({ code: "unknown" });
  expect(fetch.mock.calls.map(([url]) => String(url)).some(url => url.includes("/transactions?"))).toBe(false);
});
