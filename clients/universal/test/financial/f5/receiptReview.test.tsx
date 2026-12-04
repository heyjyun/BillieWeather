// @vitest-environment jsdom
// Stage F (F5), receipt capture through the real screen: a reading the OCR layer finished with the on-device
// backup method and could not double-check is never presented as read. The notice says so, every read value
// is marked Uncertain, saving needs the person's confirmation, nothing reaches the ledger before Save, and
// the confirmed review records the correction counts (never values). A cancelled read keeps the document
// and writes nothing. Fake on-device engine, synthetic receipt, in-memory SQLite.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { OcrLine, OcrResult } from "@billie/finance-core";
import initSqlJs from "sql.js";
import { migrate } from "../../helpers";
import { sqljsDriver } from "../../../src/services/sqljsDriver";
import { FinanceStore } from "../../../src/services/store";
import { resetDeepLinksForTests } from "../../../src/services/deepLink";

const files = new Map<string, ReturnType<typeof sqljsDriver>>();
vi.mock("../../../src/services/platform", async () => {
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
    deviceName: async () => "Mac", deviceIdentity: async () => null, saveFile: async () => true, listSnapshots: async () => [],
  };
});
const { registerOcrEngine, ocrStatistics } = await import("../../../src/services/ocrEngine");
const { default: App } = await import("../../../src/App");
const { openDatabase } = await import("../../../src/services/platform");

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); files.clear();
  localStorage.setItem("billie.locale", "en");
  sessionStorage.setItem("billie.token", "tok");
  resetDeepLinksForTests();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/account")) return new Response(JSON.stringify({ account: { email: "r@example.com", nickname: null, locale: "en", time_zone: null, usage_region: "US", registered_at: null, badges: [], owner_id: "12345678-1234-4123-8123-123456789abc" } }), { status: 200 });
    return new Response(JSON.stringify({ currency: null, version: "0", statement_count: 0, transaction_count: 0, statements: [], transactions: [], next_after_id: null, rules: [], categories: [] }), { status: 200 });
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); registerOcrEngine(null); });

const line = (text: string, x: number, y: number): OcrLine => ({ text, x, y, width: text.length * 10, height: 20, confidence: 0.97, words: [] });
// Every line is confidently read: only the OCR layer's warning makes the values uncertain.
const LINES = [line("BLUE BOTTLE COFFEE", 10, 10), line("Date: 11/14/2026 08:31", 10, 70), line("TOTAL", 10, 200), line("12.50", 300, 200)];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function seed() {
  const { driver } = await openDatabase();
  const store = new FinanceStore(driver);
  await store.ledger.setBookCurrency("USD");
  await store.ledger.createAccount({ name: "ZXQ Card", type: "credit_card" });
  return driver;
}
const entries = async (driver: Awaited<ReturnType<typeof seed>>) => driver.select<{ amount_cents: number }>("SELECT amount_cents FROM transactions WHERE deleted_at IS NULL");
async function choose() {
  window.history.replaceState(null, "", "/#/capture/receipt");
  render(<App />);
  const input = await screen.findByLabelText("Upload receipt") as HTMLInputElement;
  const file = new File([PNG as BlobPart], "receipt.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => PNG.buffer.slice(0) });
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
}

it("an unverified reading by the backup method: notice, every read value Uncertain, confirmation required, correction counts on Save", async () => {
  const result: OcrResult & { warnings: string[] } = { engine: { id: "ppocr-v6", version: "1" }, languages: ["en"], unsupported: [], errors: [],
    pages: [{ page: 1, width: 400, height: 300, rotation: 0, lines: LINES }], warnings: ["fallback_used", "unverified_reading"] };
  registerOcrEngine({ info: { id: "fake-device-ocr", location: "device", languages: ["en"] }, recognize: (async ({ onEvent }: { onEvent?: (e: unknown) => void }) => { onEvent?.({ type: "fallback" }); return result; }) as never });
  const record = vi.spyOn(ocrStatistics()!, "recordCorrection");
  const driver = await seed();
  await choose();
  const form = await screen.findByRole("form", { name: "Check the receipt" });
  const notice = form.querySelector("[data-recognition-notice]")!;
  expect(notice.getAttribute("data-recognition-notice")).toBe("fallback unverified");
  expect(notice.textContent).toContain("on-device backup method");
  // Confidently read, yet not presented as read: the reading was never double-checked.
  expect(within(form).getByLabelText("Total").getAttribute("data-certainty")).toBe("uncertain");
  expect(within(form).getByLabelText("Merchant").getAttribute("data-certainty")).toBe("uncertain");

  // Saving without the confirmation is refused, and nothing is written.
  await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "Check for duplicates and save" })); });
  expect(await entries(driver)).toEqual([]);
  expect(record).not.toHaveBeenCalled();

  fireEvent.change(within(form).getByLabelText("Merchant"), { target: { value: "Blue Bottle" } });
  fireEvent.click(within(form).getByLabelText("I checked the fields marked Uncertain or Missing"));
  await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "Check for duplicates and save" })); });
  expect(await screen.findByText(/Saved as an expense: Blue Bottle, \$12\.50\./)).toBeTruthy();
  expect(await entries(driver)).toEqual([{ amount_cents: -1250 }]);
  expect(record).toHaveBeenCalledTimes(1);
  const [key, fields, changed] = record.mock.calls[0];
  expect(key).toMatchObject({ engine: "ppocr-v6", documentType: "receipt" });
  expect(fields).toBeGreaterThanOrEqual(3);
  expect(changed).toBe(1);
});

it("a cancelled read keeps the document, writes nothing and records nothing", async () => {
  registerOcrEngine({ info: { id: "fake-device-ocr", location: "device", languages: ["en"] }, recognize: (({ signal }: { signal?: AbortSignal }) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError"))))) as never });
  const record = vi.spyOn(ocrStatistics()!, "recordCorrection");
  const driver = await seed();
  await choose();
  await screen.findByText("Reading your document…");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
  expect(await screen.findByText("Cancelled. Nothing was saved. Your document is still here.")).toBeTruthy();
  expect(screen.getByText(/Document: receipt\.png/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(await entries(driver)).toEqual([]);
  expect(record).not.toHaveBeenCalled();
});
