import { afterEach, expect, it, vi } from "vitest";
import { API_ORIGIN } from "../src/services/account";
import { cloudRecurringMatches } from "../src/services/cloudRecurringMatches";
import { cloudSettlementReview } from "../src/services/cloudSettlements";

afterEach(() => vi.unstubAllGlobals());

it("fetches a cloud page without a body, and submits only the chosen settlement command", async () => {
  const page = { entries: [], settlements: [], next_before: null };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(page));
  vi.stubGlobal("fetch", fetch);
  const command = { decision: "confirm", id: 5, revision: "row-version", link: 7, source_revision: "source-version" } as const;
  expect(await cloudSettlementReview("test-token", undefined, 9)).toEqual(page);
  expect(await cloudSettlementReview("test-token", command)).toEqual(page);
  expect(fetch).toHaveBeenCalledTimes(2);
  const [[readUrl, read], [writeUrl, write]] = fetch.mock.calls;
  expect(readUrl).toBe(`${API_ORIGIN}/api/client/v1/finance/settlements?before=9`);
  expect(writeUrl).toBe(`${API_ORIGIN}/api/client/v1/finance/settlements`);
  expect(read?.method).toBe("GET");
  expect(read?.body).toBeUndefined();
  expect(write?.method).toBe("POST");
  expect(JSON.parse(String(write?.body))).toEqual(command);
  for (const init of [read, write]) {
    expect(init).toMatchObject({ credentials: "omit", cache: "no-store", redirect: "error", headers: { Authorization: "Bearer test-token" } });
  }
});

it("recurring decisions contain the selected cloud identifiers and omit descriptive financial data", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ suggestions: [], linked: [] }));
  vi.stubGlobal("fetch", fetch);
  await cloudRecurringMatches("test-token");
  await cloudRecurringMatches("test-token", "unlink", {
    rule: 1, name: "Rent", on: "2026-12-03", primary: 2, companions: [3], description: "Private", amount: "52", revision: "v2",
  });
  const [[url, read], [writeUrl, write]] = fetch.mock.calls;
  expect(url).toBe(`${API_ORIGIN}/api/client/v1/finance/recurring-matches`);
  expect(writeUrl).toBe(url);
  expect(read?.method).toBe("GET");
  expect(read?.body).toBeUndefined();
  expect(write).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store", redirect: "error" });
  expect(JSON.parse(String(write?.body))).toEqual({ decision: "unlink", rule: 1, on: "2026-12-03", primary: 2, companions: [3], revision: "v2" });
});
