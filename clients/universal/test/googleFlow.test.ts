// @vitest-environment jsdom
// How Google's authorization code returns to this app (src/services/googleFlow.ts, nightly review F1): the desktop
// loopback listener, the phone app link and the browser round trip. The native shell, the deep-link plugin and
// the system browser are mocked; nothing real is contacted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args?: unknown) => invoke(command, args) }));
let openUrlListener: ((urls: string[]) => void) | null = null;
const unlisten = vi.fn();
vi.mock("@tauri-apps/plugin-deep-link", () => ({
  onOpenUrl: async (listener: (urls: string[]) => void) => { openUrlListener = listener; return unlisten; },
}));
const openExternal = vi.fn(async (_url: string) => undefined);
vi.mock("../src/services/session", () => ({ openExternal: (url: string) => openExternal(url) }));

const flows = await import("../src/services/googleFlow");
type Flow = import("../src/services/googleFlow").DeliverableFlow;

const carrier = () => ({ redeem: vi.fn(async (_state: string, _code: string) => undefined), cancel: vi.fn(async () => undefined) });
const asApp = (userAgent?: string) => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  if (userAgent) vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(userAgent);
};

beforeEach(() => { invoke.mockReset(); openExternal.mockClear(); unlisten.mockClear(); openUrlListener = null; window.sessionStorage.clear(); });
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("which delivery this device uses", () => {
  it("is the browser round trip outside the app, loopback on desktop and the app link on phones", () => {
    expect(flows.googleDelivery()).toBe("browser");
    asApp();
    expect(flows.googleDelivery()).toBe("loopback");
    asApp("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)");
    expect(flows.googleDelivery()).toBe("app");
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 16; Pixel 10)");
    expect(flows.googleDelivery()).toBe("app");
  });
});

