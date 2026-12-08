// @vitest-environment jsdom
// H6 suggestions in the receipt review form ("Suggested: 8.37 - Use"): shown only where the safety layer verified a value that
// differs from, or fills, the legacy-prefilled field; one click copies it into the editable field, nothing is applied or saved
// by itself, and outside Development nothing is shown. The H6 report is stubbed with a fixed receiptOutput; synthetic data only.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { OcrLine, OcrResult, ShadowReceiptOutput } from "@billie/finance-core";
import initSqlJs from "sql.js";
import { migrate, openInShell } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceStore } from "../src/services/store";
import { registerOcrEngine } from "../src/services/ocrEngine";
import { resetDeepLinksForTests } from "../src/services/deepLink";

const control = vi.hoisted(() => ({ output: null as unknown }));
vi.mock("@billie/finance-core", async (original) => {
  const actual = await original<typeof import("@billie/finance-core")>();
  return { ...actual, shadowFinancialSafety: (...args: Parameters<typeof actual.shadowFinancialSafety>) => ({ ...actual.shadowFinancialSafety(...args), receiptOutput: control.output }) };
});

const files = new Map<string, ReturnType<typeof sqljsDriver>>();
vi.mock("../src/services/platform", async () => {
  const SQL = await initSqlJs();
  return {
    isTauri: () => false,
    openDatabase: async (file = "billieweather.db") => {
      if (!files.has(file)) {
        const db = new SQL.Database();
        migrate(db);
        db.run("INSERT INTO settings (key, value) VALUES ('owner_account_id', 'id:12345678-1234-4123-8123-123456789abc')");
        db.run("INSERT INTO settings (key, value) VALUES ('database_name', 'Receipt book')");
        files.set(file, sqljsDriver(db));
      }
      return { driver: files.get(file)!, persistent: true };
    },
    deviceName: async () => "Mac",
    deviceIdentity: async () => null,
    saveFile: async () => true,
    listSnapshots: async () => [],
  };
});

const { default: App } = await import("../src/App");
const { openDatabase } = await import("../src/services/platform");

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); files.clear();
  localStorage.setItem("billie.locale", "en");
  sessionStorage.setItem("billie.token", "tok");
  window.history.replaceState(null, "", "/");
  resetDeepLinksForTests();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/account")) return new Response(JSON.stringify({ account: { email: "r@example.com", nickname: null, locale: "en", time_zone: null, usage_region: "US", registered_at: null, badges: [], owner_id: "12345678-1234-4123-8123-123456789abc" } }), { status: 200 });
    return new Response(JSON.stringify({ currency: null, version: "0", statement_count: 0, transaction_count: 0, statements: [], transactions: [], next_after_id: null, rules: [], categories: [] }), { status: 200 });
  });
  control.output = null;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); registerOcrEngine(null); });

const line = (text: string, x: number, y: number, confidence: number | null = 0.95): OcrLine => ({ text, x, y, width: text.length * 10, height: 20, confidence, words: [] });
const LINES: OcrLine[] = [
  line("BLUE BOTTLE COFFEE", 10, 10), line("Date: 11/14/2026 08:31", 10, 70),
  line("Latte", 10, 120), line("5.50", 300, 121), line("Croissant", 10, 150), line("7.00", 300, 150),
  line("TOTAL", 10, 200), line("12.50", 300, 202), line("VISA ****1234", 10, 240),
];
const verified = <T,>(value: T | null, decision: "verified_candidate" | "review_required" = "verified_candidate") => ({ value, decision, reasons: [] as string[] });
const output = (over: Partial<ShadowReceiptOutput> = {}): ShadowReceiptOutput => ({
  exponent: 2, capped: false, total: verified(837), date: verified("2026-11-14"), currency: verified<string>(null, "review_required"), merchant: verified("BLUE BOTTLE COFFEE"), ...over,
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
async function openForm() {
  const { driver } = await openDatabase();
  const store = new FinanceStore(driver);
  await store.ledger.setBookCurrency("USD");
  await store.ledger.createAccount({ name: "ZXQ Card", type: "credit_card" });
  const result: OcrResult = { engine: { id: "fake-device-ocr", version: "1" }, languages: ["en"], pages: [{ page: 1, width: 400, height: 300, rotation: 0, lines: LINES }], errors: [], unsupported: [] };
  registerOcrEngine({ info: { id: "fake-device-ocr", location: "device", languages: ["en"] }, recognize: vi.fn(async () => result) });
  render(<App />);
  await screen.findByRole("navigation");
  await openInShell("Receipts");
  await screen.findByRole("heading", { name: "Capture a receipt" });
  const input = await screen.findByLabelText("Upload receipt") as HTMLInputElement;
  const file = new File([PNG as BlobPart], "receipt.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => PNG.buffer.slice(0) });
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
  return screen.findByRole("form", { name: "Check the receipt" });
}

it("offers a verified total that differs from the legacy reading; one click fills the field, nothing else changes", async () => {
  control.output = output();
  const form = await openForm();
  const total = within(form).getByLabelText("Total") as HTMLInputElement;
  expect(total.value).toBe("12.50");
  const suggestion = form.querySelector('[data-field-suggestion="total"]') as HTMLElement;
  expect(suggestion.textContent).toContain("Suggested: 8.37");
  expect(suggestion.textContent).toContain("Matches the printed total and line items.");
  // No raw confidence in the line, and the form is not touched until the click.
  expect(suggestion.textContent).not.toMatch(/\d%|0\.\d\d/);
  expect(total.value).toBe("12.50");
  // The date agrees with the legacy reading, the merchant is already filled, no currency was read by H6: nothing offered.
  for (const key of ["date", "currency", "merchant"]) expect(form.querySelector(`[data-field-suggestion="${key}"]`)).toBeNull();
  await act(async () => { fireEvent.click(within(suggestion).getByRole("button", { name: "Use 8.37 for Total" })); });
  expect((within(form).getByLabelText("Total") as HTMLInputElement).value).toBe("8.37");
  expect(within(form).getByLabelText("Total").getAttribute("data-certainty")).toBe("edited");
  expect(form.querySelector('[data-field-suggestion="total"]')).toBeNull();
  // Using a suggestion is an edit, not a save: the review form is still open and nothing was written.
  const { driver } = await openDatabase();
  expect(await driver.select("SELECT id FROM transactions WHERE deleted_at IS NULL")).toEqual([]);
  expect(screen.getByRole("form", { name: "Check the receipt" })).toBeTruthy();
});

it("offers nothing the safety layer has not verified", async () => {
  control.output = output({ total: verified(837, "review_required") });
  const form = await openForm();
  expect(form.querySelector("[data-field-suggestion]")).toBeNull();
});

it("shows nothing and runs nothing outside Development", async () => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_BILLIE_DEVELOPER_AI", "");
  control.output = output();
  const form = await openForm();
  expect(form.querySelector("[data-field-suggestion]")).toBeNull();
  expect((within(form).getByLabelText("Total") as HTMLInputElement).value).toBe("12.50");
});
