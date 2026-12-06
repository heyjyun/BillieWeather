// @vitest-environment jsdom
// Multi-Account 1.0, Mac app: remembered accounts, switching, adding, signing out. Synthetic data only.
import { act, cleanup, waitFor } from "@testing-library/react";
import { allLocalText, ctx, installFetch, makeUser, metaStored, mount, server, tokensStored, users } from "./multiAccountHarness";
import { loadToken } from "../src/services/session";
import { AccountError } from "../src/services/account";

const KEYS: Record<string, string> = {};
const key = (name: string) => `id:${users[name].owner}`;
async function signInAs(name: string) {
  await act(async () => { await ctx.current.signIn(`${name}@example.test`, "pw"); });
  await waitFor(() => expect(ctx.current.account?.email).toBe(`${name}@example.test`));
}
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); server.reset(); Object.keys(KEYS).forEach((k) => delete KEYS[k]);
  ["a", "b", "c"].forEach((name, i) => makeUser(name, i + 1));
  installFetch();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("adding accounts", () => {
  it("keeps the first account when a second signs in, and revokes nothing", async () => {
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    await signInAs("a");
    const tokenA = (await loadToken())!;
    await signInAs("b");
    expect(await loadToken()).not.toBe(tokenA);
    expect(server.revoked(tokenA)).toBe(false);
    expect(ctx.current.accounts.map((a) => [a.email, a.current])).toEqual([["b@example.test", true], ["a@example.test", false]]);
    await waitFor(() => expect(tokensStored()).toHaveLength(2));
    expect(metaStored().map((m) => m.status)).toEqual(expect.arrayContaining(["signedIn"]));
    expect(server.calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("holds several accounts and switches between them repeatedly", async () => {
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    for (const name of ["a", "b", "c"]) await signInAs(name);
    expect(ctx.current.accounts).toHaveLength(3);
    for (const name of ["a", "c", "b", "a"]) {
      await act(async () => { await ctx.current.switchAccount(key(name)); });
      expect(ctx.current.account?.email).toBe(`${name}@example.test`);
      expect(ctx.current.getToken()).toBe(await loadToken());
      expect(server.tokens.get(ctx.current.getToken()!)).toBe(name);
    }
  });

  it("signing in again as the same account revokes the older token and keeps one entry", async () => {
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    await signInAs("a");
    const first = (await loadToken())!;
    await act(async () => { ctx.current.beginAddAccount(); });
    await signInAs("a");
    expect(server.revoked(first)).toBe(true);
    expect(ctx.current.accounts).toHaveLength(1);
    await waitFor(() => expect(tokensStored()).toHaveLength(1));
    expect(ctx.current.adding).toBe(false);
  });

  it("refuses an eleventh account", async () => {
    for (let n = 0; n < 11; n += 1) makeUser(`u${n}`, 20 + n);
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    for (let n = 0; n < 10; n += 1) await signInAs(`u${n}`);
    expect(ctx.current.accounts).toHaveLength(10);
    expect(ctx.current.accountsFull).toBe(true);
    let allowed = true;
    act(() => { allowed = ctx.current.beginAddAccount(); });
    expect(allowed).toBe(false);
    expect(ctx.current.adding).toBe(false);
    // Even a sign-in that reaches the server is refused and its new session revoked.
    await act(async () => { await expect(ctx.current.signIn("u10@example.test", "pw")).rejects.toBeInstanceOf(AccountError); });
    const issued = [...server.tokens.entries()].filter(([, name]) => name === "u10");
    expect(issued).toHaveLength(0);
    expect(ctx.current.account?.email).toBe("u9@example.test");
  });

  it("cancelling add keeps the current session", async () => {
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    await signInAs("a");
    const token = await loadToken();
    act(() => { ctx.current.beginAddAccount(); });
    expect(ctx.current.adding).toBe(true);
    act(() => ctx.current.cancelAddAccount());
    expect(ctx.current.adding).toBe(false);
    expect(await loadToken()).toBe(token);
    expect(ctx.current.status).toBe("signedIn");
  });
});

describe("switching safely", () => {
  async function two() {
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    await signInAs("a");
    await signInAs("b"); // current: b
  }

  it("a revoked target stays signed out and the current account is untouched", async () => {
    await two();
    const tokenA = tokensStored().find((t) => t.key === key("a"))!.token;
    server.revoke(tokenA);
    const current = await loadToken();
    await act(async () => { await expect(ctx.current.switchAccount(key("a"))).rejects.toMatchObject({ code: "unauthorized" }); });
    expect(ctx.current.account?.email).toBe("b@example.test");
    expect(await loadToken()).toBe(current);
    expect(ctx.current.accounts.find((a) => a.email === "a@example.test")?.status).toBe("signedOut");
    await waitFor(() => expect(tokensStored().map((t) => t.key)).toEqual([key("b")]));
  });

  it("a network failure stays on the current account and keeps the target's token", async () => {
    await two();
    const current = await loadToken();
    server.down = true;
    await act(async () => { await expect(ctx.current.switchAccount(key("a"))).rejects.toBeInstanceOf(AccountError); });
    expect(ctx.current.account?.email).toBe("b@example.test");
    expect(await loadToken()).toBe(current);
    expect(ctx.current.accounts.find((a) => a.email === "a@example.test")?.status).toBe("signedIn");
    expect(tokensStored()).toHaveLength(2);
  });

  it("a late answer for the previous target is ignored after the person signed out", async () => {
    await two();
    const tokenA = tokensStored().find((t) => t.key === key("a"))!.token;
    let release!: () => void;
    server.delay.set(tokenA, new Promise<void>((resolve) => { release = resolve; }));
    let pending!: Promise<void>;
    act(() => { pending = ctx.current.switchAccount(key("a")); });
    await act(async () => { await ctx.current.signOut(); });
    await act(async () => { release(); await pending; });
    expect(ctx.current.status).toBe("signedOut");
    expect(ctx.current.account).toBeNull();
    expect(await loadToken()).toBeNull();
  });

  it("getToken never returns a token for another account than the one shown", async () => {
    await two();
    expect(server.tokens.get(ctx.current.getToken()!)).toBe("b");
    await act(async () => { await ctx.current.switchAccount(key("a")); });
    expect(server.tokens.get(ctx.current.getToken()!)).toBe("a");
  });
});

describe("signing out", () => {
  async function three() {
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    for (const name of ["a", "b", "c"]) await signInAs(name);
  }

  it("signing out of the current account keeps the others and shows the chooser, never auto-switching", async () => {
    await three();
    const tokens = Object.fromEntries(tokensStored().map((t) => [t.key, t.token]));
    await act(async () => { await ctx.current.signOut(); });
    expect(ctx.current.status).toBe("signedOut");
    expect(server.revoked(tokens[key("c")])).toBe(true);
    expect(server.revoked(tokens[key("a")])).toBe(false);
    expect(ctx.current.accounts.map((a) => a.email).sort()).toEqual(["a@example.test", "b@example.test"]);
    expect(await loadToken()).toBeNull();
    await waitFor(() => expect(tokensStored()).toHaveLength(2));
  });

  it("signing out of all accounts revokes every token and clears storage", async () => {
    await three();
    const all = tokensStored().map((t) => t.token);
    await act(async () => { await ctx.current.signOutAll(); });
    expect(all).toHaveLength(3);
    for (const token of all) expect(server.revoked(token)).toBe(true);
    expect(ctx.current.status).toBe("signedOut");
    expect(ctx.current.accounts).toEqual([]);
    expect(tokensStored()).toEqual([]);
    expect(metaStored()).toEqual([]);
    expect(await loadToken()).toBeNull();
  });

  it("removing a remembered account revokes it and leaves the current one", async () => {
    await three();
    const tokenA = tokensStored().find((t) => t.key === key("a"))!.token;
    await act(async () => { await ctx.current.removeAccount(key("a")); });
    expect(server.revoked(tokenA)).toBe(true);
    expect(ctx.current.accounts.map((a) => a.email).sort()).toEqual(["b@example.test", "c@example.test"]);
    expect(ctx.current.account?.email).toBe("c@example.test");
    expect(ctx.current.status).toBe("signedIn");
  });

  it("removing the current account behaves like signing out of it", async () => {
    await three();
    await act(async () => { await ctx.current.removeAccount(key("c")); });
    expect(ctx.current.status).toBe("signedOut");
    expect(ctx.current.accounts).toHaveLength(2);
  });
});

describe("restart and migration", () => {
  it("an install with only the single session entry is seeded into the list", async () => {
    makeUser("old", 7);
    const token = server.token("old");
    sessionStorage.setItem("billie.token", token);
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedIn"));
    await waitFor(() => expect(tokensStored()).toEqual([{ key: key("old"), token }]));
    expect(metaStored().map((m) => m.email)).toEqual(["old@example.test"]);
    expect(ctx.current.accounts).toHaveLength(1);
  });

  it("restores only valid sessions: the active one at start, the others when checked", async () => {
    const tokenA = server.token("a"); const tokenB = server.token("b");
    sessionStorage.setItem("billie.token", tokenA);
    sessionStorage.setItem("billie.tokens", JSON.stringify([{ key: key("a"), token: tokenA }, { key: key("b"), token: tokenB }]));
    localStorage.setItem("billie.accounts.v1", JSON.stringify([
      { key: key("a"), email: "a@example.test", nickname: "a", lastUsed: 2, status: "signedIn" }, { key: key("b"), email: "b@example.test", nickname: "b", lastUsed: 1, status: "signedIn" }]));
    server.revoke(tokenB);
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedIn"));
    await act(async () => { await ctx.current.refreshAccounts(); });
    expect(ctx.current.accounts.map((a) => [a.email, a.status])).toEqual([["a@example.test", "signedIn"], ["b@example.test", "signedOut"]]);
    expect(tokensStored().map((t) => t.key)).toEqual([key("a")]);
  });

  it("an expired active session lands on the chooser with the other valid account ready", async () => {
    const tokenA = server.token("a"); const tokenB = server.token("b");
    sessionStorage.setItem("billie.token", tokenA);
    sessionStorage.setItem("billie.tokens", JSON.stringify([{ key: key("a"), token: tokenA }, { key: key("b"), token: tokenB }]));
    localStorage.setItem("billie.accounts.v1", JSON.stringify([
      { key: key("a"), email: "a@example.test", nickname: "a", lastUsed: 2, status: "signedIn" }, { key: key("b"), email: "b@example.test", nickname: "b", lastUsed: 1, status: "signedIn" }]));
    server.revoke(tokenA);
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    expect(ctx.current.accounts.map((a) => [a.email, a.status])).toEqual([["a@example.test", "signedOut"], ["b@example.test", "signedIn"]]);
    await act(async () => { await ctx.current.switchAccount(key("b")); });
    expect(ctx.current.status).toBe("signedIn");
    expect(ctx.current.account?.email).toBe("b@example.test");
  });

  it("never writes a token to localStorage", async () => {
    mount();
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    for (const name of ["a", "b", "c"]) await signInAs(name);
    await act(async () => { await ctx.current.switchAccount(key("a")); });
    await waitFor(() => expect(tokensStored()).toHaveLength(3));
    expect(allLocalText()).not.toMatch(/bwa_/);
    expect(sessionStorage.getItem("billie.tokens")).toMatch(/bwa_/); // preview only; the app keeps them in the keychain
  });
});
