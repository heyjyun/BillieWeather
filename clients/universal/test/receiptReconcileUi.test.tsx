// @vitest-environment jsdom
// B6 through the real receipt screen: ranked candidates with reasons, reject / reconsider / undo in the session, nothing
// merged or written. Synthetic data only.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { OcrLine, OcrResult } from "@billie/finance-core";
import initSqlJs from "sql.js";
import { migrate, openInShell } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceStore } from "../src/services/store";
import { registerOcrEngine } from "../src/services/ocrEngine";
import { resetDeepLinksForTests } from "../src/services/deepLink";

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

type Call = { url: string; method: string; body: string | null };
let calls: Call[] = [];
let receiptResponses: Array<{ status: number; body: unknown }> = [];

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); files.clear(); calls = []; receiptResponses = [];
  localStorage.setItem("billie.locale", "en");
  sessionStorage.setItem("billie.token", "tok");
  window.history.replaceState(null, "", "/");
  resetDeepLinksForTests();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null });
    if (url.endsWith("/account")) return new Response(JSON.stringify({ account: { email: "r@example.com", nickname: null, locale: "en", time_zone: null, usage_region: "US", registered_at: null, badges: [], owner_id: "12345678-1234-4123-8123-123456789abc" } }), { status: 200 });
    if (url.endsWith("/finance/receipts")) {
      const next = receiptResponses.shift() ?? { status: 500, body: {} };
      return new Response(JSON.stringify(next.body), { status: next.status });
    }
    return new Response(JSON.stringify({ currency: null, version: "0", statement_count: 0, transaction_count: 0, statements: [], transactions: [], next_after_id: null, rules: [], categories: [] }), { status: 200 });
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); registerOcrEngine(null); });

const click = async (element: HTMLElement) => act(async () => { fireEvent.click(element); });
const nav = (name: string) => openInShell(name);

/** Engine-style observations: the label and the amount of one printed row come as two lines (Apple Vision does). */
const line = (text: string, x: number, y: number, confidence: number | null = 0.95): OcrLine => ({ text, x, y, width: text.length * 10, height: 20, confidence, words: [] });
const RECEIPT_LINES: OcrLine[] = [
  line("BLUE BOTTLE COFFEE", 10, 10),
  line("123 Main St", 10, 40),
  line("Date: 11/14/2026 08:31", 10, 70),
  line("Latte", 10, 120), line("5.50", 300, 121),
  line("Croissant", 10, 150), line("7.00", 300, 150),
  // A hard-to-read total: below the 0.8 the person must check.
  line("TOTAL", 10, 200, 0.6), line("12.50", 300, 202, 0.6),
  line("VISA ****1234", 10, 240),
];

function fakeEngine(lines = RECEIPT_LINES) {
  const result: OcrResult = { engine: { id: "fake-device-ocr", version: "1" }, languages: ["en"], pages: [{ page: 1, width: 400, height: 300, rotation: 0, lines }], errors: [], unsupported: [] };
  const recognize = vi.fn(async () => result);
  registerOcrEngine({ info: { id: "fake-device-ocr", location: "device", languages: ["en"] }, recognize });
  return recognize;
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
async function uploadReceipt() {
  const input = await screen.findByLabelText("Upload receipt") as HTMLInputElement;
  const file = new File([PNG as BlobPart], "receipt.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => PNG.buffer.slice(0) });
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
  return screen.findByRole("form", { name: "Check the receipt" });
}

/** A book in USD with one card account, optionally holding the bank's copy of the purchase. */
async function seed(options: { existing?: boolean } = {}) {
  const { driver } = await openDatabase();
  const store = new FinanceStore(driver);
  await store.ledger.setBookCurrency("USD");
  const card = await store.ledger.createAccount({ name: "ZXQ Card", type: "credit_card" });
  if (options.existing) await store.ledger.createEntry({ kind: "expense", amountCents: 1250, occurredOn: "2026-11-14", accountId: card.id, category: "Food & dining", description: "BLUE BOTTLE COFFEE" });
  return { driver, card };
}

const entries = async (driver: Awaited<ReturnType<typeof seed>>["driver"]) =>
  driver.select<{ description: string; amount_cents: number; kind: string; note: string | null; booked_on: string; occurred_at_time: string | null }>("SELECT description, amount_cents, kind, note, booked_on, occurred_at_time FROM transactions WHERE deleted_at IS NULL ORDER BY id");

async function openReceipts() {
  render(<App />);
  await screen.findByRole("navigation");
  await nav("Receipts");
  await screen.findByRole("heading", { name: "Capture a receipt" });
}

it("shows reasons for each candidate, lets the person reject, reconsider and undo, and writes nothing", async () => {
  fakeEngine();
  const { driver, card } = await seed({ existing: true });
  const store = new FinanceStore(driver);
  await store.ledger.createEntry({ kind: "expense", amountCents: 1250, occurredOn: "2026-11-15", accountId: card.id, category: "Food & dining", description: "BLUE BOTTLE COFFEE" });
  await openReceipts();
  const form = await uploadReceipt();
  fireEvent.click(within(form).getByLabelText("I checked the fields marked Uncertain or Missing"));
  await click(within(form).getByRole("button", { name: "Check for duplicates and save" }));
  const guard = await screen.findByRole("alertdialog", { name: "Several transactions could be this receipt" });
  const panel = within(guard).getByLabelText("Why these transactions");
  expect(panel.querySelectorAll("li[data-level]")).toHaveLength(2);
  expect(panel.textContent).toContain("The amount is the same ($12.50).");
  expect(panel.textContent).toContain("Same merchant name.");
  expect(panel.textContent).toContain("Other transactions look just as likely: you choose.");
  expect(within(guard).getAllByRole("radio")).toHaveLength(2);

  // Reject one: it leaves the radio choices and can be reconsidered; undo brings it back too.
  await click(within(panel).getAllByRole("button", { name: "Not this one" })[0]);
  expect(within(guard).getAllByRole("radio")).toHaveLength(1);
  expect(panel.querySelector("li[data-state='rejected']")).not.toBeNull();
  await click(within(panel).getByRole("button", { name: "Consider again" }));
  expect(within(guard).getAllByRole("radio")).toHaveLength(2);
  await click(within(panel).getAllByRole("button", { name: "Not this one" })[0]);
  await click(within(panel).getByRole("button", { name: "Undo last decision" }));
  expect(within(guard).getAllByRole("radio")).toHaveLength(2);

  // Confirm from the list, then undo from the result screen: back to the form, nothing was ever written.
  await click(within(panel).getAllByRole("button", { name: "This is it (don't add)" })[0]);
  expect(await screen.findByText(/Not added/)).toBeTruthy();
  await click(screen.getByRole("button", { name: "Undo: it is not this transaction" }));
  expect(await screen.findByRole("form", { name: "Check the receipt" })).toBeTruthy();
  expect(await entries(driver)).toHaveLength(2);
});
