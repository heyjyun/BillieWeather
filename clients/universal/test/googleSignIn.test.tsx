// @vitest-environment jsdom
// Passwordless "Sign in with Google" in the apps: the sign-in page's Google button, the shared Google flow
// (already linked, new account without a password, linking with the account's password, two-factor refusal,
// cancel / expiry / failure), the Rails exchange of the assertion, and email sign-up being unavailable.
// The identity service and Rails are faked at the fetch boundary (mocked; nothing real is contacted).
// Device binding (docs/architecture/google-sign-in-binding.md, nightly review F1): the pages start a flow bound to
// this device, the code returns through the desktop loopback listener (the native shell's `invoke` is MOCKED) or the
// browser round trip, and only POST /code (verifier + state + code) makes the flow verified in the fake service.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider, LOCALES, MESSAGES } from "../src/i18n";
import { AccountError, API_ORIGIN, signInWithGoogle as requestGoogleSession } from "../src/services/account";
import { IDENTITY_ORIGIN } from "../src/services/registration";

const signIn = vi.fn();
const signInWithGoogle = vi.fn();
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ signIn, signInWithGoogle }) }));
const openExternal = vi.fn(async (_url: string) => undefined);
vi.mock("../src/services/session", () => ({ openExternal: (url: string) => openExternal(url) }));
// MOCKED native shell: the loopback listener (src-tauri/src/google_loopback.rs).
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args?: unknown) => invoke(command, args) }));
const PORT = 51000;
const STATE = "state-from-the-service";
/** What the loopback listener hands back: the code for this flow's state, a refusal, or nothing yet (pending). */
let loopbackReturn: { code: string | null; error: string | null } | "pending";
function nativeShell() {
  invoke.mockImplementation(async (command: string, args?: { state?: string }) => {
    if (command === "google_loopback_start") return PORT;
    if (command === "google_loopback_wait") {
      expect(args).toEqual({ port: PORT, state: STATE });
      return loopbackReturn === "pending" ? new Promise(() => undefined) : loopbackReturn;
    }
    return undefined;
  });
}
const asDesktopApp = () => { (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}; };
const asBrowser = () => { delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; };

const { Login } = await import("../src/pages/Login");
const { Register } = await import("../src/pages/Register");

const en = MESSAGES.en.register;
const gs = en.googleSignIn;
const FLOW = "22222222-2222-4222-8222-222222222222";
type Reply = { status: number; body?: unknown };
type Handler = (body: Record<string, unknown>) => Reply;
let routes: Record<string, Handler>;
const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
const PAGE_URL = `${IDENTITY_ORIGIN}/v1/google/flows/${FLOW}/page?token=t`;
const BEGIN_URL = `${IDENTITY_ORIGIN}/v1/google/flows/${FLOW}/begin`;
const googleUrl = (challenge: unknown) => `https://accounts.google.com/o/oauth2/v2/auth?state=${STATE}&code_challenge=${String(challenge)}&code_challenge_method=S256`;
/** The fake service's answer to POST /v1/google/flows, as the device-bound service gives it. */
const boundStart: Handler = (body) => body.delivery === "browser"
  ? { status: 201, body: { flow_id: FLOW, state: STATE, delivery: "browser", begin_url: BEGIN_URL, expires_at: "z" } }
  : { status: 201, body: { flow_id: FLOW, state: STATE, delivery: body.delivery, authorization_url: googleUrl(body.code_challenge), page_url: PAGE_URL, expires_at: "z" } };

