import { AccountError } from "../src/services/account";
import { uploadStatement } from "../src/services/cloudUpload";

// Project-wide audit R3a-06: the server answers 409 both when every row is already in the cloud
// (all_duplicates) and when the book currencies differ. Only the second one is an error.
const statement = {
  filename: "card.csv", currency: "USD", sha256: "a".repeat(64), closingBalanceCents: null, closingBalanceOn: null,
  importedAt: "2026-11-01T00:00:00Z",
  rows: [{ bookedOn: "2026-10-15", description: "Store", amountCents: -3000, category: "Uncategorized", taxReview: false, excluded: false, kind: "expense", originalDescription: "STORE" }],
} as unknown as Parameters<typeof uploadStatement>[1];

function respond(status: number, body: unknown) {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

afterEach(() => vi.restoreAllMocks());

it("treats a statement whose rows are all already in the cloud as skipped, not as a currency mismatch", async () => {
  respond(409, { error: "all_duplicates", skipped: 1 });
  await expect(uploadStatement("token", statement)).resolves.toEqual({ id: null, created: false });
});

it("still reports a real currency mismatch", async () => {
  respond(409, { error: "currency_mismatch", currency: "EUR" });
  const error = await uploadStatement("token", statement).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AccountError);
  expect((error as AccountError).code).toBe("invalid");
  expect((error as AccountError).message).toBe("currency_mismatch");
});
