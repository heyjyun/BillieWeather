// @vitest-environment jsdom
// The chooser shown when nobody is signed in, the add-account page, and Settings › Manage accounts.
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { SignedOut } from "../src/pages/SignedOut";
import { DeviceAccountsSection } from "../src/settings/accountSections";
import { ctx, installFetch, makeUser, mount, Ready, server, users } from "./multiAccountHarness";

const key = (name: string) => `id:${users[name].owner}`;
function seed(expired: string[] = []) {
  const tokens = ["a", "b"].map((name) => ({ key: key(name), token: server.token(name) }));
  sessionStorage.setItem("billie.tokens", JSON.stringify(tokens));
  localStorage.setItem("billie.accounts.v1", JSON.stringify(["a", "b"].map((name, i) => ({ key: key(name), email: users[name].email, nickname: name.toUpperCase(), lastUsed: 2 - i, status: "signedIn" }))));
  for (const name of expired) server.revoke(tokens["ab".indexOf(name)].token);
}
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); server.reset();
  ["a", "b"].forEach((name, i) => makeUser(name, i + 1, name.toUpperCase()));
  installFetch();
  vi.stubGlobal("matchMedia", undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("account chooser", () => {
  it("lists remembered accounts and switches with one click", async () => {
    seed();
    mount(<Ready><SignedOut /></Ready>);
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    expect(await screen.findByRole("heading", { name: "Choose an account" })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /b@example\.test/ })); });
    await waitFor(() => expect(ctx.current.account?.email).toBe("b@example.test"));
  });

  it("a signed-out account opens sign-in with its email filled in", async () => {
    seed(["b"]);
    mount(<Ready><SignedOut /></Ready>);
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    await waitFor(() => expect(screen.getByText("Sign in again")).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Sign in again/ })); });
    expect((await screen.findByDisplayValue("b@example.test") as HTMLInputElement).value).toBe("b@example.test");
  });
});

describe("Manage accounts", () => {
  it("lists status, explains removal never deletes anything, removes and signs out all after confirming", async () => {
    seed(["b"]);
    sessionStorage.setItem("billie.token", JSON.parse(sessionStorage.getItem("billie.tokens")!)[0].token);
    mount(<Ready><DeviceAccountsSection /></Ready>);
    await waitFor(() => expect(ctx.current.status).toBe("signedIn"));
    expect(await screen.findByText(/never deletes the account or any of its data/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/b@example.test · Signed out/)).toBeTruthy());
    expect(screen.getByText(/a@example.test · Current account/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove from this device: B" }));
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Remove from this device" })[0]); });
    await waitFor(() => expect(ctx.current.accounts.map((a) => a.email)).toEqual(["a@example.test"]));
    fireEvent.click(screen.getByRole("button", { name: "Sign out of all accounts" }));
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Sign out of all accounts" }).at(-1)!); });
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    expect(ctx.current.accounts).toEqual([]);
  });
});
