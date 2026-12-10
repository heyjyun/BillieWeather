import { afterEach, expect, it, vi } from "vitest";
import { deleteCloudDatabase } from "../src/services/cloudManage";
import { AccountError } from "../src/services/account";

// Deleting the cloud database needs a recent proof (docs/architecture/account-reauthentication.md): the password
// travels in the JSON body, never in the address, and a 403 keeps the server's reason for the Data page.
afterEach(() => vi.unstubAllGlobals());

it("sends the typed password in the body of the delete, not in the address", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ deleted: {} }));
  vi.stubGlobal("fetch", fetcher);
  await deleteCloudDatabase("app-token", "correct horse");
  const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
  expect(url.endsWith("/api/client/v1/finance?confirm=delete")).toBe(true);
  expect(url).not.toContain("correct");
  expect(init.method).toBe("DELETE");
  expect(init.body).toBe(JSON.stringify({ current_password: "correct horse" }));
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer app-token");
});

it.each(["reauthentication_required", "wrong_password", "locked"])("a refused proof (%s) is reported with its reason", async (reason) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ error: reason, methods: ["password"] }, { status: 403 })));
  const error = await deleteCloudDatabase("app-token", "x").catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AccountError);
  expect((error as AccountError).message).toBe(reason);
  expect((error as AccountError).status).toBe(403);
});