/** `status`: what /status answers. A `verified` status (with an outcome and email) only after POST /code, as in the service. */
function fake(status: Record<string, unknown>, extra: Record<string, Handler> = {}, config: Record<string, unknown> = {}) {
  let redeemed = false;
  const current = () => (status.status === "verified" && !redeemed ? { status: "started" } : status);
  routes = {
    "GET /v1/config": () => ({ status: 200, body: { registration_open: true, email_registration_open: true, google: { deliveries: ["loopback", "app", "browser"], sign_in: true }, password: { min: 8, max: 128 }, code_length: 8, ...config } }),
    "POST /v1/google/flows": boundStart,
    [`POST /v1/google/flows/${FLOW}/code`]: (body) => {
      if (body.state !== STATE || body.code !== "4/code" || typeof body.code_verifier !== "string") return { status: 404, body: { error: "not_found" } };
      redeemed = true;
      return { status: 200, body: current() };
    },
    [`POST /v1/google/flows/${FLOW}/status`]: () => ({ status: 200, body: current() }),
    [`POST /v1/google/flows/${FLOW}/assertion`]: () => ({ status: 200, body: { status: "signed_in", email: "g@example.org", assertion: "linked.assertion.sig", assertion_expires_at: 1 } }),
    [`POST /v1/google/flows/${FLOW}/complete`]: () => ({ status: 201, body: { status: "created", email: "g@example.org", password_set: false, assertion: "new.assertion.sig" } }),
    [`POST /v1/google/flows/${FLOW}/link`]: (body) => body.password === "website pass"
      ? { status: 200, body: { status: "linked", email: "g@example.org", assertion: "link.assertion.sig" } }
      : { status: 422, body: { error: "invalid_password", attempts_remaining: 4 } },
    [`POST /v1/google/flows/${FLOW}/cancel`]: () => ({ status: 204 }),
    ...extra,
  };
  requests.length = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    requests.push({ url: `${url.origin} ${key}`, body });
    const reply = routes[key]?.(body) ?? { status: 404, body: { error: "not_found" } };
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body ?? {}), { status: reply.status });
  });
}

const posted = (action: string) => requests.filter((request) => request.url === `${IDENTITY_ORIGIN} POST /v1/google/flows/${FLOW}/${action}`);

function showLogin() {
  render(<I18nProvider initial="en"><Login onCreateAccount={() => {}} /></I18nProvider>);
}

async function startFromLogin() {
  showLogin();
  const button = await screen.findByRole("button", { name: gs.signIn });
  expect(button.className).toContain("bw-google-button");
  expect(button.querySelector("svg path[fill='#4285F4']")).toBeTruthy(); // the standard multicolor G
  fireEvent.click(button);
  // The system browser (never a WebView) opens Google with THIS app's challenge.
  await waitFor(() => {
    const start = requests.find((request) => request.url.endsWith("POST /v1/google/flows"));
    expect(start).toBeTruthy();
    expect(openExternal).toHaveBeenCalledWith(googleUrl(start!.body.code_challenge));
  });
}

beforeEach(() => {
  signIn.mockReset(); signIn.mockResolvedValue(undefined); signInWithGoogle.mockReset(); signInWithGoogle.mockResolvedValue(undefined); openExternal.mockClear();
  invoke.mockReset(); loopbackReturn = { code: "4/code", error: null }; nativeShell(); asDesktopApp(); window.sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); asBrowser(); window.history.replaceState(null, "", "/"); });

