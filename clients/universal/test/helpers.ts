import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import initSqlJs, { type Database } from "sql.js";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceStore } from "../src/services/store";
import { isAvailable, MODULES, type Transaction } from "@billie/shared-types";
import { vi } from "vitest";

export const MIGRATIONS_DIR = join(__dirname, "../src-tauri/migrations");
export const FIXTURES = join(__dirname, "../../../packages/finance-core/fixtures");

/** Applies each migration once, in order (like Tauri's SQL plugin). `upTo` stops at that version. */
export function migrate(db: Database, upTo = Infinity) {
  db.exec("CREATE TABLE IF NOT EXISTS test_migrations (version INTEGER PRIMARY KEY)");
  const applied = new Set((db.exec("SELECT version FROM test_migrations")[0]?.values ?? []).map((row) => Number(row[0])));
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    const version = Number(file.slice(0, 4));
    if (version > upTo || applied.has(version)) continue;
    db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    db.run("INSERT INTO test_migrations (version) VALUES (?)", [version]);
  }
}

export async function newStore() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  migrate(db);
  return { db, store: new FinanceStore(sqljsDriver(db)) };
}

/** The fields every platform stores for an imported row (the shared Ruby fixtures compare exactly these). */
export const legacyRow = ({ bookedOn, description, amountCents, category, taxReview, excluded }: Transaction) => ({ bookedOn, description, amountCents, category, taxReview, excluded });

export const fixtureBytes = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, "statements", name)));

/**
 * A minimal text PDF: each page is a list of lines; a line is either text or
 * columns at x positions ([x, text][]), like a bank statement table. Synthetic data only.
 */
export function makePdf(pages: Array<Array<string | Array<[number, string]>>>): Uint8Array {
  const escape = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`);
  const objects: string[] = [];
  const add = (body: string) => objects.push(body) - 1 + 1; // object numbers start at 1
  const catalog = add("<< /Type /Catalog /Pages 2 0 R >>");
  const pagesRef = add(""); // filled in below
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const kids: number[] = [];
  for (const lines of pages) {
    const ops = lines.map((line, index) => {
      const y = 760 - index * 16;
      const columns = typeof line === "string" ? [[50, line] as [number, string]] : line;
      return columns.map(([x, text]) => `BT /F1 10 Tf 1 0 0 1 ${x} ${y} Tm (${escape(text)}) Tj ET`).join("\n");
    }).join("\n");
    const content = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[pagesRef - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out); // ASCII only, so string offsets are byte offsets
}

/**
 * Opens a page from the app shell the way a person would: a sidebar entry when it is there, otherwise
 * through Transactions › Add & Sync or Settings. A module that is not in the sidebar still works; it is
 * opened from Settings › Feature Library. Labels are the English (or Simplified Chinese) names tests
 * used before the Feature Library.
 */
const SHELL_ROUTES: Record<string, string[]> = {
  Import: ["Transactions", "Add & Sync", "Import statements"],
  Receipts: ["Transactions", "Add & Sync", "Scan & Capture"],
  Dashboard: ["Financial Overview"],
  "All Transactions": ["Transactions", "All Transactions"],
  // Sidebar items renamed to their Feature Library module names.
  Categories: ["Categories"],
  Accounts: ["Accounts & Assets"],
  "Budgets & schedules": ["Budgets"],
  "Merchants & tags": ["Categories", "Merchants & tags"],
  "Manual home": ["Transactions", "Add & Sync", "Manual bookkeeping"],
  Data: ["Settings", "Data Management", "Open database manager"],
  数据管理: ["设置", "数据管理", "打开数据库管理"],
  导入: ["交易记录", "添加与同步", "导入账单"],
};

/** Which Feature Library module (packages/shared-types/schema/module-catalog.json) shows each page. */
const SHELL_MODULES: Record<string, string> = {
  Import: "transactions", Receipts: "transactions", Dashboard: "overview", "All Transactions": "transactions", "Manual home": "transactions",
  导入: "transactions", Categories: "categories", "Merchants & tags": "categories", Accounts: "accounts", "Budgets & schedules": "budgets",
  Reports: "reports",
};

export async function openInShell(label: string): Promise<void> {
  const { act, fireEvent, screen, waitFor, within } = await import("@testing-library/react");
  const navigation = await screen.findByRole("navigation");
  const sidebar = within(navigation);
  const click = async (element: HTMLElement) => {
    await act(async () => { fireEvent.click(element); });
    // A sidebar, library or tab click can load a workspace on demand.
    await act(() => vi.dynamicImportSettled());
  };
  const direct = sidebar.queryByRole("button", { name: label });
  if (direct) {
    await click(direct);
    return;
  }
  const route = SHELL_ROUTES[label] ?? [];
  const moduleId = SHELL_MODULES[label];
  let steps = route;
  if (moduleId && !navigation.querySelector(`[data-module="${moduleId}"]`)) {
    // Not in the sidebar: Settings › Features & Sidebar (the Feature Library) › the module's Open button.
    await click(sidebar.getByRole("button", { name: "Settings" }));
    // Settings and the library are loaded on first use, which can take a moment in a cold test run.
    const card = await waitFor(() => { const found = document.querySelector<HTMLElement>(`#settings-feature-library [data-module="${moduleId}"]`); if (!found) throw new Error("no card"); return found; }, { timeout: 5000 });
    await click(within(card).getByRole("button", { name: /^Open / }));
    steps = route.slice(1);
  } else {
    if (!route.length) throw new Error(`openInShell: no route to "${label}"`);
    await click(sidebar.getByRole("button", { name: route[0] }));
    steps = route.slice(1);
  }
  // The shell's tabs precede the page, so the first match is the tab. Settings tabs are role="tab".
  for (const step of steps) {
    const target = await waitFor(() => {
      const found = screen.queryAllByRole("tab", { name: step })[0] ?? screen.queryAllByRole("button", { name: step })[0];
      if (!found) throw new Error(`openInShell: no "${step}"`);
      return found;
    }, { timeout: 5000 });
    await click(target);
  }
}

/**
 * Every available module works in the app for every account; only the sidebar starts minimal. Tests
 * that navigate by sidebar buttons (Accounts, Categories, Planning, Reports…) call this in beforeEach:
 * an account with no stored choice gets every available module in its sidebar, as if the person had
 * chosen them in Settings › Feature Library. Stored choices win.
 */
const realGetItem = typeof Storage === "undefined" ? null : Storage.prototype.getItem;

export function showAllModulesInSidebar(): void {
  const allOn = JSON.stringify({ format: 1, modules: Object.fromEntries(MODULES.filter((module) => isAvailable(module, "app")).map((module) => [module.id, { sidebarVisible: true, changedAt: "2026-11-23T00:00:00.000Z" }])) });
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
    const value = realGetItem!.call(this, key);
    return value === null && key.startsWith("billie.modules.v1:") ? allOn : value;
  });
}
