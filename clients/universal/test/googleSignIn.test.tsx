// @vitest-environment jsdom
// Passwordless "Sign in with Google" in the apps: the sign-in page's Google button, the shared Google flow
// (already linked, new account without a password, linking with the account's password, two-factor refusal,
// cancel / expiry / failure), the Rails exchange of the assertion, and email sign-up being unavailable.
// The identity service and Rails are faked at the fetch boundary (mocked; nothing real is contacted).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider, LOCALES, MESSAGES } from "../src/i18n";
import { AccountError, API_ORIGIN, signInWithGoogle as requestGoogleSession } from "../src/services/account";
import { IDENTITY_ORIGIN } from "../src/services/registration";

const signIn = vi.fn();
const signInWithGoogle = vi.fn();
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ signIn, signInWithGoogle }) }));
const openExternal = vi.fn(async (_url: string) => undefined);
vi.mock("../src/services/session", () => ({ openExternal: (url: string) => openExternal(url) }));

const { Login } = await import("../src/pages/Login");
const { Register } = await import("../src/pages/Register");

const en = MESSAGES.en.register;
const gs = en.googleSignIn;
const FLOW = "22222222-2222-4222-8222-222222222222";
type Reply = { status: number; body?: unknown };
type Handler = (body: Record<string, unknown>) => Reply;
let routes: Record<string, Handler>;
const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

function fake(status: Record<string, unknown>, extra: Record<string, Handler> = {}, config: Record<string, unknown> = {}) {
  routes = {
    "GET /v1/config": () => ({ status: 200, body: { registration_open: true, email_registration_open: true, google_available: true, google_sign_in: true, password: { min: 6, max: 128 }, code_length: 8, ...config } }),
    "POST /v1/google/flows": () => ({ status: 201, body: { flow_id: FLOW, authorization_url: "https://accounts.google.com/o/oauth2/v2/auth?state=x", expires_at: "z" } }),
    [`POST /v1/google/flows/${FLOW}/status`]: () => ({ status: 200, body: status }),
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
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=x"));
}

beforeEach(() => { signIn.mockReset(); signIn.mockResolvedValue(undefined); signInWithGoogle.mockReset(); signInWithGoogle.mockResolvedValue(undefined); openExternal.mockClear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
    fake({}, {}, { google_sign_in: false });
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

  it("a two-factor account is sent to email, password and code", async () => {
    fake({ status: "verified", outcome: "unavailable", failure: "otp_required", email: "g@example.org" });
    await startFromLogin();
    expect(await screen.findByText(en.googleFlow.otp_required)).toBeTruthy();
    expect(posted("assertion")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: en.signIn }));
    expect(await screen.findByRole("heading", { name: MESSAGES.en.login.heading })).toBeTruthy();
    expect((screen.getByLabelText(MESSAGES.en.login.email) as HTMLInputElement).value).toBe("g@example.org");
  });

  it("explains a refusal from Rails (two-factor turned on, expired assertion)", async () => {
    fake({ status: "verified", outcome: "already_linked", email: "g@example.org", sign_in_available: true });
    signInWithGoogle.mockRejectedValueOnce(new AccountError("authentication_code_required"));
    await startFromLogin();
    expect(await screen.findByText(en.googleFlow.otp_required)).toBeTruthy();
    cleanup();
    signInWithGoogle.mockRejectedValueOnce(new AccountError("assertion_expired"));
    openExternal.mockClear();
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

  it("cancelling in the app tells the identity service", async () => {
    fake({ status: "started" });
    await startFromLogin();
    fireEvent.click(await screen.findByRole("button", { name: en.googleFlow.cancel }));
    expect((await screen.findByRole("alert")).textContent).toBe(gs.cancelled);
    await waitFor(() => expect(posted("cancel")).toHaveLength(1));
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

  it.each([[403, "authentication_code_required"], [401, "invalid_assertion"], [401, "assertion_expired"], [503, "google_unavailable"]])("maps %i %s", async (status, error) => {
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
