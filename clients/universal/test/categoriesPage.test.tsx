// @vitest-environment jsdom
import { findFileInput } from "./uiHelpers";
// The Categories page through the real UI: add a custom category, run "Categorize with AI"
// (consent panel → one request to the BillieWeather server → results applied locally), then
// open the category's details, rename it and delete it.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import initSqlJs from "sql.js";
import { fixtureBytes, migrate, openInShell, showAllModulesInSidebar } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";

// The NLP engine now recognizes AWS, so the sample statement uses an invented business instead (stays Uncategorized).
const unknownMerchantBytes = () => new TextEncoder().encode(new TextDecoder().decode(fixtureBytes("basic-amount.csv")).replace("AMAZON WEB SERVICES AWS.AMAZON.CO", "AARDVANTH LTD 3021"));

import { API_ORIGIN } from "../src/services/account";

vi.mock("../src/services/platform", () => ({
  isTauri: () => false,
  openDatabase: async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    migrate(db);
    return { driver: sqljsDriver(db), persistent: true };
  },
  deviceName: async () => "Test Mac",
  deviceIdentity: async (candidate: string) => ({ deviceId: candidate, platform: "macos", reportable: true }),
  saveFile: async () => true,
}));

const account = { email: "cat@example.com", nickname: null, locale: "en", timeZone: null, usageRegion: "US", registeredAt: "2025-11-01T12:00:00Z" /* an established account: not shown the new-account welcome */, badges: [] };
vi.mock("../src/services/account", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/account")>();
  return {
    ...real,
    signIn: vi.fn(async () => ({ token: "tok", expiresAt: "2026-12-09T00:00:00Z", account })),
    fetchAccount: vi.fn(async () => account),
    updateAccount: vi.fn(async () => account),
    signOutRemote: vi.fn(async () => undefined),
  };
});

const { default: App } = await import("../src/App");
// The pages opened below are React.lazy chunks; the first import in a worker compiles them, which takes
// seconds on a busy machine. Loading them (and SQL's WASM) here keeps that out of the UI waits.
await Promise.all([initSqlJs(), import("../src/pages/Transactions"), import("../src/pages/AddSync"), import("../src/pages/Import"), import("../src/pages/Categories")]);

const nav = (label: string) => openInShell(label);

