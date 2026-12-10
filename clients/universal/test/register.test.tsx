// @vitest-environment jsdom
// The in-app Create Account screen: validation, the inline "Verify Email" flow (the emailed
// one-click link, resend, change email, verification detected in the background), Google (success,
// link, cancellation, failure), the emailed 8-digit code typed into the registering client (F3: a link
// opened elsewhere no longer verifies), navigation, localization and accessibility. The identity service is
// faked at the fetch boundary; signing in (and creating the account) afterwards goes through the
// existing useAccount().signIn, triggered only by an explicit Sign Up click once verified.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { I18nProvider, LOCALES, MESSAGES, type Locale } from "../src/i18n";
import { IDENTITY_ORIGIN } from "../src/services/registration";

const signIn = vi.fn();
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ signIn }) }));
const openExternal = vi.fn(async (_url: string) => undefined);
vi.mock("../src/services/session", () => ({ openExternal: (url: string) => openExternal(url) }));
// MOCKED native shell for the Google tests (desktop loopback listener, src-tauri/src/google_loopback.rs).
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args?: unknown) => invoke(command, args) }));

const { SignedOut } = await import("../src/pages/SignedOut");
const { Register, validateEmailSignUp } = await import("../src/pages/Register");

const en = MESSAGES.en.register;
// The nickname label also carries a visual "*" and a screen-reader "(required)".
const nicknameLabel = (locale: Locale = "en") => new RegExp(`^${MESSAGES[locale].personal.nickname.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
type Handler = (path: string, body: Record<string, unknown>) => { status: number; body?: unknown; headers?: Record<string, string> };
let routes: Record<string, Handler>;
const ID = "11111111-1111-4111-8111-111111111111";
let verification: Record<string, unknown> = { status: "pending", email: "new@example.org", resend_available_at: "2026-11-17T12:01:00Z", resends_remaining: 4 };
const requests: Array<{ path: string; body: Record<string, unknown> }> = [];

function fakeIdentity(extra: Record<string, Handler> = {}) {
  routes = {
    "GET /v1/config": () => ({ status: 200, body: { registration_open: true, google: { deliveries: ["loopback", "app", "browser"], sign_in: false }, password: { min: 8, max: 128 }, verification: "link" } }),
    "POST /v1/registrations": (_p, body) => ({ status: 202, body: { registration_id: ID, registration_secret: "s3cret", email: String(body.email).trim().toLowerCase(), verification: "link", resend_available_at: new Date(Date.now() + 60_000).toISOString(), resends_remaining: 4, expires_at: "2026-11-18T12:00:00Z" } }),
    [`POST /v1/registrations/${ID}/status`]: () => ({ status: 200, body: verification }),
    [`POST /v1/registrations/${ID}/resend`]: () => ({ status: 202, body: { resend_available_at: new Date(Date.now() + 60_000).toISOString(), resends_remaining: 3, expires_at: "z" } }),
    [`POST /v1/registrations/${ID}/cancel`]: () => ({ status: 204 }),
    [`POST /v1/registrations/${ID}/complete`]: () => ({ status: 201, body: { status: "completed", email: "new@example.org" } }),
    ...extra,
  };
  requests.length = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(IDENTITY_ORIGIN); // only the identity service, never Rails or anything else
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    requests.push({ path: `${init?.method ?? "GET"} ${url.pathname}`, body });
    const handler = routes[`${init?.method ?? "GET"} ${url.pathname}`];
    const result = handler ? handler(url.pathname, body) : { status: 404, body: { error: "not_found" } };
    return new Response(result.status === 204 ? null : JSON.stringify(result.body ?? {}), { status: result.status, headers: result.headers });
  });
}

function show(locale: Locale = "en", onBack = vi.fn()) {
  render(<I18nProvider initial={locale}><Register onBack={onBack} /></I18nProvider>);
  return onBack;
}

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function fillForm({ email = "New@Example.org", password = "a unique passphrase" }: { email?: string; password?: string } = {}) {
  type(en.email, email);
  type(en.password, password);
}

function signUpButton() {
  return screen.getByRole("button", { name: en.submit }) as HTMLButtonElement;
}

/** Fills the form and clicks "Verify Email"; waits for the pending state (the link was "sent"). */
async function verifyAndWait(values?: { email?: string; password?: string }) {
  fillForm(values);
  fireEvent.click(screen.getByRole("button", { name: en.verifyEmail }));
  await screen.findByText(en.check.sentTo, { exact: false });
}

/** From a pending verification, simulates the emailed link being used and waits for the inline checkmark. */
async function becomeVerified(email = "new@example.org") {
  verification = { status: "verified", email };
  await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
  await screen.findByText(en.emailVerified);
}

beforeEach(() => { verification = { status: "pending", email: "new@example.org", resend_available_at: "2026-11-17T12:01:00Z", resends_remaining: 4 }; fakeIdentity(); signIn.mockReset(); signIn.mockResolvedValue(undefined); openExternal.mockClear(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("navigation", () => {
  it("Create an account opens the in-app screen (no website), and Back returns to Sign In with the email kept", async () => {
    render(<I18nProvider initial="en"><SignedOut /></I18nProvider>);
    fireEvent.click(screen.getByRole("button", { name: MESSAGES.en.login.createAccount }));
    expect(await screen.findByRole("heading", { name: en.heading })).toBeTruthy();
    expect(openExternal).not.toHaveBeenCalled();
    type(en.email, "back@example.org");
    fireEvent.click(screen.getByRole("button", { name: en.signIn }));
    expect(await screen.findByRole("heading", { name: MESSAGES.en.login.heading })).toBeTruthy();
    expect((screen.getByLabelText(MESSAGES.en.login.email) as HTMLInputElement).value).toBe("back@example.org");
    fireEvent.click(screen.getByRole("button", { name: MESSAGES.en.login.createAccount }));
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(en.back) }));
    expect(await screen.findByRole("heading", { name: MESSAGES.en.login.heading })).toBeTruthy();
  });

  it("the sign-in screen never links to the website's sign-up page", () => {
    for (const file of ["src/pages/Login.tsx", "src/pages/Register.tsx", "src/pages/SignedOut.tsx", "src/services/account.ts"]) {
      expect(readFileSync(join(__dirname, "..", file), "utf8")).not.toMatch(/sign_up/);
    }
  });
});

describe("validation", () => {
  it("asks only for an email and a password, and checks both before sending anything (Verify Email)", async () => {
    show();
    expect(screen.queryByLabelText(nicknameLabel())).toBeNull();
    expect(screen.queryByLabelText(en.region)).toBeNull();
    expect(screen.queryByLabelText(en.confirmPassword)).toBeNull();
    expect((screen.getByLabelText(en.email) as HTMLInputElement).placeholder).toBe("you@example.com");
    expect((screen.getByLabelText(en.password) as HTMLInputElement).placeholder).toBe(en.passwordPlaceholder);
    expect(signUpButton().disabled).toBe(true); // nothing has been verified yet
    fireEvent.click(screen.getByRole("button", { name: en.verifyEmail }));
    expect(screen.getByRole("alert").textContent).toBe(en.fix);
    const email = screen.getByLabelText(en.email);
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(en.fields.email_blank)).toBeTruthy();
    expect(screen.getByText(en.fields.password_blank)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(email)); // focus moves to the first problem
    expect(requests.filter((r) => r.path.startsWith("POST"))).toEqual([]);
  });

  it.each([
    [{ email: "no-at-sign" }, en.fields.email_invalid],
    [{ password: "abcdefg" }, en.fields.password_too_short.replace("{min}", "8")],
  ])("rejects %o", (values, message) => {
    show();
    fillForm(values);
    fireEvent.click(screen.getByRole("button", { name: en.verifyEmail }));
    expect(screen.getByText(message)).toBeTruthy();
  });

  it("mirrors the server rules: length only, no composition rules", () => {
    expect(validateEmailSignUp({ email: "a@b.c", password: "abcdefgh" })).toEqual({});
    expect(validateEmailSignUp({ email: "a@b.c", password: "長いパスワードです" })).toEqual({});
    expect(validateEmailSignUp({ email: " ", password: "" })).toEqual({ email: ["blank"], password: ["blank"] });
    expect(validateEmailSignUp({ email: "a@b.c", password: "x".repeat(129) })).toEqual({ password: ["too_long"] });
  });

  it("shows the server's field errors (e.g. a breached password) and keeps the email", async () => {
    fakeIdentity({ "POST /v1/registrations": () => ({ status: 422, body: { error: "invalid", fields: { password: ["pwned"] } } }) });
    show();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: en.verifyEmail }));
    expect(await screen.findByText(en.fields.password_pwned)).toBeTruthy();
    expect((screen.getByLabelText(en.email) as HTMLInputElement).value).toBe("New@Example.org");
  });

  it("shows the legal notice with links that open in the browser", () => {
    show();
    const terms = screen.getByRole("link", { name: en.terms });
    fireEvent.click(terms);
    expect(openExternal).toHaveBeenCalledWith("https://billieweather.com/terms");
    fireEvent.click(screen.getByRole("link", { name: en.privacyPolicy }));
    expect(openExternal).toHaveBeenCalledWith("https://billieweather.com/privacy");
  });
});

describe("email registration", () => {
  it("Verify Email proves ownership inline; Sign Up stays disabled until verified, then an explicit click completes and signs in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show("en");
    await verifyAndWait();
    const sent = requests.find((r) => r.path === "POST /v1/registrations")!;
    expect(Object.keys(sent.body).sort()).toEqual(["email", "locale", "password"]);
    expect(sent.body).toMatchObject({ email: "New@Example.org", locale: "en" });
    expect(screen.getByText("new@example.org", { exact: false })).toBeTruthy();
    expect(screen.getByText(en.check.spam)).toBeTruthy();
    expect(screen.queryByLabelText(/code/i)).toBeNull(); // nothing to type
    expect(signUpButton().disabled).toBe(true); // still not verified
    expect(screen.queryByText(en.emailVerified)).toBeNull();

    // The link is opened in the browser (on any device); this screen notices in the background.
    await becomeVerified();
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/status` && r.body.registration_secret === "s3cret")).toBe(true);
    // Verification alone never creates the account or signs anyone in.
    expect(signIn).not.toHaveBeenCalled();
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/complete`)).toBe(false);
    expect(signUpButton().disabled).toBe(false);

    // Only the explicit Sign Up click creates the account and signs in.
    fireEvent.click(signUpButton());
    await waitFor(() => expect(signIn).toHaveBeenCalledWith("new@example.org", "a unique passphrase"));
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/complete` && r.body.registration_secret === "s3cret")).toBe(true);
    // Nothing about the sign-up is persisted on the device.
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/passphrase|s3cret/);
  });

  it("editing the email after it was verified invalidates the old verification and disables Sign Up again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show("en");
    await verifyAndWait();
    await becomeVerified();
    expect(signUpButton().disabled).toBe(false);

    fireEvent.change(screen.getByLabelText(en.email), { target: { value: "different@example.org" } });
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/cancel`)).toBe(true);
    expect(screen.queryByText(en.emailVerified)).toBeNull();
    expect(signUpButton().disabled).toBe(true);
  });

  it("editing the password after it was verified invalidates the old verification too (its hash was already sent)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show("en");
    await verifyAndWait();
    await becomeVerified();
    expect(signUpButton().disabled).toBe(false);

    fireEvent.change(screen.getByLabelText(en.password), { target: { value: "a different passphrase" } });
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/cancel`)).toBe(true);
    expect(screen.queryByText(en.emailVerified)).toBeNull();
    expect(signUpButton().disabled).toBe(true);
  });

  it("says plainly that the link was not emailed when the identity service writes to a local outbox", async () => {
    fakeIdentity({ "GET /v1/config": () => ({ status: 200, body: { registration_open: true, google: { deliveries: ["loopback", "app", "browser"], sign_in: false }, password: { min: 8, max: 128 }, mail_delivery: "outbox" } }) });
    show("en");
    await waitFor(() => expect(requests.some((r) => r.path === "GET /v1/config")).toBe(true));
    await verifyAndWait();
    expect(screen.getByRole("note").textContent).toBe(en.check.devOutbox);
  });

  it("shows no development notice when the service really emails", async () => {
    show("en");
    await verifyAndWait();
    expect(screen.queryByText(en.check.devOutbox)).toBeNull();
  });

  it("explains a permanently rejected address on the email field", async () => {
    fakeIdentity({ "POST /v1/registrations": () => ({ status: 422, body: { error: "mail_rejected" } }) });
    show("en");
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: en.verifyEmail }));
    expect(await screen.findByText(en.errors.mail_rejected)).toBeTruthy();
    expect(screen.getByLabelText(en.email).getAttribute("aria-invalid")).toBe("true");
  });

  it("resend waits 60 seconds, then sends a new link; the limit is explained", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show();
    await verifyAndWait();
    const waiting = screen.getByRole("button", { name: /Resend email \(\d+s\)/ }) as HTMLButtonElement;
    expect(waiting.disabled).toBe(true);
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(61_000); });
    fireEvent.click(screen.getByRole("button", { name: en.check.resend }));
    expect(await screen.findByText(en.check.resent)).toBeTruthy();
    routes[`POST /v1/registrations/${ID}/resend`] = () => ({ status: 429, body: { error: "resend_limit" } });
    await act(async () => { vi.advanceTimersByTime(61_000); });
    fireEvent.click(screen.getByRole("button", { name: en.check.resend }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.check.resendLimit);
  });

  it("Change email cancels the pending sign-up and lets the form be edited again", async () => {
    show();
    await verifyAndWait();
    fireEvent.click(screen.getByRole("button", { name: en.check.changeEmail }));
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/cancel`)).toBe(true);
    expect((screen.getByLabelText(en.email) as HTMLInputElement).value).toBe("New@Example.org");
    expect((screen.getByLabelText(en.password) as HTMLInputElement).value).toBe("");
    expect(screen.getByLabelText(en.email)).not.toHaveProperty("disabled", true);
    expect(signUpButton().disabled).toBe(true);
    await waitFor(() => expect((screen.getByRole("button", { name: en.verifyEmail }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("the bottom Sign in link keeps the typed address even mid-verification", async () => {
    const onBack = show();
    await verifyAndWait({ email: "back2@example.org" });
    fireEvent.click(screen.getByRole("button", { name: en.signIn }));
    expect(onBack).toHaveBeenCalledWith("back2@example.org");
  });

  it("an expired sign-up says so inline and starts again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show();
    await verifyAndWait();
    verification = { status: "expired", email: "new@example.org" };
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    expect(await screen.findByText(en.check.expired, {}, { timeout: 5000 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: en.check.startAgain }));
    expect(screen.queryByText(en.check.expired)).toBeNull();
    await waitFor(() => expect((screen.getByRole("button", { name: en.verifyEmail }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("if signing in fails after Sign Up completed the account, says the account is ready and offers Sign In", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signIn.mockRejectedValue(new Error("offline"));
    const onBack = show();
    await verifyAndWait();
    await becomeVerified();
    fireEvent.click(signUpButton());
    expect(await screen.findByText(en.done.signInFailed, {}, { timeout: 5000 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: en.done.signIn }));
    expect(onBack).toHaveBeenCalledWith("new@example.org");
  });

  it.each([
    ["local_server_down", en.errors.local_server_down.replace("{host}", "localhost:8100")],
    ["offline", en.errors.offline],
    ["rate_limited", en.errors.rate_limited],
    ["registration_closed", en.errors.registration_closed],
    ["mail_unavailable", en.errors.mail_unavailable],
  ])("reports %s", async (code, message) => {
    if (code === "offline") vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    if (code === "offline" || code === "local_server_down") vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    else fakeIdentity({ "POST /v1/registrations": () => ({ status: code === "rate_limited" ? 429 : code === "mail_unavailable" ? 503 : 403, body: { error: code } }) });
    show();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: en.verifyEmail }));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });
});

describe("email registration with a code (identity service says verification: link_code)", () => {
  const CODE = "12345678";
  let wrongLeft: number;
  /** A mocked identity service that takes codes: five wrong ones end the registration. */
  const withCodes = (extra: Record<string, Handler> = {}) => {
    wrongLeft = 5;
    fakeIdentity({
      "GET /v1/config": () => ({ status: 200, body: { registration_open: true, google: { deliveries: ["loopback", "app", "browser"], sign_in: false }, password: { min: 8, max: 128 }, verification: "link_code" } }),
      "POST /v1/registrations": (_p, body) => ({ status: 202, body: { registration_id: ID, registration_secret: "s3cret", email: String(body.email).trim().toLowerCase(), verification: "link_code", code_attempts_remaining: 5,
        resend_available_at: new Date(Date.now() + 60_000).toISOString(), resends_remaining: 4, expires_at: "2026-11-18T12:00:00Z" } }),
      [`POST /v1/registrations/${ID}/verify-code`]: (_p, body) => {
        if (body.code === CODE) return { status: 200, body: { status: "verified", email: "new@example.org" } };
        wrongLeft -= 1;
        return wrongLeft > 0 ? { status: 422, body: { error: "invalid_code", attempts_remaining: wrongLeft } } : { status: 429, body: { error: "too_many_attempts" } };
      },
      ...extra,
    });
  };
  const codeField = () => screen.getByLabelText(en.check.codeLabel) as HTMLInputElement;
  const codeRequests = () => requests.filter((r) => r.path === `POST /v1/registrations/${ID}/verify-code`);
  const confirm = () => fireEvent.click(screen.getByRole("button", { name: en.check.confirmCode }));
  const wrongText = (left: number) => `${en.check.codeWrong} ${en.check.codeAttempts.replace("{remaining}", String(left))}`;
  async function pendingWithCodes() {
    show("en");
    await waitFor(() => expect(requests.some((r) => r.path === "GET /v1/config")).toBe(true));
    await verifyAndWait();
  }

  it("the right code, typed in this client, verifies the address; only the Sign Up click then creates the account", async () => {
    withCodes();
    await pendingWithCodes();
    expect(screen.getByText(en.check.instructionsCode, { exact: false })).toBeTruthy();
    expect(screen.queryByText(en.check.instructions, { exact: false })).toBeNull();
    const field = codeField();
    expect(field.getAttribute("inputmode")).toBe("numeric");
    expect(field.getAttribute("autocomplete")).toBe("one-time-code");
    expect(signUpButton().disabled).toBe(true);

    fireEvent.change(field, { target: { value: "1234 5678" } }); // as pasted from the email
    expect(field.value).toBe(CODE);
    confirm();
    expect(await screen.findByText(en.emailVerified)).toBeTruthy();
    expect(codeRequests().map((r) => r.body)).toEqual([{ registration_secret: "s3cret", code: CODE }]);
    expect(screen.queryByLabelText(en.check.codeLabel)).toBeNull();
    // Verification alone never creates the account or signs anyone in.
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/complete`)).toBe(false);
    expect(signIn).not.toHaveBeenCalled();
    expect(signUpButton().disabled).toBe(false);

    fireEvent.click(signUpButton());
    await waitFor(() => expect(signIn).toHaveBeenCalledWith("new@example.org", "a unique passphrase"));
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/complete` && r.body.registration_secret === "s3cret")).toBe(true);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/passphrase|s3cret|12345678/);
  });

  it("a hyphenated code is accepted, and Enter in the code field confirms it without submitting the form", async () => {
    withCodes();
    await pendingWithCodes();
    fireEvent.change(codeField(), { target: { value: "1234-5678" } });
    expect(codeField().value).toBe(CODE);
    fireEvent.keyDown(codeField(), { key: "Enter" });
    expect(await screen.findByText(en.emailVerified)).toBeTruthy();
    expect(codeRequests().length).toBe(1);
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/complete`)).toBe(false);
  });

  it("a wrong code says how many attempts are left and keeps the registration", async () => {
    withCodes();
    await pendingWithCodes();
    fireEvent.change(codeField(), { target: { value: "00000000" } });
    confirm();
    expect(await screen.findByText(wrongText(4))).toBeTruthy();
    const field = codeField();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent)).toContain(wrongText(4));
    expect(field.value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(field)); // ready for the next try
    expect(screen.getByText(en.check.sentTo, { exact: false })).toBeTruthy(); // still pending
    expect(signUpButton().disabled).toBe(true);
    expect(requests.some((r) => r.path === `POST /v1/registrations/${ID}/cancel`)).toBe(false);
    // The same registration still takes the right code.
    fireEvent.change(field, { target: { value: CODE } });
    confirm();
    expect(await screen.findByText(en.emailVerified)).toBeTruthy();
  });

  it("the fifth wrong code ends the registration: a specific message, no Sign Up, Start again", async () => {
    withCodes();
    await pendingWithCodes();
    for (let left = 4; left >= 1; left -= 1) {
      fireEvent.change(codeField(), { target: { value: "00000000" } });
      confirm();
      expect(await screen.findByText(wrongText(left))).toBeTruthy();
      await waitFor(() => expect(codeField().disabled).toBe(false));
    }
    fireEvent.change(codeField(), { target: { value: "00000000" } });
    confirm();
    expect(await screen.findByText(en.check.codeEnded, { exact: false })).toBeTruthy();
    expect(codeRequests().length).toBe(5);
    expect(screen.queryByLabelText(en.check.codeLabel)).toBeNull();
    expect(screen.queryByText(en.check.expired, { exact: false })).toBeNull();
    expect(signUpButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: en.check.startAgain }));
    expect(screen.queryByText(en.check.codeEnded, { exact: false })).toBeNull();
    await waitFor(() => expect((screen.getByRole("button", { name: en.verifyEmail }) as HTMLButtonElement).disabled).toBe(false));
  });

  it.each([[""], ["1234567"], ["1234abcd"], ["12 34"]])("a malformed code (%j) is refused here, without a request", async (value) => {
    withCodes();
    await pendingWithCodes();
    fireEvent.change(codeField(), { target: { value } });
    confirm();
    expect(await screen.findByText(en.check.codeInvalid)).toBeTruthy();
    expect(codeField().getAttribute("aria-invalid")).toBe("true");
    expect(codeRequests()).toEqual([]);
    expect(signUpButton().disabled).toBe(true);
  });

  it("an expired registration answers the code with the ordinary expired state", async () => {
    withCodes({ [`POST /v1/registrations/${ID}/verify-code`]: () => ({ status: 410, body: { error: "registration_expired" } }) });
    await pendingWithCodes();
    fireEvent.change(codeField(), { target: { value: CODE } });
    confirm();
    expect(await screen.findByText(en.check.expired, { exact: false })).toBeTruthy();
    expect(screen.queryByText(en.check.codeEnded, { exact: false })).toBeNull();
  });

  it("a rate-limited check is reported and the registration is kept", async () => {
    withCodes({ [`POST /v1/registrations/${ID}/verify-code`]: () => ({ status: 429, body: { error: "rate_limited", retry_after: 30 } }) });
    await pendingWithCodes();
    fireEvent.change(codeField(), { target: { value: CODE } });
    confirm();
    expect((await screen.findByRole("alert")).textContent).toBe(en.errors.rate_limited);
    expect(codeField().value).toBe(CODE);
  });

  it("the status poll still verifies (website: the link opened in this same browser)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    withCodes();
    await pendingWithCodes();
    expect(codeField()).toBeTruthy();
    await becomeVerified();
    expect(codeRequests()).toEqual([]);
    expect(signUpButton().disabled).toBe(false);
  });

  it("a resend says that only the newest link and code work, and clears what was typed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    withCodes();
    await pendingWithCodes();
    fireEvent.change(codeField(), { target: { value: "0000" } });
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(61_000); });
    fireEvent.click(screen.getByRole("button", { name: en.check.resend }));
    expect(await screen.findByText(en.check.resentCode)).toBeTruthy();
    expect(codeField().value).toBe("");
  });

  it("sends client: \"app\" only inside the Tauri app, where the copy says the link page shows the same code", async () => {
    withCodes();
    await pendingWithCodes();
    const web = requests.find((r) => r.path === "POST /v1/registrations")!;
    expect(Object.keys(web.body).sort()).toEqual(["email", "locale", "password"]);
    cleanup();

    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    try {
      withCodes();
      await pendingWithCodes();
      const app = requests.find((r) => r.path === "POST /v1/registrations")!;
      expect(Object.keys(app.body).sort()).toEqual(["client", "email", "locale", "password"]);
      expect(app.body.client).toBe("app");
      expect(screen.getByText(en.check.instructionsCodeApp, { exact: false })).toBeTruthy();
      expect(screen.queryByText(en.check.instructionsCode, { exact: false })).toBeNull();
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    }
  });

  it("an older service (verification: link) shows no code field and never calls verify-code", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show("en"); // the default mocked service of this file says "link"
    await waitFor(() => expect(requests.some((r) => r.path === "GET /v1/config")).toBe(true));
    await verifyAndWait();
    expect(screen.queryByLabelText(en.check.codeLabel)).toBeNull();
    expect(screen.queryByRole("button", { name: en.check.confirmCode })).toBeNull();
    expect(screen.getByText(en.check.instructions, { exact: false })).toBeTruthy();
    await becomeVerified();
    expect(signUpButton().disabled).toBe(false);
    expect(codeRequests()).toEqual([]);
  });

  it.each(LOCALES)("%s: the code field and its button are labelled in the interface language", async (locale) => {
    withCodes();
    const r = MESSAGES[locale].register;
    show(locale);
    await waitFor(() => expect(requests.some((request) => request.path === "GET /v1/config")).toBe(true));
    fireEvent.change(screen.getByLabelText(r.email), { target: { value: "new@example.org" } });
    fireEvent.change(screen.getByLabelText(r.password), { target: { value: "a unique passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: r.verifyEmail }));
    expect(await screen.findByLabelText(r.check.codeLabel)).toBeTruthy();
    expect(screen.getByRole("button", { name: r.check.confirmCode })).toBeTruthy();
    expect(screen.getByText(r.check.instructionsCode, { exact: false })).toBeTruthy();
  });
});

describe("email verification switched off on the identity service", () => {
  const created = () => fakeIdentity({
    "GET /v1/config": () => ({ status: 200, body: { registration_open: true, google: { deliveries: [], sign_in: false }, password: { min: 8, max: 128 }, email_verification: "disabled" } }),
    "POST /v1/registrations": (_p, body) => ({ status: 201, body: { status: "created", email: String(body.email).trim().toLowerCase(), nickname: null, email_verified: false } }),
  });

  it("Verify Email → account created → signed in: no pending verification state", async () => {
    created();
    let finishSignIn: () => void = () => undefined;
    signIn.mockImplementation(() => new Promise<void>((resolve) => { finishSignIn = resolve; }));
    show("en");
    fillForm({ email: "iamlu@163.com" });
    fireEvent.click(screen.getByRole("button", { name: en.verifyEmail }));
    expect(await screen.findByRole("heading", { name: en.done.heading })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(en.done.signingIn);
    expect(signIn).toHaveBeenCalledWith("iamlu@163.com", "a unique passphrase");
    expect(screen.queryByText(en.emailVerified)).toBeNull();
    expect(requests.map((r) => r.path)).toEqual(["GET /v1/config", "POST /v1/registrations"]);
    await act(async () => finishSignIn());
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/passphrase/);
  });

  it("a duplicate address stays on the form with a clear message", async () => {
    created();
    routes["POST /v1/registrations"] = () => ({ status: 409, body: { error: "email_taken" } });
    show("en");
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: en.verifyEmail }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.errors.email_taken);
    expect(screen.getByRole("heading", { name: en.heading })).toBeTruthy();
    expect(signIn).not.toHaveBeenCalled();
  });

  it.each(LOCALES.map((locale) => [locale]))("works the same in %s", async (locale) => {
    created();
    show(locale as Locale);
    const r = MESSAGES[locale as Locale].register;
    fireEvent.change(screen.getByLabelText(r.email), { target: { value: "jyun@example.org" } });
    fireEvent.change(screen.getByLabelText(r.password), { target: { value: "a unique passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: r.verifyEmail }));
    expect(await screen.findByRole("heading", { name: r.done.heading })).toBeTruthy();
    expect(requests.at(-1)!.body).toMatchObject({ locale });
  });
});

describe("account service status", () => {
  it("reproduces the installed-app failure: the identity service is not running → says so up front, and Retry recovers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    show();
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toContain(en.errors.local_server_down.replace("{host}", "localhost:8100"));
    expect(banner.textContent).not.toContain(en.errors.offline);
    fetchSpy.mockRestore();
    fakeIdentity(); // the service is started
    fireEvent.click(within(banner).getByRole("button", { name: en.retry }));
    await waitFor(() => expect(screen.queryByText(/isn't running/)).toBeNull());
    expect(requests.map((r) => r.path)).toContain("GET /v1/config");
  });
});

describe("Google", () => {
  const flowId = "22222222-2222-4222-8222-222222222222";
  let status: Record<string, unknown>;
  let authorizationUrl = "";
  // The desktop app (MOCKED shell): the code returns through the loopback listener. Here it never arrives, and the
  // fake service's /status answers what each test sets (the binding itself is covered in googleSignIn.test.tsx).
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoke.mockReset();
    invoke.mockImplementation(async (command: string) => command === "google_loopback_start" ? 51000 : command === "google_loopback_wait" ? new Promise(() => undefined) : undefined);
  });
  afterEach(() => { delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; });
  beforeEach(() => {
    status = { status: "started" };
    fakeIdentity({
      "POST /v1/google/flows": (_p, body) => {
        expect(body.code_challenge_method).toBe("S256");
        expect(String(body.code_challenge)).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(body).toMatchObject({ delivery: "loopback", loopback_port: 51000 });
        authorizationUrl = `https://accounts.google.com/o/oauth2/v2/auth?state=st&code_challenge=${String(body.code_challenge)}`;
        return { status: 201, body: { flow_id: flowId, state: "st", delivery: "loopback", authorization_url: authorizationUrl, page_url: `${IDENTITY_ORIGIN}/v1/google/flows/${flowId}/page?token=t`, expires_at: "z" } };
      },
      [`POST /v1/google/flows/${flowId}/status`]: (_p, body) => { expect(String(body.code_verifier).length).toBeGreaterThanOrEqual(43); return { status: 200, body: status }; },
      [`POST /v1/google/flows/${flowId}/complete`]: () => ({ status: 201, body: { status: "created", email: "g@example.org" } }),
      [`POST /v1/google/flows/${flowId}/link`]: (_p, body) => body.password === "website pass" ? { status: 200, body: { status: "linked", email: "g@example.org" } } : { status: 422, body: { error: "invalid_password", attempts_remaining: 4 } },
      [`POST /v1/google/flows/${flowId}/cancel`]: () => ({ status: 204 }),
    });
  });

  async function startGoogle() {
    show();
    fireEvent.click(await screen.findByRole("button", { name: en.googleButton }));
    expect(await screen.findByRole("heading", { name: en.googleFlow.waiting })).toBeTruthy();
    // The system browser opens Google; no WebView, no Google page inside the app.
    expect(openExternal).toHaveBeenCalledWith(authorizationUrl);
  }

  it("new account: Google verifies the email, the person sets the region and an app password, then signs in", async () => {
    await startGoogle();
    status = { status: "verified", outcome: "new_account", email: "g@example.org" };
    expect(await screen.findByRole("heading", { name: en.googleFlow.newHeading }, { timeout: 4000 })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en.region), { target: { value: "KR" } });
    // Required here too; nothing from the Google profile is filled in.
    expect((screen.getByLabelText(nicknameLabel()) as HTMLInputElement).value).toBe("");
    type(nicknameLabel(), "윤");
    type(en.password, "google app pass");
    type(en.confirmPassword, "google app pass");
    fireEvent.click(screen.getByRole("button", { name: en.googleFlow.create }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith("g@example.org", "google app pass"));
    const complete = requests.find((r) => r.path.endsWith("/complete"))!;
    expect(Object.keys(complete.body).sort()).toEqual(["code_verifier", "nickname", "password", "password_confirmation", "usage_region"]);
    expect(complete.body.usage_region).toBe("KR");
    expect(complete.body.nickname).toBe("윤");
  });

  it("existing account: linking needs that account's password", async () => {
    await startGoogle();
    status = { status: "verified", outcome: "link_required", email: "g@example.org" };
    await screen.findByRole("heading", { name: en.googleFlow.linkHeading }, { timeout: 4000 });
    type(en.password, "guess");
    fireEvent.click(screen.getByRole("button", { name: en.googleFlow.link }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.errors.invalid_password.replace("{remaining}", "4"));
    type(en.password, "website pass");
    fireEvent.click(screen.getByRole("button", { name: en.googleFlow.link }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith("g@example.org", "website pass"));
  });

  it("private beta: a new Google identity is told sign-up is closed right after Google, with no account form", async () => {
    await startGoogle();
    status = { status: "verified", outcome: "unavailable", failure: "registration_closed", email: "g@example.org" };
    expect(await screen.findByText(en.errors.registration_closed, {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: en.googleFlow.newHeading })).toBeNull();
    expect(screen.queryByText(en.googleFlow.account_unavailable)).toBeNull();
    expect(requests.some((r) => r.path.endsWith("/complete"))).toBe(false);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("cancelled in the browser: back to the form, nothing created", async () => {
    await startGoogle();
    status = { status: "cancelled", failure: "cancelled" };
    expect((await screen.findByRole("alert", {}, { timeout: 4000 })).textContent).toBe(en.googleFlow.cancelled);
    expect(screen.getByRole("heading", { name: en.heading })).toBeTruthy();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("cancelled in the app: tells the service and returns to the form", async () => {
    await startGoogle();
    fireEvent.click(screen.getByRole("button", { name: en.googleFlow.cancel }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.googleFlow.cancelled);
    expect(requests.some((r) => r.path === `POST /v1/google/flows/${flowId}/cancel`)).toBe(true);
    expect(invoke).toHaveBeenCalledWith("google_loopback_cancel", undefined);
  });

  it("failure at Google is explained", async () => {
    await startGoogle();
    status = { status: "failed", failure: "unverified_email" };
    expect((await screen.findByRole("alert", {}, { timeout: 4000 })).textContent).toBe(en.googleFlow.failed);
  });

  it("the Google button is hidden when the service has no Google client", async () => {
    fakeIdentity({ "GET /v1/config": () => ({ status: 200, body: { registration_open: true, google: { deliveries: [], sign_in: false }, password: { min: 8, max: 128 } } }) });
    show();
    await waitFor(() => expect(requests.some((r) => r.path === "GET /v1/config")).toBe(true));
    expect(screen.queryByRole("button", { name: en.googleButton })).toBeNull();
  });
});

describe("localization and accessibility", () => {
  it.each(LOCALES)("%s: every control is labelled in the interface language", (locale) => {
    const r = MESSAGES[locale].register;
    show(locale);
    for (const label of [r.email, r.password]) expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: r.heading })).toBeTruthy();
    expect(screen.getByText(r.intro)).toBeTruthy();
    expect(screen.getByRole("button", { name: r.submit })).toBeTruthy();
    expect(screen.getByRole("button", { name: r.verifyEmail })).toBeTruthy();
    expect(screen.getByRole("link", { name: r.terms })).toBeTruthy();
    expect(screen.getByRole("link", { name: r.privacyPolicy })).toBeTruthy();
    cleanup();
  });

  it("password visibility toggles are real buttons with state", () => {
    show();
    const password = screen.getByLabelText(en.password) as HTMLInputElement;
    const field = password.closest(".bw-field") as HTMLElement;
    const toggle = within(field).getByRole("button", { name: en.show });
    expect(password.type).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe(password.id);
    fireEvent.click(toggle);
    expect(password.type).toBe("text");
    expect(within(field).getByRole("button", { name: en.hide }).getAttribute("aria-pressed")).toBe("true");
  });

  it("help and error text are tied to their fields", () => {
    show();
    const password = screen.getByLabelText(en.password);
    const describedBy = password.getAttribute("aria-describedby")!.split(" ");
    expect(describedBy.map((id) => document.getElementById(id)?.textContent)).toContain(en.passwordHelp.replace("{min}", "8"));
    expect(screen.getByLabelText(en.email).getAttribute("autocomplete")).toBe("email");
    expect(password.getAttribute("autocomplete")).toBe("new-password");
  });

  it("has phone, tablet and desktop layouts", () => {
    const css = readFileSync(join(__dirname, "../src/pages/Register.css"), "utf8");
    expect(css).toMatch(/@media \(max-width: 760px\)/);
    expect(css).toMatch(/@media \(min-width: 761px\)/);
    expect(css).toMatch(/\.bw-password-toggle \{[^}]*min-height: 44px/); // touch target
  });
});
