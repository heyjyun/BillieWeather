// @vitest-environment jsdom
import { webBackend } from "../web/accountsBackend";

afterEach(() => vi.unstubAllGlobals());

it("submits each Web Quick Add classification through the keyed account capture", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ids: [9]}));
  vi.stubGlobal("fetch", fetch);
  const backend = webBackend({preview: "", execute: "", undo: "", capture: "/app/accounts/capture", captureUndo: ""},
    {available: false, consented: false}, async () => {});
  const result = await backend.createAccounts([{name: "Wallet", type: "investment", currency: "USD", institution: "Custom", last4: "",
    amount: "", date: "", institutionPick: "Custom", newCategoryName: "Long term", tagIds: [5], newTagName: "Joint",
    cryptoKind: "exchange", cryptoHoldings: [{cryptoAssetId: "btc", quantity: "0.0000000001", costBasis: "101.43"}]}], "manual", "user-key");
  expect(result.ids).toEqual(["9"]);
  const [[url, init]] = fetch.mock.calls;
  expect(url).toBe("/app/accounts/capture");
  const body = JSON.parse(String(init?.body));
  expect(body.key).toBe("user-key");
  expect(body.rows[0].classification).toEqual({institution_name: "Custom", new_category_name: "Long term", tag_ids: [5], new_tag_name: "Joint",
    crypto_kind: "exchange", holdings: [{asset: "btc", quantity: "0.0000000001", cost_basis: "101.43"}]});
});
