// @vitest-environment jsdom
// My Reports: states, search, rename, duplicate, delete with confirmation, regenerate creates a NEW snapshot
// (existing snapshots never modified), Live vs Snapshot, re-export from a snapshot uses the stored result.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MyReports } from "../../src/reports/my/MyReports";
import { ReportsBackendError } from "../../src/reports/backend";
import { mockBackend } from "./mockBackend";
import { definition, result } from "./storeFixtures";

afterEach(cleanup);

async function seeded(integrations = {}) {
  const env = await mockBackend();
  const monthly = await env.store.saveReport({ kind: "report", status: "saved", title: "Monthly", origin: "manual", templateKey: null, definition: definition("Monthly") });
  await env.store.saveReport({ kind: "template", status: "saved", title: "Quarterly template", origin: "manual", templateKey: null, definition: definition("Quarterly template") });
  await env.store.saveReport({ kind: "report", status: "draft", title: "Draft idea", origin: "ai", templateKey: null, definition: definition("Draft idea") });
  const snap = await env.store.createSnapshot({ reportUuid: monthly.uuid, title: "Monthly", definition: monthly.definition, result: result() });
  const onOpenInBuilder = vi.fn();
  render(<MyReports backend={env.backend} onOpenInBuilder={onOpenInBuilder} integrations={integrations} />);
  await screen.findByText("Saved reports and templates");
  return { ...env, monthly, snap, onOpenInBuilder };
}

const savedList = () => within(screen.getByText("Saved reports and templates").closest("section")!).queryAllByRole("listitem");
const snapshotList = () => within(screen.getByText("Snapshots", { selector: "h2" }).closest("section")!).queryAllByRole("listitem");
const row = (title: string) => savedList().find((li) => li.querySelector("strong")?.textContent === title)!;

