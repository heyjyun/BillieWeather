// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { I18nProvider, LOCALES } from "../src/i18n";
import { Login } from "../src/pages/Login";
import { AccountError, signIn as requestSignIn } from "../src/services/account";
import contract from "../../../packages/design-tokens/src/interaction.json";

const attempt = vi.fn();
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({signIn: attempt}) }));
afterEach(() => { cleanup(); attempt.mockReset(); vi.restoreAllMocks(); vi.useRealTimers(); });

it("guards repeated form submissions through the slow threshold, reports failure and accepts a new attempt", async () => {
  vi.useFakeTimers();
  let reject!: (error: Error) => void;
  attempt.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; })).mockResolvedValueOnce(undefined);
  render(<I18nProvider initial="en"><Login /></I18nProvider>);
  const password = screen.getByLabelText("Password");
  fireEvent.change(screen.getByLabelText("Email"), {target: {value: "fixture@example.invalid"}});
  fireEvent.change(password, {target: {value: "fixture"}});
  const form = password.closest("form")!;
  act(() => { fireEvent.submit(form); fireEvent.submit(form); fireEvent.submit(form); });
  expect(attempt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", {name: "Signing in"}).getAttribute("aria-busy")).toBe("true");
  act(() => vi.advanceTimersByTime(contract.slowMs - 1));
  expect(screen.queryByText(contract.messages.en.slow)).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("status").textContent).toBe(contract.messages.en.slow);
  await act(async () => reject(new AccountError("invalid_credentials")));
  expect(screen.getByRole("alert").textContent).toBe(contract.messages.en.invalid);
  expect(screen.queryByText(contract.messages.en.slow)).toBeNull();
  fireEvent.change(password, {target: {value: "second-fixture"}});
  await act(async () => fireEvent.submit(form));
  expect(attempt).toHaveBeenCalledTimes(2);
});

it("terminates a pending bearer login without replaying the password", async () => {
  vi.useFakeTimers();
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_url, options) => new Promise((_resolve, reject) => {
    options!.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {once: true});
  }));
  const failure = expect(requestSignIn("fixture@example.invalid", "fixture")).rejects.toMatchObject({code: "timeout"});
  await vi.advanceTimersByTimeAsync(contract.timeoutMs);
  await failure;
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("ships the same feedback styles and complete label catalog to both renderers", () => {
  const keys = Object.keys(contract.messages.en).sort();
  for (const locale of LOCALES) {
    expect(Object.keys(contract.messages[locale]).sort()).toEqual(keys);
    expect(Object.values(contract.messages[locale]).every(label => label.trim())).toBe(true);
  }
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
  expect(read("../src/styles.css")).toContain("public/billie-interaction.css");
  expect(read("../../../app/views/layouts/billie.html.erb")).toContain("/billie-interaction.css");
  expect(read("../../../config/locales/billie_interaction.rb")).toContain("packages/design-tokens/src/interaction.json");
  expect(read("../../../public/billie-interaction.css")).toContain("prefers-reduced-motion: reduce");
});
