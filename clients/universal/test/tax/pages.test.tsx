// @vitest-environment jsdom
// Native Tax pages (src/pages/tax/*): online rendering from the server snapshot, the per-account offline cache
// with "last updated", disabled writes and Billie offline, local what-if calculation, confirmation of
// consequential facts, transaction classification, conflicts, Billie's editable proposals, and the
// coming-soon pages. The server is mocked (no network); the cache uses a synthetic sql.js database.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Database } from "sql.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fixture from "./fixtures/snapshot.json";
import { newStore } from "../helpers";
import { I18nProvider, LOCALES } from "../../src/i18n";
import messages from "../../src/i18n/tax.json";
import { sqljsDriver } from "../../src/services/sqljsDriver";
import { TaxCache } from "../../src/services/tax/cache";
import { parseSnapshot, type TaxSnapshot } from "../../src/services/tax/snapshot";
import { TaxComingSoon } from "../../src/pages/tax/TaxComingSoon";
import { TaxOverview } from "../../src/pages/tax/TaxOverview";
import { TaxPlanning } from "../../src/pages/tax/TaxPlanning";
import { TaxPreparation } from "../../src/pages/tax/TaxPreparation";
import { TaxProfile } from "../../src/pages/tax/TaxProfile";

const env = vi.hoisted(() => ({ offline: false, token: "synthetic-token" as string | null, sql: null as unknown, owner: "owner-a" }));
vi.mock("../../src/hooks/useAccount", () => ({ useAccount: () => ({ offline: env.offline, getToken: () => env.token }) }));
vi.mock("../../src/hooks/useFinance", () => ({ useFinance: () => ({ store: env.sql ? { sql: env.sql } : null, ownerKey: env.owner }) }));

const snapshot = parseSnapshot(fixture) as TaxSnapshot;
let db: Database;
type Call = { method: string; path: string; body: Record<string, unknown> | undefined };
let calls: Call[] = [];
let handler: (call: Call) => [number, unknown] = () => [200, fixture];

beforeEach(async () => {
  ({ db } = await newStore());
  env.sql = sqljsDriver(db);
  env.offline = false;
  env.token = "synthetic-token";
  calls = [];
  handler = () => [200, fixture];
  localStorage.setItem("billie.locale", "en");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const call = { method: init?.method ?? "GET", path: url.pathname.replace("/api/client/v1/tax", "") || "/", body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const [status, body] = handler(call);
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); db.close(); });

const ui = (node: React.ReactNode) => render(<I18nProvider initial="en">{node}</I18nProvider>);
// Testing Library normalizes page text (a no-break space becomes a space); do the same to the expected text.
const usd = (value: number) => new Intl.NumberFormat("en", { style: "currency", currency: "USD", currencyDisplay: "code" }).format(value).replace(/\s/g, " ");