describe("desktop: the loopback listener", () => {
  const flow: Flow = { id: "f1", verifier: "v", state: "state-1", delivery: "loopback", loopbackPort: 51000,
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=state-1", pageUrl: "https://id.example.test/v1/google/flows/f1/page?token=t" };

  it("asks the shell for a port before the flow is created", async () => {
    asApp();
    invoke.mockResolvedValueOnce(51000);
    expect(await flows.prepareDelivery()).toEqual({ delivery: "loopback", loopbackPort: 51000 });
    expect(invoke).toHaveBeenCalledWith("google_loopback_start", undefined);
    await flows.abandonDelivery({ delivery: "loopback", loopbackPort: 51000 });
    expect(invoke).toHaveBeenLastCalledWith("google_loopback_cancel", undefined);
  });

  it("redeems the code the listener received, then sends the browser tab to the result page", async () => {
    invoke.mockImplementation(async (command: string) => command === "google_loopback_wait" ? { code: "4/code", error: null } : undefined);
    const with_ = carrier();
    await flows.carryReturn(flow, with_);
    expect(invoke).toHaveBeenNthCalledWith(1, "google_loopback_wait", { port: 51000, state: "state-1" });
    expect(with_.redeem).toHaveBeenCalledWith("state-1", "4/code");
    expect(invoke).toHaveBeenLastCalledWith("google_loopback_finish", { port: 51000, location: flow.pageUrl });
    // finish comes after the redemption, so the page can name the account
    expect(with_.redeem.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[1]);
  });

  it("cancels the flow when Google returned an error, and does nothing when nothing arrived", async () => {
    invoke.mockImplementation(async (command: string) => command === "google_loopback_wait" ? { code: null, error: "access_denied" } : undefined);
    const denied = carrier();
    await flows.carryReturn(flow, denied);
    expect(denied.cancel).toHaveBeenCalledTimes(1);
    expect(denied.redeem).not.toHaveBeenCalled();

    invoke.mockReset();
    invoke.mockImplementation(async (command: string) => { if (command === "google_loopback_wait") throw "timeout"; });
    const nothing = carrier();
    await flows.carryReturn(flow, nothing);
    expect(nothing.redeem).not.toHaveBeenCalled();
    expect(nothing.cancel).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenLastCalledWith("google_loopback_finish", { port: 51000, location: flow.pageUrl });
  });

  it("retries the redemption while the network is down, and not after the service answered", async () => {
    invoke.mockImplementation(async (command: string) => command === "google_loopback_wait" ? { code: "4/code", error: null } : undefined);
    const flaky = carrier();
    flaky.redeem.mockRejectedValueOnce({ code: "offline" }).mockResolvedValueOnce(undefined);
    await flows.carryReturn(flow, flaky);
    expect(flaky.redeem).toHaveBeenCalledTimes(2);
    const refused = carrier();
    refused.redeem.mockRejectedValue({ code: "code_already_redeemed" });
    await flows.carryReturn(flow, refused);
    expect(refused.redeem).toHaveBeenCalledTimes(1);
  });

  it("opens Google in the system browser and stops listening on cancel", async () => {
    await flows.openGoogle(flow);
    expect(openExternal).toHaveBeenCalledWith(flow.authorizationUrl);
    await flows.stopCarrying(flow);
    expect(invoke).toHaveBeenLastCalledWith("google_loopback_cancel", undefined);
  });
});

describe("phones: the app link", () => {
  const flow: Flow = { id: "f2", verifier: "v", state: "state-2", delivery: "app", authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=state-2" };

  it("takes only the link that carries this flow's state", async () => {
    const with_ = carrier();
    await flows.carryReturn(flow, with_);
    expect(openUrlListener).not.toBeNull();
    openUrlListener!(["billieweather://open", "billieweather://capture/receipt"]);
    // Someone else's flow (a phishing link opened on this phone): dropped.
    openUrlListener!(["billieweather://google/callback?state=attackers-state&code=4%2Fvictims-code"]);
    openUrlListener!(["https://evil.example/google/callback?state=state-2&code=x", "billieweather://google/callback?state=state-2"]);
    expect(with_.redeem).not.toHaveBeenCalled();
    openUrlListener!(["billieweather://google/callback?state=state-2&code=4%2Fmine"]);
    await vi.waitFor(() => expect(with_.redeem).toHaveBeenCalledWith("state-2", "4/mine"));
    expect(unlisten).toHaveBeenCalled();
    // Single use: the same link again does nothing.
    openUrlListener!(["billieweather://google/callback?state=state-2&code=4%2Fmine"]);
    expect(with_.redeem).toHaveBeenCalledTimes(1);
  });

  it("a newer flow replaces the one that was waiting", async () => {
    const first = carrier();
    await flows.carryReturn(flow, first);
    const earlier = openUrlListener!;
    const second = carrier();
    await flows.carryReturn({ ...flow, id: "f3", state: "state-3" }, second);
    earlier(["billieweather://google/callback?state=state-2&code=old"]);
    expect(first.redeem).not.toHaveBeenCalled();
    openUrlListener!(["billieweather://google/callback?state=state-3&error=access_denied"]);
    await vi.waitFor(() => expect(second.cancel).toHaveBeenCalledTimes(1));
  });
});

describe("browser: the same tab goes to Google and comes back", () => {
  const flow: Flow = { id: "f4", verifier: "verifier-4", state: "state-4", delivery: "browser", beginUrl: "http://localhost:8100/v1/google/flows/f4/begin" };

  it("reports this page as the place to return to", async () => {
    window.history.replaceState(null, "", "/app?x=1#section");
    expect(await flows.prepareDelivery()).toEqual({ delivery: "browser", returnTo: `${window.location.origin}/app?x=1` });
  });

  it("leaves through a top-level form POST to the identity service and keeps the flow for the way back", async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => undefined);
    await flows.openGoogle(flow);
    expect(openExternal).not.toHaveBeenCalled();
    const form = submit.mock.instances[0] as unknown as HTMLFormElement;
    expect(form.method).toBe("post");
    expect(form.action).toBe(flow.beginUrl);
    expect(form.target).toBe("");
    expect(new FormData(form).get("state")).toBe("state-4");

    window.history.replaceState(null, "", "/app?x=1#google-callback?state=state-4&code=4%2Fweb-code");
    const taken = flows.takeBrowserReturn();
    expect(taken).toEqual({ flow, returned: { code: "4/web-code", error: undefined } });
    expect(window.location.hash).toBe(""); // the code is not left in the address
    expect(window.location.search).toBe("?x=1");
    const with_ = carrier();
    await flows.carryBrowserReturn(taken!, with_);
    expect(with_.redeem).toHaveBeenCalledWith("state-4", "4/web-code");
    // Single use: a reload finds nothing.
    window.history.replaceState(null, "", "/app#google-callback?state=state-4&code=4%2Fweb-code");
    expect(flows.takeBrowserReturn()).toBeNull();
  });

  it("drops a return for a flow this tab did not start, and scrubs the address anyway", () => {
    window.sessionStorage.setItem("billieweather.google.flow", JSON.stringify(flow));
    window.history.replaceState(null, "", "/#google-callback?state=attackers-state&code=4%2Fvictims-code");
    expect(flows.takeBrowserReturn()).toBeNull();
    expect(window.location.hash).toBe("");
    // No flow stored at all (the phishing case: this browser never started anything).
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/#google-callback?state=state-4&code=4%2Fcode");
    expect(flows.takeBrowserReturn()).toBeNull();
    expect(window.location.hash).toBe("");
    // Other fragments are left alone (deep links use them).
    window.history.replaceState(null, "", "/#/capture/receipt");
    expect(flows.takeBrowserReturn()).toBeNull();
    expect(window.location.hash).toBe("#/capture/receipt");
  });

  it("an error return cancels, and cancelling in the app forgets the stored flow", async () => {
    window.sessionStorage.setItem("billieweather.google.flow", JSON.stringify(flow));
    window.history.replaceState(null, "", "/#google-callback?state=state-4&error=access_denied");
    const taken = flows.takeBrowserReturn();
    const with_ = carrier();
    await flows.carryBrowserReturn(taken!, with_);
    expect(with_.cancel).toHaveBeenCalledTimes(1);
    window.sessionStorage.setItem("billieweather.google.flow", JSON.stringify(flow));
    await flows.stopCarrying(flow);
    expect(window.sessionStorage.getItem("billieweather.google.flow")).toBeNull();
  });
});

describe("parseReturn", () => {
  it("accepts exactly a state with a code or an error", () => {
    expect(flows.parseReturn("state=s&code=c")).toEqual({ state: "s", code: "c" });
    expect(flows.parseReturn("state=s&error=access_denied")).toEqual({ state: "s", error: "access_denied" });
    for (const bad of ["", "code=c", "state=s", "state=s&code=c&error=e", "state=&code=c"]) expect(flows.parseReturn(bad), bad).toBeNull();
  });
});