describe("sign-in page", () => {
  it("an already linked Google account signs in without a password", async () => {
    fake({ status: "verified", outcome: "already_linked", email: "g@example.org", sign_in_available: true });
    await startFromLogin();
    await waitFor(() => expect(signInWithGoogle).toHaveBeenCalledWith("linked.assertion.sig"));
    expect(posted("assertion")).toHaveLength(1);
    expect(signIn).not.toHaveBeenCalled();
    // The verifier, never a password, goes to the identity service.
    expect(posted("assertion")[0].body).toEqual({ code_verifier: expect.any(String) });
  });

  it("has no Google button when the identity service cannot sign assertions", async () => {
    fake({}, {}, { google: { deliveries: ["loopback", "app", "browser"], sign_in: false } });
    showLogin();
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("GET /v1/config"))).toBe(true));
    expect(screen.queryByRole("button", { name: gs.signIn })).toBeNull();
  });

  it("first Google sign-in creates the account with a nickname and region only", async () => {
    fake({ status: "verified", outcome: "new_account", email: "g@example.org" });
    await startFromLogin();
    expect(await screen.findByRole("heading", { name: en.googleFlow.newHeading })).toBeTruthy();
    expect(screen.queryByLabelText(en.password)).toBeNull();
    fireEvent.change(screen.getByLabelText(new RegExp(`^${MESSAGES.en.personal.nickname.label}`)), { target: { value: "Billie" } });
    fireEvent.click(screen.getByRole("button", { name: en.googleFlow.create }));
    await waitFor(() => expect(signInWithGoogle).toHaveBeenCalledWith("new.assertion.sig"));
    const [complete] = posted("complete");
    expect(Object.keys(complete.body).sort()).toEqual(["code_verifier", "nickname", "usage_region"]);
    expect(complete.body.nickname).toBe("Billie");
  });

  it("an existing email account enters its password once to connect Google, then signs in with the assertion", async () => {
    fake({ status: "verified", outcome: "link_required", email: "g@example.org" });
    await startFromLogin();
    await screen.findByRole("heading", { name: en.googleFlow.linkHeading });
    fireEvent.change(screen.getByLabelText(en.password), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: en.googleFlow.link }));
    expect(await screen.findByText("That password isn't right. 4 attempts left.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en.password), { target: { value: "website pass" } });
    fireEvent.click(screen.getByRole("button", { name: en.googleFlow.link }));
    await waitFor(() => expect(signInWithGoogle).toHaveBeenCalledWith("link.assertion.sig"));
    expect(signIn).not.toHaveBeenCalled();
  });

  it("explains a refusal from Rails (expired assertion)", async () => {
    fake({ status: "verified", outcome: "already_linked", email: "g@example.org", sign_in_available: true });
    signInWithGoogle.mockRejectedValueOnce(new AccountError("assertion_expired"));
    await startFromLogin();
    expect(await screen.findByText(gs.assertionExpired)).toBeTruthy();
  });

  it.each([["cancelled", gs.cancelled], ["expired", gs.expired], ["failed", gs.failed]])("%s at Google returns to the sign-in form", async (status, message) => {
    fake({ status, failure: status === "failed" ? "provider_error" : undefined });
    await startFromLogin();
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(screen.getByRole("heading", { name: MESSAGES.en.login.heading })).toBeTruthy();
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it("cancelling in the app tells the identity service and closes the loopback listener", async () => {
    fake({ status: "started" });
    loopbackReturn = "pending";
    await startFromLogin();
    fireEvent.click(await screen.findByRole("button", { name: en.googleFlow.cancel }));
    expect((await screen.findByRole("alert")).textContent).toBe(gs.cancelled);
    await waitFor(() => expect(posted("cancel")).toHaveLength(1));
    expect(invoke).toHaveBeenCalledWith("google_loopback_cancel", undefined);
    expect(posted("code")).toHaveLength(0);
  });
});