it("Tax Overview renders the server snapshot: estimate (never official), readiness, Billie's internet notice, disclaimer; and caches it", async () => {
  ui(<TaxOverview />);
  expect((await screen.findAllByText(usd(11285.06))).length).toBeGreaterThan(0);
  expect(screen.getByRole("heading", { name: "Tax Overview" })).toBeTruthy();
  expect(screen.getAllByText(/An estimate, not an official tax liability\./).length).toBeGreaterThan(0);
  expect(document.getElementById("tax-assessment-status")!.textContent).toContain("Estimate");
  expect(document.getElementById("tax-billie-internet")!.textContent).toBe(messages.en.app.billieInternet);
  expect(document.getElementById("tax-disclaimer")!.textContent).toMatch(/not tax, legal or accounting advice/);
  expect(calls[0]).toMatchObject({ method: "GET", path: "/" });
  await waitFor(async () => expect((await new TaxCache(sqljsDriver(db), "owner-a").load(2026))?.snapshot.revision).toBe(snapshot.revision));
  fireEvent.click(screen.getByRole("tab", { name: "Obligations" }));
  expect(screen.getByText("Estimated tax payment 1 of 4")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Payments" }));
  expect(screen.getByText("No tax payments recorded for this year.")).toBeTruthy();
});

it("offline: shows the cached snapshot with its last-updated time, keeps local calculation, and disables writes and Billie", async () => {
  await new TaxCache(sqljsDriver(db), "owner-a").save(snapshot, "2026-06-15T15:00:00.000Z");
  env.offline = true;
  ui(<TaxPlanning />);
  const banner = await screen.findByText(/You're offline\./);
  expect(banner.textContent).toContain(new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date("2026-06-15T15:00:00.000Z")));
  expect(calls).toHaveLength(0);
  expect(screen.getAllByText(usd(11285.06)).length).toBeGreaterThan(0);
  // The what-if calculator runs on the device.
  fireEvent.change(document.getElementById("tax-whatif-wages")!, { target: { value: "70000" } });
  const result = within(document.getElementById("tax-whatif-result")!);
  expect(result.queryByText(usd(11285.06))).toBeNull();
  expect(result.getByText(/^\+USD/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Ask Billie" }) as HTMLButtonElement).disabled).toBe(true);
  expect((document.getElementById("tax-billie-text") as HTMLTextAreaElement).disabled).toBe(true);
  expect(screen.getAllByText("Billie is not available offline.").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("tab", { name: "Scenarios" }));
  expect((screen.getByRole("button", { name: "Compare" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(true);
});

it("offline without a cached year says so instead of showing anything made up", async () => {
  env.offline = true;
  ui(<TaxOverview />);
  expect(await screen.findByText(messages.en.app.offlineNoCache)).toBeTruthy();
  expect(screen.queryByText(/USD/)).toBeNull();
});

it("another account's cache on the same database is never shown", async () => {
  await new TaxCache(sqljsDriver(db), "owner-b").save(snapshot, "2026-06-15T15:00:00.000Z");
  env.offline = true;
  ui(<TaxOverview />);
  expect(await screen.findByText(messages.en.app.offlineNoCache)).toBeTruthy();
});

it("Tax Profile asks before saving a consequential fact and sends the confirmation", async () => {
  ui(<TaxProfile />);
  const select = await screen.findByLabelText(/^Filing status/) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "head_of_household" } });
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("Filing status");
  expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
  expect(calls.find((call) => call.method === "PATCH")).toEqual({ method: "PATCH", path: "/facts",
    body: { year: 2026, subject: "tx_primary", locale: "en", revision: snapshot.revision, facts: { "filing.status": "head_of_household" }, unknown: [], confirmed: true } });
  expect(await screen.findByText("Saved.")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "History" }));
  expect(screen.getByText("Profile edited")).toBeTruthy();
});

it("Tax Preparation classifies a transaction needing review; a stale revision reloads instead of overwriting", async () => {
  ui(<TaxPreparation />);
  expect(await screen.findByText("2 transactions need a tax decision.")).toBeTruthy();
  const select = screen.getByLabelText("Tax treatment: OFFICE SUPPLIES") as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "mixed_use" } });
  fireEvent.change(screen.getByLabelText("Business share: OFFICE SUPPLIES"), { target: { value: "40" } });
  handler = (call) => call.method === "PATCH" ? [409, { error: "conflict" }] : [200, fixture];
  fireEvent.click(within(select.closest("tr")!).getByRole("button", { name: "Save" }));
  expect(await screen.findByText(messages.en.app.conflictReloaded)).toBeTruthy();
  const patch = calls.find((call) => call.method === "PATCH")!;
  expect(patch).toMatchObject({ path: "/mappings", body: { revision: snapshot.revision, transaction_ids: [snapshot.review.transactions[0].id], tax_class: "mixed_use", business_pct: 40 } });
  expect(calls.filter((call) => call.method === "GET")).toHaveLength(2);
  fireEvent.click(screen.getByRole("tab", { name: "Deductions & Credits" }));
  expect(screen.getByText(/The estimate uses the standard deduction of/)).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Review & Export" }));
  expect(screen.getByText(/% ready/)).toBeTruthy();
});