describe("My Reports", () => {
  it("shows loading, then empty states", async () => {
    const env = await mockBackend();
    render(<MyReports backend={env.backend} onOpenInBuilder={vi.fn()} />);
    expect(screen.getByText("Loading your reports…")).toBeTruthy();
    expect(await screen.findByText(/No saved reports yet/)).toBeTruthy();
    expect(screen.getByText(/No snapshots yet/)).toBeTruthy();
    expect(screen.getByText("Nothing exported yet.")).toBeTruthy();
  });

  it("shows an error state with retry", async () => {
    const env = await mockBackend();
    const list = vi.fn().mockRejectedValueOnce(new ReportsBackendError("network")).mockImplementation(env.store.listReports);
    render(<MyReports backend={{ ...env.backend, listReports: list }} onOpenInBuilder={vi.fn()} />);
    expect(await screen.findByText("Your reports could not be loaded.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/No saved reports yet/)).toBeTruthy();
  });

  it("lists reports, templates, drafts and snapshots, distinguishing Live from Snapshot", async () => {
    await seeded();
    expect(savedList()).toHaveLength(3);
    expect(within(row("Monthly")).getByText("Live report")).toBeTruthy();
    expect(within(row("Quarterly template")).getByText("Template")).toBeTruthy();
    expect(within(row("Draft idea")).getByText("Draft")).toBeTruthy();
    const [snapshot] = snapshotList();
    expect(within(snapshot).getByText("Snapshot")).toBeTruthy();
    expect(within(snapshot).getByText("reports-calc/1.0.0")).toBeTruthy();
    expect(within(snapshot).getByText("USD")).toBeTruthy();
  });

  it("searches and filters by kind", async () => {
    await seeded();
    fireEvent.change(screen.getByLabelText("Search my reports"), { target: { value: "quarter" } });
    expect(savedList().map((li) => li.querySelector("strong")!.textContent)).toEqual(["Quarterly template"]);
    fireEvent.change(screen.getByLabelText("Search my reports"), { target: { value: "zzz" } });
    expect(screen.getAllByText("Nothing matches your search.").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Search my reports"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "drafts" } });
    expect(savedList().map((li) => li.querySelector("strong")!.textContent)).toEqual(["Draft idea"]);
  });

  it("renames with the stored revision", async () => {
    const env = await seeded();
    fireEvent.click(within(row("Monthly")).getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("New title"), { target: { value: "Monthly household" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Renamed.");
    expect(await env.store.report(env.monthly.uuid)).toMatchObject({ title: "Monthly household", revision: 1 });
    expect(row("Monthly household")).toBeTruthy();
  });

  it("reports a rename conflict without overwriting", async () => {
    const env = await seeded();
    await env.store.saveReport({ ...env.monthly, title: "Elsewhere", revision: 0 });
    fireEvent.click(within(row("Monthly")).getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("New title"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/changed elsewhere\. Nothing was overwritten/)).toBeTruthy();
    expect((await env.store.report(env.monthly.uuid))!.title).toBe("Elsewhere");
  });

  it("duplicates as a new report", async () => {
    const env = await seeded();
    fireEvent.click(within(row("Monthly")).getByRole("button", { name: "Duplicate" }));
    await screen.findByText("Duplicated.");
    const copy = (await env.store.listReports()).find((r) => r.title === "Monthly (copy)")!;
    expect(copy.uuid).not.toBe(env.monthly.uuid);
    expect(copy.definition.blocks).toEqual(env.monthly.definition.blocks);
  });

  it("deletes only after confirmation", async () => {
    const env = await seeded();
    fireEvent.click(within(row("Draft idea")).getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Delete “Draft idea”? This cannot be undone.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(env.backend.deleteReport).not.toHaveBeenCalled();
    fireEvent.click(within(row("Draft idea")).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await screen.findByText("Deleted.");
    expect(savedList()).toHaveLength(2);
  });

  it("opens a saved report in the Builder with its uuid", async () => {
    const env = await seeded();
    fireEvent.click(within(row("Monthly")).getByRole("button", { name: "Open in Builder" }));
    expect(env.onOpenInBuilder).toHaveBeenCalledWith(expect.objectContaining({ title: "Monthly" }), env.monthly.uuid);
  });

  it("regenerates a live report as a NEW snapshot and never modifies the existing one", async () => {
    const fresh = { ...result(), generatedAt: "2026-12-03T09:00:00.000Z", factsDigest: "c".repeat(64) };
    const useReport = vi.fn(() => ({ result: fresh, loading: false, error: null }));
    const env = await seeded({ useReport });
    const before = await env.store.snapshot(env.snap.uuid);
    fireEvent.click(within(row("Monthly")).getByRole("button", { name: "Run now" }));
    const run = screen.getByRole("region", { name: "Live run of Monthly" });
    fireEvent.click(within(run).getByRole("button", { name: "Save as new snapshot" }));
    await screen.findByText("Saved as a new snapshot.");
    await waitFor(() => expect(snapshotList()).toHaveLength(2));
    const all = await env.store.listSnapshots();
    expect(all.map((s) => s.uuid)).toContain(env.snap.uuid);
    expect(await env.store.snapshot(env.snap.uuid)).toEqual(before);
    const added = all.find((s) => s.uuid !== env.snap.uuid)!;
    expect((await env.store.snapshot(added.uuid)).result).toEqual(fresh);
    expect(env.backend.signal).toHaveBeenCalledWith("report_generated", { reportUuid: env.monthly.uuid });
  });

  it("shows a snapshot's period, exchange rates and stored results, and re-exports its stored result without recomputing", async () => {
    const useReport = vi.fn(() => ({ result: null, loading: false, error: null }));
    const exportReport = vi.fn(async () => ({ bytes: new Uint8Array([7, 7]), filename: "monthly.pdf", mime: "application/pdf" }));
    const env = await seeded({ useReport, exportReport });
    const [snapshot] = snapshotList();
    fireEvent.click(within(snapshot).getByRole("button", { name: "View" }));
    expect(await within(snapshot).findByText("1 EUR = 1.08 USD on Nov 30, 2026 (ecb)")).toBeTruthy();
    expect(within(snapshot).getByText("$1,234.56")).toBeTruthy();

    fireEvent.click(within(snapshot).getByRole("button", { name: "Re-export" }));
    await screen.findByText("Exported.");
    expect(exportReport).toHaveBeenCalledWith(expect.objectContaining({ result: result(), format: "pdf" }));
    expect(useReport).not.toHaveBeenCalled();
    expect(env.backend.facts).not.toHaveBeenCalled();
    const [record] = await env.store.listExports();
    expect(record).toMatchObject({ snapshotUuid: env.snap.uuid, reportUuid: env.monthly.uuid, byteSize: 2, status: "completed" });
    const history = await screen.findByRole("table", { name: "Export history" });
    expect(within(history).getByText("monthly.pdf")).toBeTruthy();
    // The stored snapshot is untouched by the export.
    expect((await env.store.snapshot(env.snap.uuid)).result).toEqual(result());
  });

  it("re-exports a live report from a fresh run", async () => {
    const fresh = { ...result(), generatedAt: "2026-12-03T09:00:00.000Z" };
    // CSV is block/data-scoped only (registry/exports.json), so a whole report re-exports as XLSX here.
    const exportReport = vi.fn(async () => ({ bytes: new Uint8Array([1]), filename: "monthly.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    await seeded({ useReport: () => ({ result: fresh, loading: false, error: null }), exportReport });
    fireEvent.click(within(row("Monthly")).getByRole("button", { name: "Run now" }));
    const run = screen.getByRole("region", { name: "Live run of Monthly" });
    fireEvent.change(within(run).getByLabelText("Format"), { target: { value: "xlsx" } });
    fireEvent.click(within(run).getByRole("button", { name: "Re-export" }));
    await screen.findByText("Exported.");
    expect(exportReport).toHaveBeenCalledWith(expect.objectContaining({ result: fresh, format: "xlsx" }));
  });
});
