// @vitest-environment jsdom
// The account selector: collapsed by default, accessible menu, closes on switch. Synthetic data only.
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { AccountMenu } from "../src/components/AccountMenu";
import { ctx, installFetch, makeUser, mount, server, users } from "./multiAccountHarness";

const key = (name: string) => `id:${users[name].owner}`;
let opened = 0;

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); server.reset(); opened = 0;
  ["a", "b", "c"].forEach((name, i) => makeUser(name, i + 1, name.toUpperCase()));
  installFetch();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function seeded(signedOut: string[] = []) {
  const tokens = ["a", "b", "c"].map((name) => ({ key: key(name), token: server.token(name) }));
  sessionStorage.setItem("billie.token", tokens[0].token);
  sessionStorage.setItem("billie.tokens", JSON.stringify(tokens));
  localStorage.setItem("billie.accounts.v1", JSON.stringify(["a", "b", "c"].map((name, i) => ({ key: key(name), email: users[name].email, nickname: name.toUpperCase(), lastUsed: 3 - i, status: "signedIn" }))));
  for (const name of signedOut) server.revoke(tokens["abc".indexOf(name)].token);
  mount(<AccountMenu openManage={() => { opened += 1; }} />);
  await waitFor(() => expect(ctx.current.status).toBe("signedIn"));
  return screen.getByRole("button", { name: /Accounts: A/ });
}

describe("account selector", () => {
  it("is collapsed by default: name and email, no menu and no actions", async () => {
    const trigger = await seeded();
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).toContain("A");
    expect(trigger.textContent).toContain("a@example.test");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByText("Sign out of all accounts")).toBeNull();
    expect(screen.queryByText("Add another account")).toBeNull();
  });

  it("opens with the sections, a checked current account and the four actions", async () => {
    const trigger = await seeded();
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu");
    expect(menu).toBeTruthy();
    const accounts = screen.getAllByRole("menuitemradio");
    expect(accounts).toHaveLength(3);
    expect(accounts.map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Add another account", "Manage accounts", "Sign out of current account", "Sign out of all accounts"]);
    expect(screen.getByRole("group", { name: "Switch account" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Account actions" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(accounts[0]));
  });

  it("opens with ArrowDown, moves with the arrows, and Escape closes and restores focus", async () => {
    const trigger = await seeded();
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByRole("menu")).toBeTruthy();
    const items = [...screen.getAllByRole("menuitemradio"), ...screen.getAllByRole("menuitem")];
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
    fireEvent.keyDown(items[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: "ArrowUp" });
    fireEvent.keyDown(items[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(items[items.length - 1], { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on an outside click", async () => {
    const trigger = await seeded();
    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("switches on click and closes afterwards, showing the new account", async () => {
    const trigger = await seeded();
    fireEvent.click(trigger);
    const [, second] = screen.getAllByRole("menuitemradio");
    await act(async () => { fireEvent.click(second); });
    await waitFor(() => expect(ctx.current.account?.email).toBe("b@example.test"));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(screen.getByRole("button", { name: /Accounts: B/ })).toBeTruthy();
  });

  it("marks a signed-out account, and clicking it opens sign-in with its email instead of switching", async () => {
    const trigger = await seeded(["b"]);
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText("Signed out")).toBeTruthy());
    const before = server.calls.length;
    await act(async () => { fireEvent.click(screen.getAllByRole("menuitemradio")[1]); });
    expect(ctx.current.adding).toBe(true);
    expect(ctx.current.addEmail).toBe("b@example.test");
    expect(ctx.current.account?.email).toBe("a@example.test");
    expect(server.calls.slice(before).filter((c) => c.path === "/session")).toHaveLength(0);
  });

  it("shows the problem and stays on the current account when the switch fails", async () => {
    const trigger = await seeded();
    fireEvent.click(trigger);
    server.down = true;
    await act(async () => { fireEvent.click(screen.getAllByRole("menuitemradio")[2]); });
    expect((await screen.findByRole("alert")).textContent).toContain("still signed in as A");
    expect(ctx.current.account?.email).toBe("a@example.test");
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("Manage accounts opens the Settings section; Sign out of current shows nothing signed in", async () => {
    const trigger = await seeded();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Manage accounts" }));
    expect(opened).toBe(1);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Sign out of current account" })); });
    await waitFor(() => expect(ctx.current.status).toBe("signedOut"));
    expect(ctx.current.accounts).toHaveLength(2);
  });

  it("Add another account starts the add flow, and the menu offers no sign-up", async () => {
    const trigger = await seeded();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add another account" }));
    expect(ctx.current.adding).toBe(true);
    expect(screen.queryByText(/create account/i)).toBeNull();
  });
});