describe("device binding (desktop loopback)", () => {
  it("binds the flow to this computer: the listener's code is redeemed with the verifier and state, then the tab goes to the result page", async () => {
    fake({ status: "verified", outcome: "already_linked", email: "g@example.org", sign_in_available: true });
    await startFromLogin();
    const [start] = requests.filter((request) => request.url.endsWith("POST /v1/google/flows"));
    expect(start.body).toMatchObject({ code_challenge_method: "S256", delivery: "loopback", loopback_port: PORT });
    expect(start.body).not.toHaveProperty("return_to");
    expect(invoke).toHaveBeenCalledWith("google_loopback_start", undefined);
    await waitFor(() => expect(signInWithGoogle).toHaveBeenCalledWith("linked.assertion.sig"));
    const [code] = posted("code");
    expect(Object.keys(code.body).sort()).toEqual(["code", "code_verifier", "state"]);
    expect(code.body).toMatchObject({ state: STATE, code: "4/code" });
    expect(code.body.code_verifier).toBe(posted("assertion")[0].body.code_verifier);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("google_loopback_finish", { port: PORT, location: PAGE_URL }));
  });

  it("a consent that never reaches this computer leaves the flow waiting: nothing is redeemed, nobody is signed in", async () => {
    fake({ status: "verified", outcome: "already_linked", email: "victim@example.org", sign_in_available: true });
    loopbackReturn = "pending"; // the Google page was opened somewhere else (the phishing case)
    await startFromLogin();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.getByRole("heading", { name: en.googleFlow.waiting })).toBeTruthy();
    expect(posted("code")).toHaveLength(0);
    expect(posted("assertion")).toHaveLength(0);
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it("Google's refusal arriving at the listener cancels the flow", async () => {
    fake({ status: "started" }, { [`POST /v1/google/flows/${FLOW}/cancel`]: () => { routes[`POST /v1/google/flows/${FLOW}/status`] = () => ({ status: 200, body: { status: "cancelled" } }); return { status: 204 }; } });
    loopbackReturn = { code: null, error: "access_denied" };
    await startFromLogin();
    expect((await screen.findByRole("alert", {}, { timeout: 4000 })).textContent).toBe(gs.cancelled);
    expect(posted("code")).toHaveLength(0);
  });

  it("an identity service without device binding (no state) is reported unavailable, never used unbound", async () => {
    fake({ status: "verified", outcome: "already_linked", email: "g@example.org", sign_in_available: true }, {
      "POST /v1/google/flows": () => ({ status: 201, body: { flow_id: FLOW, authorization_url: "https://accounts.google.com/o/oauth2/v2/auth?state=x", expires_at: "z" } }),
    });
    showLogin();
    fireEvent.click(await screen.findByRole("button", { name: gs.signIn }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.errors.google_unavailable);
    expect(openExternal).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("google_loopback_cancel", undefined); // the listener is released
    expect(invoke).not.toHaveBeenCalledWith("google_loopback_wait", expect.anything());
    expect(posted("status")).toHaveLength(0);
  });

  it("refuses a Google address that does not carry this app's own challenge", async () => {
    fake({ status: "started" }, {
      "POST /v1/google/flows": () => ({ status: 201, body: { flow_id: FLOW, state: STATE, delivery: "loopback", authorization_url: googleUrl("someone-elses-challenge"), page_url: PAGE_URL, expires_at: "z" } }),
    });
    showLogin();
    fireEvent.click(await screen.findByRole("button", { name: gs.signIn }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.errors.google_unavailable);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("an older service that only reports the legacy keys shows no Google button", async () => {
    fake({}, {}, { google: undefined, google_available: true, google_sign_in: true });
    showLogin();
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("GET /v1/config"))).toBe(true));
    expect(screen.queryByRole("button", { name: gs.signIn })).toBeNull();
  });

  it("shows no Google button when the service does not offer this device's delivery", async () => {
    fake({}, {}, { google: { deliveries: ["browser"], sign_in: true } });
    showLogin();
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("GET /v1/config"))).toBe(true));
    expect(screen.queryByRole("button", { name: gs.signIn })).toBeNull();
  });
});

describe("device binding (plain browser)", () => {
  beforeEach(() => asBrowser());

  it("leaves for Google through the identity service with a form POST, then resumes and redeems on return", async () => {
    fake({ status: "verified", outcome: "already_linked", email: "g@example.org", sign_in_available: true });
    const submitted: HTMLFormElement[] = [];
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) { submitted.push(this); });
    showLogin();
    fireEvent.click(await screen.findByRole("button", { name: gs.signIn }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    const [start] = requests.filter((request) => request.url.endsWith("POST /v1/google/flows"));
    expect(start.body).toMatchObject({ delivery: "browser", return_to: window.location.origin + window.location.pathname });
    expect(start.body).not.toHaveProperty("loopback_port");
    expect(submitted[0].method).toBe("post");
    expect(submitted[0].action).toBe(BEGIN_URL);
    expect((submitted[0].elements.namedItem("state") as HTMLInputElement).value).toBe(STATE);
    expect(openExternal).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    const verifier = JSON.parse(window.sessionStorage.getItem("billieweather.google.flow")!).verifier;
    submitted[0].remove();

    // Google -> identity service callback (cookie checked there) -> back to this page with the code in the fragment.
    cleanup();
    requests.length = 0;
    window.history.replaceState(null, "", `/#google-callback?state=${STATE}&code=4%2Fcode`);
    showLogin();
    await waitFor(() => expect(signInWithGoogle).toHaveBeenCalledWith("linked.assertion.sig"));
    expect(posted("code")[0].body).toEqual({ code_verifier: verifier, state: STATE, code: "4/code" });
    expect(window.location.hash).toBe("");
    expect(window.sessionStorage.getItem("billieweather.google.flow")).toBeNull();
  });

  it("a return for a flow this tab did not start is ignored", async () => {
    fake({ status: "verified", outcome: "already_linked", email: "g@example.org", sign_in_available: true });
    window.history.replaceState(null, "", `/#google-callback?state=${STATE}&code=4%2Fcode`);
    showLogin();
    expect(await screen.findByRole("heading", { name: MESSAGES.en.login.heading })).toBeTruthy();
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("GET /v1/config"))).toBe(true));
    expect(posted("code")).toHaveLength(0);
    expect(window.location.hash).toBe("");
  });

  it("the create account page resumes a browser return too", async () => {
    fake({ status: "verified", outcome: "new_account", email: "g@example.org" });
    window.sessionStorage.setItem("billieweather.google.flow", JSON.stringify({ id: FLOW, verifier: "v".repeat(64), state: STATE, delivery: "browser", beginUrl: BEGIN_URL }));
    window.history.replaceState(null, "", `/#google-callback?state=${STATE}&code=4%2Fcode`);
    render(<I18nProvider initial="en"><Register onBack={vi.fn()} /></I18nProvider>);
    expect(await screen.findByRole("heading", { name: en.googleFlow.newHeading }, { timeout: 4000 })).toBeTruthy();
    expect(posted("code")[0].body).toEqual({ code_verifier: "v".repeat(64), state: STATE, code: "4/code" });
  });
});