it("Billie: AI only with the per-question consent; the person edits and deselects proposal items before confirming", async () => {
  const proposal = { kind: "proposal", proposal: { id: "tp_9", action: "profile.update", summary: "Update your profile", revision: snapshot.revision, items: [
    { ref: "f1", label: "Filing status", field: "filing.status", type: "enum", options: [{ value: "single", label: "Single" }, { value: "head_of_household", label: "Head of household" }], value: "head_of_household", before: "single", selected: true, consequential: true },
    { ref: "f2", label: "Number of dependents", field: "household.dependents", type: "decimal", value: "2", before: null, selected: true },
  ] } };
  handler = (call) => call.path === "/assistant" ? [200, proposal] : call.path.endsWith("/confirm") ? [200, { kind: "applied", summary: "1 fact updated", revision: snapshot.revision + 1 }] : [200, fixture];
  ui(<TaxOverview />);
  await screen.findAllByText(usd(11285.06));
  fireEvent.change(document.getElementById("tax-billie-text")!, { target: { value: "I am head of household with two kids" } });
  fireEvent.click(document.getElementById("tax-billie-consent")!);
  fireEvent.click(screen.getByRole("button", { name: "Ask Billie" }));
  const box = within(await screen.findByText("Update your profile").then((node) => node.closest("#tax-billie-proposal") as HTMLElement));
  expect(calls.find((call) => call.path === "/assistant")!.body).toEqual({ text: "I am head of household with two kids", year: 2026, subject: "tx_primary", locale: "en", ai_consent: true });
  expect((document.getElementById("tax-billie-consent") as HTMLInputElement).checked).toBe(false);
  expect(box.getByText("Now: Single")).toBeTruthy();
  fireEvent.change(box.getByLabelText("Filing status"), { target: { value: "single" } });
  fireEvent.click(box.getByLabelText("Include: Number of dependents"));
  fireEvent.click(box.getByRole("button", { name: "Confirm selected" }));
  expect(await screen.findByText("Done: 1 fact updated")).toBeTruthy();
  expect(calls.find((call) => call.path.endsWith("/confirm"))).toEqual({ method: "POST", path: "/assistant/tp_9/confirm",
    body: { revision: snapshot.revision, items: [{ ref: "f1", value: "single", selected: true }, { ref: "f2", value: "2", selected: false }] } });
  expect(calls.filter((call) => call.method === "GET")).toHaveLength(2);
});

it("Billie shows answers with sources and explains refusals", async () => {
  handler = (call) => call.path === "/assistant" ? [200, { kind: "answer", answer: { text: "Your estimate is 11,285.06 USD.", lines: [{ label: "Income tax", value: "8,459.06" }], missing: [], sources: [{ title: "IRS", url: "https://www.irs.gov" }], status: "estimate", disclaimer: "Estimate only." } }] : [200, fixture];
  ui(<TaxOverview />);
  await screen.findAllByText(usd(11285.06));
  fireEvent.change(document.getElementById("tax-billie-text")!, { target: { value: "How much do I owe?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask Billie" }));
  expect(await screen.findByText("Your estimate is 11,285.06 USD.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "IRS" }).getAttribute("href")).toBe("https://www.irs.gov");
  expect(calls.find((call) => call.path === "/assistant")!.body).toMatchObject({ ai_consent: false });
  handler = (call) => call.path === "/assistant" ? [403, { error: "ai_not_allowed" }] : [200, fixture];
  fireEvent.click(screen.getByRole("button", { name: "Ask Billie" }));
  expect(await screen.findByText(messages.en.app.billieAiNotAllowed)).toBeTruthy();
});

it("Tax Advisor and Tax Filing are coming-soon pages only: no forms, inputs or actions", () => {
  for (const module of ["tax_advisor", "tax_filing"] as const) {
    const { container, unmount } = ui(<TaxComingSoon module={module} />);
    expect(screen.getByText("Coming soon")).toBeTruthy();
    expect(container.querySelectorAll("form, input, select, textarea, button")).toHaveLength(0);
    unmount();
  }
  expect(calls).toHaveLength(0);
});

it("every Tax string exists in all six languages with the same placeholders, and the app strings are translated", () => {
  const flatten = (node: unknown, prefix = ""): Record<string, string> => typeof node === "string" ? { [prefix]: node }
    : Array.isArray(node) ? Object.assign({}, ...node.map((item, index) => flatten(item, `${prefix}[${index}]`)))
    : Object.assign({}, ...Object.entries(node as Record<string, unknown>).map(([key, value]) => flatten(value, prefix ? `${prefix}.${key}` : key)));
  const english = flatten(messages.en);
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const locale of LOCALES) {
    const strings = flatten(messages[locale]);
    expect(Object.keys(strings).sort(), locale).toEqual(Object.keys(english).sort());
    for (const [key, text] of Object.entries(strings)) {
      expect(text.trim(), `${locale} ${key}`).not.toBe("");
      expect(placeholders(text), `${locale} ${key}`).toEqual(placeholders(english[key]));
      if (locale !== "en" && key.startsWith("app.") && !["app.refresh"].includes(key)) expect(text, `${locale} ${key}`).not.toBe(english[key]);
    }
  }
});

it("localizes the page chrome (Simplified Chinese)", async () => {
  render(<I18nProvider initial="zh-CN"><TaxComingSoon module="tax_filing" /></I18nProvider>);
  expect(screen.getByText(messages["zh-CN"].comingSoon.filing.title)).toBeTruthy();
});