beforeEach(() => { showAllModulesInSidebar(); localStorage.clear(); sessionStorage.clear(); localStorage.setItem("billie.locale", "en"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("adds a category, categorizes with AI after consent, and manages the category", async () => {
  const categorize: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === `${API_ORIGIN}/api/client/v1/finance/categorize`) {
      categorize.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      const items = (categorize.at(-1)!.body.items as Array<{ key: string; description: string }>);
      return new Response(JSON.stringify({ assignments: items.map((item) => ({ key: item.key, category: item.description.startsWith("AARDVANTH") ? "Cloud" : "Uncategorized" })) }), { status: 200 });
    }
    const path = url.replace(`${API_ORIGIN}/api/client/v1/finance`, "");
    if (path === "") return new Response(JSON.stringify({ currency: null, version: "v0", statement_count: 0, transaction_count: 0 }), { status: 200 });
    if (path === "/statements") return new Response(JSON.stringify({ statements: [] }), { status: 200 });
    if (path === "/rules") return new Response(JSON.stringify({ rules: [] }), { status: 200 });
    if (path === "/categories") return new Response(JSON.stringify({ categories: [] }), { status: 200 });
    if (path.startsWith("/transactions")) return new Response(JSON.stringify({ transactions: [], next_after_id: null }), { status: 200 });
    return new Response("{}", { status: 404 });
  });

  render(<App />);
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "cat@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
  const create = await screen.findByRole("button", { name: "Create database" });
  // The name field is filled in with the device name asynchronously; an empty name is not submitted.
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Database name").value).toBe("Test Mac"));
  await act(async () => fireEvent.click(create));
  await screen.findByRole("navigation");

  await nav("Import");
  const input = await findFileInput();
  const bytes = unknownMerchantBytes();
  const file = new File([bytes as BlobPart], "basic-amount.csv", { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
  await act(async () => fireEvent.change(input, { target: { files: [file] } }));
  // Every file is previewed first; nothing is saved until the person confirms.
  // Reading the file crosses real async boundaries (hashing, decoding). Wait for the preview outside act():
  // inside it React holds the result back until the callback ends, so the button could never appear.
  const confirm = await screen.findByRole("button", { name: "Import 9 transactions" }, { timeout: 8000 });
  await act(async () => fireEvent.click(confirm));
  await screen.findByText(/9 transactions imported/);

  // Where the money goes: the dashboard splits spending by category and links to each one's details.
  await nav("Dashboard");
  // The Overview opens on This month; the fixtures are older, so look at all time.
  fireEvent.change(await screen.findByLabelText("Date range"), { target: { value: "all_time" } });
  const mix = within(await screen.findByRole("region", { name: "Spending breakdown" }));
  expect(await mix.findByText("$1,650.00")).toBeTruthy();
  // The rent row is filed under Housing › Rent (a built-in subcategory rule): Housing drills down to it.
  await act(async () => fireEvent.click(await mix.findByRole("button", { name: "Housing ›" })));
  await act(async () => fireEvent.click(await mix.findByRole("button", { name: "Rent" })));
  expect(await screen.findByRole("heading", { name: "Transactions", level: 1 })).toBeTruthy();
  expect(await screen.findByText(/Monthly rent - Oak Street Apartments/i)).toBeTruthy();

  await nav("Categories");
  await screen.findByRole("heading", { name: "All categories" });
  expect(screen.getByRole("heading", { name: "Spending month by month" })).toBeTruthy();
  expect(screen.getByRole("list", { name: "Monthly spending by category" }).children).toHaveLength(6);
  // Category and tag administration lives in a management dialog, opened from the page header.
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Manage Categories & Tags" })));
  await screen.findByRole("dialog", { name: "Manage categories & tags" });
  expect(screen.getByText("2 transaction(s) are Uncategorized. AI can suggest a category for each; categories you chose are never changed.")).toBeTruthy();

  fireEvent.change(screen.getByLabelText("New category"), { target: { value: "Cloud" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Add category" })));
  await screen.findByText("Category “Cloud” added.");
  await act(async () => fireEvent.change(screen.getByLabelText("New category"), { target: { value: "shopping" } }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Add category" })));
  await screen.findByText("You already have a category with that name.");

  // Nothing is sent until the person confirms the consent panel, which shows exactly what goes.
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Categorize with AI" })));
  const consent = await screen.findByRole("dialog", { name: "Check what will be sent" });
  expect(categorize).toEqual([]);
  expect(within(consent).getByText("AARDVANTH LTD")).toBeTruthy();
  expect(within(consent).getByText("HYPERLINK evil")).toBeTruthy();
  expect(consent.textContent).toContain("Food & dining › Groceries");
  expect(consent.textContent).toContain("Cloud");
  await act(async () => fireEvent.click(within(consent).getByRole("button", { name: "Send and categorize" })));
  await screen.findByText("1 transaction(s) categorized from 2 merchant(s).");

  expect(categorize).toHaveLength(1);
  expect(categorize[0].headers.get("Authorization")).toBe("Bearer tok");
  // Every visible category, as its full path, parents first.
  expect(categorize[0].body.categories).toContain("Food & dining › Groceries");
  expect(categorize[0].body.categories).toContain("Cloud");
  expect((categorize[0].body.categories as string[]).indexOf("Food & dining")).toBeLessThan((categorize[0].body.categories as string[]).indexOf("Food & dining › Groceries"));
  expect(categorize[0].body).toEqual({
    consent: true,
    categories: categorize[0].body.categories,
    items: [{ key: "1", description: "AARDVANTH LTD", direction: "out" }, { key: "2", description: "HYPERLINK evil", direction: "out" }],
  });
  expect(JSON.stringify(categorize[0].body)).not.toMatch(/61\.2|6120|2026-|b\.csv|basic-amount/);

  // Details of the custom category: its transaction, then rename and delete.
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show details for Cloud" })));
  await screen.findByRole("heading", { name: "Cloud" });
  expect(screen.getByText("AARDVANTH LTD 3021")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Category name"), { target: { value: "Cloud & hosting" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rename" })));
  await screen.findByText("Renamed “Cloud” to “Cloud & hosting”.");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete category" })));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete" })));
  await screen.findByText("Category “Cloud & hosting” deleted; 1 transaction(s) are now Uncategorized.");
  await screen.findByRole("heading", { name: "All categories" });

  // The Transactions page offers the person's categories too.
  fireEvent.change(screen.getByLabelText("New category"), { target: { value: "Pets" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Add category" })));
  await nav("All Transactions");
  const select = (await screen.findByLabelText("Category for AARDVANTH LTD 3021")) as HTMLSelectElement;
  fireEvent.focus(select); // a row's picker builds its list when it is used
  expect([...select.options].map((option) => option.value)).toContain("Pets");
}, 30_000); // the whole app: sign-in, a database, an import and several pages; 4-10 s when the full suite loads the machine

it("manages tags from the categories dialog, the same tags the Merchants & tags page shows", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/finance")) return new Response(JSON.stringify({ currency: null, version: "v0" }), { status: 200 });
    if (url.endsWith("/statements")) return new Response(JSON.stringify({ statements: [] }), { status: 200 });
    if (url.endsWith("/rules")) return new Response(JSON.stringify({ rules: [] }), { status: 200 });
    if (url.endsWith("/categories")) return new Response(JSON.stringify({ categories: [] }), { status: 200 });
    if (url.includes("/transactions")) return new Response(JSON.stringify({ transactions: [], next_after_id: null }), { status: 200 });
    return new Response("{}", { status: 404 });
  });
  render(<App />);
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "cat@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
  const create = await screen.findByRole("button", { name: "Create database" });
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Database name").value).toBe("Test Mac"));
  await act(async () => fireEvent.click(create));
  await screen.findByRole("navigation");

  await nav("Categories");
  await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Manage Categories & Tags" })));
  const dialog = within(await screen.findByRole("dialog", { name: "Manage categories & tags" }));
  // The same DimensionPanel component the Merchants & tags page uses (src/pages/Lists.tsx), not a
  // second tag admin UI: same "Tags" heading, same "New name" field, same ledger.ts data underneath.
  await dialog.findByRole("heading", { name: "Tags" });
  fireEvent.change(dialog.getByLabelText("New name"), { target: { value: "Reimbursable" } });
  await act(async () => fireEvent.click(within(dialog.getByRole("heading", { name: "Tags" }).closest("section")!).getByRole("button", { name: "Add" })));
  await dialog.findByText("Reimbursable");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Close" })));

  // The Merchants & tags page (src/pages/Lists.tsx) shows that very tag: one data layer, two entry points.
  await nav("Merchants & tags");
  await screen.findByRole("heading", { name: "Tags" });
  expect(screen.getByText("Reimbursable")).toBeTruthy();
});