describe("create account page", () => {
  it("Continue with Google creates the account without a password", async () => {
    fake({ status: "verified", outcome: "new_account", email: "g@example.org" });
    render(<I18nProvider initial="en"><Register onBack={vi.fn()} /></I18nProvider>);
    const button = await screen.findByRole("button", { name: en.googleButton });
    expect(button.className).toContain("bw-google-button");
    fireEvent.click(button);
    await screen.findByRole("heading", { name: en.googleFlow.newHeading });
    expect(screen.queryByLabelText(en.confirmPassword)).toBeNull();
    fireEvent.change(screen.getByLabelText(new RegExp(`^${MESSAGES.en.personal.nickname.label}`)), { target: { value: "Rainy" } });
    fireEvent.click(screen.getByRole("button", { name: en.googleFlow.create }));
    await waitFor(() => expect(signInWithGoogle).toHaveBeenCalledWith("new.assertion.sig"));
  });

  it("without a mail provider, email sign-up is disabled and Google stays available", async () => {
    fake({}, {}, { email_registration_open: false, email_verification: "unavailable" });
    render(<I18nProvider initial="en"><Register onBack={vi.fn()} /></I18nProvider>);
    expect(await screen.findByText(en.errors.email_unavailable)).toBeTruthy();
    expect((screen.getByRole("button", { name: en.submit }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText(en.email) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: en.googleButton }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("Rails exchange", () => {
  it("posts only the assertion to /session/google on the configured API origin", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      expect(String(input)).toBe(`${API_ORIGIN}/api/client/v1/session/google`);
      expect(JSON.parse(String(init?.body))).toEqual({ assertion: "a.b.c" });
      return new Response(JSON.stringify({ token: "t", expires_at: "2027-01-01T00:00:00Z", account: { email: "g@example.org", nickname: null, locale: null, time_zone: null, usage_region: "US", registered_at: null } }), { status: 201 });
    });
    const session = await requestGoogleSession("a.b.c");
    expect(session.token).toBe("t");
    expect(session.account.email).toBe("g@example.org");
  });

  it.each([[401, "invalid_assertion"], [401, "assertion_expired"], [503, "google_unavailable"]])("maps %i %s", async (status, error) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error }), { status }));
    await expect(requestGoogleSession("a.b.c")).rejects.toMatchObject({ code: error });
  });
});

describe("localization", () => {
  it("every language has the Google sign-in copy", () => {
    for (const locale of LOCALES) {
      const copy = MESSAGES[locale].register.googleSignIn;
      for (const key of Object.keys(gs) as Array<keyof typeof gs>) expect(copy[key], `${locale}.${key}`).toBeTruthy();
      expect(MESSAGES[locale].register.errors.email_unavailable).toBeTruthy();
      if (locale !== "en") expect(copy.signIn).not.toBe(gs.signIn);
    }
  });
});
