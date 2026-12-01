// @vitest-environment jsdom
// The sign-in screen (macOS, Windows, iOS, Android) never shows a verification code field up front.
// Only an account whose server answers "otp_required" continues to a separate code step.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider, LOCALES, MESSAGES } from "../src/i18n";
import { Login } from "../src/pages/Login";
import { AccountError } from "../src/services/account";

const signIn = vi.fn();
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ signIn }) }));

afterEach(() => { cleanup(); signIn.mockReset(); });

const en = MESSAGES.en.login;

function enterPassword() {
  fireEvent.change(screen.getByLabelText(en.email), { target: { value: "person@example.org" } });
  fireEvent.change(screen.getByLabelText(en.password), { target: { value: "typed-password" } });
  fireEvent.click(screen.getByRole("button", { name: en.submit }));
}

describe("login two-factor step", () => {
  it.each(LOCALES)("shows no verification code field on the first screen (%s)", (locale) => {
    render(<I18nProvider initial={locale}><Login /></I18nProvider>);
    expect(screen.queryByLabelText(new RegExp(`^${MESSAGES[locale].login.otp}`))).toBeNull();
    expect(document.querySelector("[autocomplete=one-time-code]")).toBeNull();
    expect(document.body.textContent).not.toMatch(/if enabled|如已启用|如已啓用|設定している場合|활성화한 경우|si está activado/);
  });

  it("signs in an account without two-factor with email and password only", async () => {
    signIn.mockResolvedValue(undefined);
    render(<I18nProvider initial="en"><Login /></I18nProvider>);
    enterPassword();
    await waitFor(() => expect(signIn).toHaveBeenCalledWith("person@example.org", "typed-password", undefined));
    expect(screen.queryByLabelText(new RegExp(`^${en.otp}`))).toBeNull();
  });

  it("asks for the code in a separate step only when the account requires it", async () => {
    signIn.mockRejectedValueOnce(new AccountError("otp_required")).mockResolvedValueOnce(undefined);
    render(<I18nProvider initial="en"><Login /></I18nProvider>);
    enterPassword();

    const code = await screen.findByLabelText(new RegExp(`^${en.otp}`));
    expect(screen.getByRole("heading", { name: en.otpHeading })).toBeTruthy();
    expect(screen.queryByLabelText(en.password)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull(); // reaching the code step is not an error
    expect((screen.getByRole("button", { name: en.otpSubmit }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(code, { target: { value: " 123456 " } });
    fireEvent.click(screen.getByRole("button", { name: en.otpSubmit }));
    await waitFor(() => expect(signIn).toHaveBeenLastCalledWith("person@example.org", "typed-password", "123456"));
  });

  it("keeps the code step on a wrong code and can go back to a fresh sign-in", async () => {
    signIn.mockRejectedValueOnce(new AccountError("otp_required")).mockRejectedValueOnce(new AccountError("invalid_otp"));
    render(<I18nProvider initial="en"><Login /></I18nProvider>);
    enterPassword();
    fireEvent.change(await screen.findByLabelText(new RegExp(`^${en.otp}`)), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: en.otpSubmit }));
    expect(await screen.findByText(en.errors.invalid_otp)).toBeTruthy();
    expect(screen.getByLabelText(new RegExp(`^${en.otp}`)).getAttribute("aria-invalid")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: new RegExp(en.otpBack) }));
    expect(screen.queryByLabelText(new RegExp(`^${en.otp}`))).toBeNull();
    expect((screen.getByLabelText(en.password) as HTMLInputElement).value).toBe("");
  });
});
