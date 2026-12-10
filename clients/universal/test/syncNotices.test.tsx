// @vitest-environment jsdom
// The website-download report is shown: rows that could not be stored, and one-time changes to device work.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { I18nProvider, type Locale } from "../src/i18n";
import { syncNoticesCopy } from "../src/i18n/syncNotices";
import { WEB_SYNC_REPORT_KEY, readReport, type WebSyncIssue, type WebSyncReport } from "../src/services/webSyncApply";
import { newStore } from "./helpers";
import type { FinanceStore } from "../src/services/store";

const state: { store: FinanceStore; sync: { status: string } } = { store: undefined as never, sync: { status: "idle" } };
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => state }));
const { SyncNotices } = await import("../src/components/SyncNotices");

afterEach(cleanup);

async function put(report: Partial<WebSyncReport>) {
  const { store } = await newStore();
  const full: WebSyncReport = { at: "2026-12-10T00:00:00Z", current: [], events: [], currentTotal: 0, ...report };
  await store.sql.execute("INSERT INTO settings (key, value) VALUES (?, ?)", [WEB_SYNC_REPORT_KEY, JSON.stringify(full)]);
  state.store = store;
  return store;
}
const issue = (code: WebSyncIssue["code"], detail?: string): WebSyncIssue => ({ code, detail });
const view = (locale: Locale = "en") => render(<I18nProvider initial={locale}><SyncNotices /></I18nProvider>);

it("renders nothing for an empty report", async () => {
  await put({});
  const { container } = view();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(container.textContent).toBe("");
  expect(screen.queryByRole("status")).toBeNull();
});

it("says how many rows could not be stored, using the exact total", async () => {
  await put({ current: [issue("row_invalid", "date"), issue("row_refused")], currentTotal: 3 });
  view();
  expect(await screen.findByText("3 rows from the website could not be stored on this device and will be retried.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

it("renders each kind of change with its count", async () => {
  await put({
    current: [issue("dimension_name_conflict", "tag: Trip")], currentTotal: 1,
    events: [issue("refund_link_removed"), issue("transfer_unpaired"), issue("kept_in_trash", "Coffee"), issue("kept_in_trash", "Lunch"), issue("dimension_kept", "tag: Old")],
  });
  view();
  const note = await screen.findByRole("status");
  const text = note.textContent ?? "";
  expect(text).toContain("A refund link was removed because the website changed the expense.");
  expect(text).toContain("An entry is no longer part of a transfer because the website deleted the other side.");
  expect(text).toContain("2 entries you had changed were deleted on the website and are in the trash.");
  expect(text).toContain("A merchant, project or tag deleted on the website is still used here and was kept.");
  expect(text).toContain("A website name clashes with a name on this device and was not applied.");
  expect(text).not.toContain("could not be stored");
  expect(note.querySelectorAll("details li").length).toBe(3);
});

it("lists at most ten details", async () => {
  await put({ events: Array.from({ length: 14 }, (_, i) => issue("kept_in_trash", `Entry ${i}`)) });
  view();
  await screen.findByRole("status");
  expect(document.querySelectorAll("details li").length).toBe(10);
});

it("Dismiss clears the events and keeps the current issues", async () => {
  const store = await put({ current: [issue("row_not_applied")], currentTotal: 1, events: [issue("kept_in_trash", "Coffee")] });
  view();
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull());
  expect(screen.getByRole("status").textContent).toContain("1 row from the website could not be stored");
  expect(screen.getByRole("status").textContent).not.toContain("trash");
  const report = await readReport(store.sql);
  expect(report.events).toEqual([]);
  expect(report.currentTotal).toBe(1);
});

it("renders in another language", async () => {
  await put({ events: [issue("kept_in_trash", "Coffee")] });
  view("es");
  expect(await screen.findByText("1 movimiento que habías cambiado se eliminó en el sitio web y está en la papelera.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Descartar" })).toBeTruthy();
});

it("every language has every sentence with its count and both forms", () => {
  for (const [locale, copy] of Object.entries(syncNoticesCopy)) {
    for (const key of ["rows", "refund", "unpaired", "trash", "kept", "clash"] as const) {
      expect(copy[key].other, `${locale}.${key}`).toContain("{count}");
      expect(copy[key].one.length, `${locale}.${key}`).toBeGreaterThan(0);
    }
    expect(copy.dismiss && copy.details && copy.label, locale).toBeTruthy();
  }
});
