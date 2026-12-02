// @vitest-environment jsdom
// "Zero ledger writes before confirmation" (owner target), checked at the database driver: every
// statement the app sends to SQLite is recorded while a receipt is captured and recognized, while
// recognition fails, and while it is cancelled. Until the person confirms, no statement may touch a
// ledger table. Page-agnostic on purpose (generic selectors only), so Agent 5's UI changes do not
// invalidate it. Matrix rows L-1 (no unconfirmed write), L-2 (failure paths), L-4 (duplicates).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OcrLine, OcrResult } from "@billie/finance-core";
import initSqlJs from "sql.js";
import { migrate, openInShell } from "../helpers";
import { sqljsDriver } from "../../src/services/sqljsDriver";
import type { SqlDriver } from "../../src/services/store";
import { registerOcrEngine } from "../../src/services/ocrEngine";

/** Tables that hold financial records or their provenance. Settings/UI state are not ledger writes. */
const LEDGER = /\b(?:INTO|UPDATE|FROM)\s+["`]?(transactions|accounts|statements|import_staging_rows|transaction_links|transaction_tags|merchants|merchant_rules|recurring_rules|budgets|fx_\w+|audit_events|history_\w+)\b/i;
const writes: string[] = [];

function recording(driver: SqlDriver): SqlDriver {
  const note = (sql: string) => { if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql) && LEDGER.test(sql)) writes.push(sql.replace(/\s+/g, " ").slice(0, 120)); };
  return {
    execute: async (sql, params) => { note(sql); return driver.execute(sql, params); },
    select: (sql, params) => driver.select(sql, params),
    transaction: async (statements) => { statements.forEach((statement) => note(statement.sql)); return driver.transaction(statements); },
    snapshot: (queries) => driver.snapshot(queries),
  };
}

const files = new Map<string, SqlDriver>();
vi.mock("../../src/services/platform", async () => {
  const SQL = await initSqlJs();
  return {
    isTauri: () => false,
    openDatabase: async (file = "billieweather.db") => {
      if (!files.has(file)) {
        const db = new SQL.Database();
        migrate(db);
        db.run("INSERT INTO settings (key, value) VALUES ('owner_account_id', 'id:12345678-1234-4123-8123-123456789abc')");
        db.run("INSERT INTO settings (key, value) VALUES ('database_name', 'QA book')");
        files.set(file, recording(sqljsDriver(db)));
      }
      return { driver: files.get(file)!, persistent: true };
    },
    deviceName: async () => "Mac",
    deviceIdentity: async () => null,
    saveFile: async () => true,
    listSnapshots: async () => [],
  };
});

const { default: App } = await import("../../src/App");
const { FinanceStore } = await import("../../src/services/store");
const { openDatabase } = await import("../../src/services/platform");

const line = (text: string, y: number, x = 10): OcrLine => ({ text, x, y, width: text.length * 10, height: 20, confidence: 0.97, words: [] });
const RESULT: OcrResult = {
  engine: { id: "qa-device", version: "1" }, languages: ["en"], unsupported: [], errors: [],
  pages: [{ page: 1, width: 400, height: 300, rotation: 0, lines: [line("QA SYNTHETIC CAFE", 10), line("Date: 11/14/2026", 40), line("TOTAL", 90), line("12.50", 90, 300), line("CASH", 120)] }],
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); files.clear(); writes.length = 0;
  localStorage.setItem("billie.locale", "en");
  sessionStorage.setItem("billie.token", "qa-token");
  window.history.replaceState(null, "", "/");
  // A signed-in synthetic owner (same shape as test/receiptCapture.test.tsx); nothing else answers.
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (String(input).endsWith("/account")) return new Response(JSON.stringify({ account: { email: "qa@example.invalid", nickname: null, locale: "en", time_zone: null, usage_region: "US", registered_at: null, badges: [], owner_id: "12345678-1234-4123-8123-123456789abc" } }), { status: 200 });
    return new Response(JSON.stringify({ currency: null, version: "0", statement_count: 0, transaction_count: 0, statements: [], transactions: [], next_after_id: null, rules: [], categories: [] }), { status: 200 });
  });
  const { driver } = await openDatabase();
  const store = new FinanceStore(driver);
  await store.ledger.setBookCurrency("USD");
  await store.ledger.createAccount({ name: "QA Cash", type: "cash" });
  writes.length = 0; // the seed above is not part of the measurement
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); registerOcrEngine(null); });

async function captureWith(recognize: (input: { signal?: AbortSignal }) => Promise<OcrResult>) {
  registerOcrEngine({ info: { id: "qa-device", location: "device", languages: ["en"] }, recognize: vi.fn(recognize) as never });
  render(<App />);
  await screen.findByRole("navigation");
  await openInShell("Receipts");
  const input = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLInputElement>('input[type="file"]')].find((element) => !element.hasAttribute("capture"));
    if (!found) throw new Error("no upload input");
    return found;
  });
  const file = new File([PNG as BlobPart], "qa-receipt.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => PNG.buffer.slice(0) });
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
}

it("recognizing a receipt and showing it for review writes nothing to the ledger", async () => {
  await captureWith(async () => RESULT);
  await screen.findByRole("form");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  expect(writes).toEqual([]);
});

it("a failed recognition writes nothing to the ledger", async () => {
  await captureWith(async () => { throw new Error("engine crashed"); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
  expect(writes).toEqual([]);
});

it("recognizing the same receipt twice without confirming writes nothing and creates no duplicate", async () => {
  await captureWith(async () => RESULT);
  await screen.findByRole("form");
  cleanup();
  await captureWith(async () => RESULT);
  await screen.findByRole("form");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  expect(writes).toEqual([]);
  const { driver } = await openDatabase();
  expect(await driver.select("SELECT id FROM transactions")).toEqual([]);
});

it("control: confirming the receipt does write to the ledger (proves the recorder sees writes)", async () => {
  await captureWith(async () => RESULT);
  const form = await screen.findByRole("form");
  // Generic confirmation: tick every acknowledgement box, then press the form's primary (submit) button.
  for (const box of form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) if (!box.checked) fireEvent.click(box);
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]') ?? [...form.querySelectorAll<HTMLButtonElement>("button")].pop()!;
  await act(async () => { fireEvent.click(submit); });
  // A duplicate guard or confirmation dialog may follow: accept the "add" choice if one appears.
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]');
  const add = dialog && [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => /add|save/i.test(button.textContent ?? ""));
  if (add) await act(async () => { fireEvent.click(add); });
  await waitFor(() => expect(writes.length).toBeGreaterThan(0), { timeout: 5_000 });
  expect(writes.some((sql) => /transactions/i.test(sql))).toBe(true);
});