it("explains a server without AI and an offline device, and changes nothing", async () => {
  let mode: "not_configured" | "offline" = "not_configured";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/finance/categorize")) {
      if (mode === "offline") throw new TypeError("network down");
      return new Response(JSON.stringify({ error: "not_configured" }), { status: 503 });
    }
    if (url.endsWith("/finance")) return new Response(JSON.stringify({ currency: null, version: "v0" }), { status: 200 });
    if (url.endsWith("/statements")) return new Response(JSON.stringify({ statements: [] }), { status: 200 });
    if (url.endsWith("/rules")) return new Response(JSON.stringify({ rules: [] }), { status: 200 });
    if (url.includes("/transactions")) return new Response(JSON.stringify({ transactions: [], next_after_id: null }), { status: 200 });
    return new Response("{}", { status: 404 });
  });
  render(<App />);
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "cat@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
  const create = await screen.findByRole("button", { name: "Create database" });
  // The name field is filled in with the device name asynchronously; an empty name is not submitted.
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Database name").value).toBe("Test Mac"));
  await act(async () => fireEvent.click(create));
  await screen.findByRole("navigation");
  await nav("Import");
  const input = await findFileInput();
  const bytes = unknownMerchantBytes();
  const file = new File([bytes as BlobPart], "basic-amount.csv", { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
  await act(async () => fireEvent.change(input, { target: { files: [file] } }));
  // Every file is previewed first; nothing is saved until the person confirms.
  // Reading the file crosses real async boundaries (hashing, decoding). Wait for the preview outside act():
  // inside it React holds the result back until the callback ends, so the button could never appear.
  const confirm = await screen.findByRole("button", { name: "Import 9 transactions" }, { timeout: 8000 });
  await act(async () => fireEvent.click(confirm));
  await screen.findByText(/9 transactions imported/);

  await nav("Categories");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Manage Categories & Tags" })));
  await screen.findByRole("dialog", { name: "Manage categories & tags" });
  for (const [next, message] of [["not_configured", "AI categorization isn't connected on the BillieWeather server yet."], ["offline", "Can't reach BillieWeather. AI categorization needs an internet connection; nothing was changed."]] as const) {
    mode = next;
    const start = await screen.findByRole("button", { name: "Categorize with AI" });
    await act(async () => fireEvent.click(start));
    const send = await screen.findByRole("button", { name: "Send and categorize" });
    await act(async () => fireEvent.click(send));
    await screen.findByText(message);
  }
  expect(screen.getByText("2 transaction(s) are Uncategorized. AI can suggest a category for each; categories you chose are never changed.")).toBeTruthy();
}, 30_000); // the whole app: sign-in, a database, an import and several pages; 4-10 s when the full suite loads the machine

it("shows the category tree collapsed, saves expanding a category, and adds a subcategory", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/finance")) return new Response(JSON.stringify({ currency: null, version: "v0" }), { status: 200 });
    if (url.endsWith("/statements")) return new Response(JSON.stringify({ statements: [] }), { status: 200 });
    if (url.endsWith("/rules")) return new Response(JSON.stringify({ rules: [] }), { status: 200 });
    if (url.includes("/transactions")) return new Response(JSON.stringify({ transactions: [], next_after_id: null }), { status: 200 });
    return new Response("{}", { status: 404 });
  });
  render(<App />);
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "cat@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
  const create = await screen.findByRole("button", { name: "Create database" });
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Database name").value).toBe("Test Mac"));
  await act(async () => fireEvent.click(create));
  await screen.findByRole("navigation");
  await nav("Categories");
  const tree = await screen.findByRole("region", { name: "Category tree" });
  // Top-level categories only, subcategories collapsed.
  expect(within(tree).queryByText("Groceries")).toBeNull();
  const toggle = within(tree).getByRole("button", { name: "Show subcategories of Food & dining" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await act(async () => fireEvent.click(toggle));
  expect(within(tree).getByText("Groceries")).toBeTruthy();
  await waitFor(() => expect(within(tree).getByRole("button", { name: "Hide subcategories of Food & dining" }).getAttribute("aria-expanded")).toBe("true"));
  // Add a subcategory under Groceries.
  const groceries = within(tree).getByText("Groceries").closest("li")!;
  await act(async () => fireEvent.click(within(groceries).getByRole("button", { name: "Add subcategory" })));
  fireEvent.change(within(groceries).getByLabelText("New subcategory under Groceries"), { target: { value: "Organic" } });
  await act(async () => fireEvent.click(within(groceries).getByRole("button", { name: "Save" })));
  await waitFor(() => expect(within(tree).getByRole("button", { name: "Show subcategories of Groceries" })).toBeTruthy());
  // Add suggested categories: everything is there already.
  await act(async () => fireEvent.click(within(tree).getByRole("button", { name: "Add suggested categories" })));
  await waitFor(() => expect(within(tree).getByRole("status").textContent).toBe("You already have every suggested category."));
});
