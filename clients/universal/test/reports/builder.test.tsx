// @vitest-environment jsdom
// Report Builder: templates and scratch, blocks (add, keyboard reorder, resize, edit, duplicate, delete),
// visualization compatibility, save with conflict handling, AI flow (mocked resolver and generateDefinition,
// no real AI), editable AI result, result reuse on visualization change, export.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { studio } from "@billie/reporting";
import { ReportBuilder } from "../../src/reports/builder/ReportBuilder";
import type { ReportsIntegrations } from "../../src/reports/builder/integrations";
import type { ReportsBackend, ResolveOutcome } from "../../src/reports/backend";
import { mockBackend } from "./mockBackend";
import { definition as fixtureDefinition, result as fixtureResult } from "./storeFixtures";

afterEach(cleanup);

const items = () => within(screen.getByRole("list", { name: "Report canvas" })).getAllByRole("listitem");
/** Visualization radio by registry id (faster than an accessible-name query over the whole picker). */
const radio = (container: HTMLElement, id: string) => container.querySelector<HTMLInputElement>(`input[type="radio"][value="${id}"]`)!;
const live = () => screen.getAllByRole("status").find((el) => el.getAttribute("aria-live") === "polite")!;

async function scratch(overrides = {}, integrations?: Partial<ReportsIntegrations>) {
  const env = await mockBackend(overrides);
  render(<ReportBuilder backend={env.backend} integrations={integrations} />);
  fireEvent.click(screen.getByRole("button", { name: "Start from scratch" }));
  return env;
}

function addBlock(type: string) {
  fireEvent.change(screen.getByLabelText("Block type"), { target: { value: type } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
}

describe("Report Builder — manual", () => {
  it("starts from scratch with an empty, titled definition", async () => {
    await scratch();
    expect(screen.getByText("This report has no blocks yet. Add one to begin.")).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Untitled report");
  });

  it("starts from a registry template and emits template_selected", async () => {
    const { backend } = await mockBackend();
    render(<ReportBuilder backend={backend} />);
    fireEvent.change(screen.getByLabelText("Template"), { target: { value: "spending_breakdown" } });
    fireEvent.click(screen.getByRole("button", { name: "Use template" }));
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Spending Breakdown");
    expect(items()).toHaveLength(studio.template("spending_breakdown")!.definition.blocks.length);
    expect(backend.signal).toHaveBeenCalledWith("template_selected", { templateId: "spending_breakdown" });
  });

  it("adds blocks, reorders them with the keyboard buttons and announces the move", async () => {
    const { backend } = await scratch();
    addBlock("heading");
    addBlock("text");
    addBlock("chart");
    expect(items().map((li) => li.getAttribute("aria-label"))).toEqual([
      "Heading, Position 1 of 3", "Text, Position 2 of 3", expect.stringMatching(/^Chart: Total spending, Position 3 of 3/),
    ]);
    const up = screen.getByRole("button", { name: "Move up: Chart: Total spending" });
    up.focus();
    fireEvent.click(up);
    expect(items()[1].getAttribute("aria-label")).toMatch(/^Chart: Total spending/);
    expect(live().textContent).toBe("Chart: Total spending moved to position 2 of 3.");
    expect((screen.getByRole("button", { name: "Move up: Heading" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Move down: Heading" }));
    expect(items()[0].getAttribute("aria-label")).toMatch(/^Chart: Total spending/);
    expect(backend.signal).toHaveBeenCalledWith("report_modified", expect.anything());
  });

  it("reorders by drag and drop", async () => {
    await scratch();
    addBlock("heading");
    addBlock("text");
    const [heading, text] = items();
    const data = { effectAllowed: "", setData: vi.fn(), getData: () => "" };
    fireEvent.dragStart(text, { dataTransfer: data });
    fireEvent.dragOver(heading, { dataTransfer: data });
    expect(heading.hasAttribute("data-drop")).toBe(true);
    fireEvent.drop(heading, { dataTransfer: data });
    expect(items()[0].getAttribute("aria-label")).toMatch(/^Text/);
  });

  it("resizes, edits, duplicates and deletes blocks", async () => {
    await scratch();
    addBlock("chart");
    const width = screen.getByRole("group", { name: "Width: Chart: Total spending" });
    fireEvent.click(within(width).getByRole("button", { name: "Half" }));
    expect(items()[0].getAttribute("data-width")).toBe("half");
    expect(live().textContent).toBe("Chart: Total spending width: Half.");

    const inspector = screen.getByRole("region", { name: "Block inspector" });
    fireEvent.change(within(inspector).getByLabelText("Block title"), { target: { value: "Where the money went" } });
    fireEvent.change(within(inspector).getByLabelText("Description or annotation"), { target: { value: "Top 10 categories" } });
    expect(items()[0].getAttribute("aria-label")).toMatch(/^Where the money went/);
    expect(within(items()[0]).getByText("Top 10 categories")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Duplicate: Where the money went" }));
    expect(items()).toHaveLength(2);
    expect(items()[1].getAttribute("data-width")).toBe("half");

    fireEvent.click(screen.getAllByRole("button", { name: "Delete: Where the money went" })[0]);
    expect(items()).toHaveLength(1);
    expect(live().textContent).toBe("Where the money went deleted.");

    addBlock("text");
    const textInspector = screen.getByRole("region", { name: "Block inspector" });
    fireEvent.change(within(textInspector).getByLabelText("Text"), { target: { value: "Notes for the accountant" } });
    expect(screen.getAllByText("Notes for the accountant").length).toBeGreaterThan(0);
  });

  it("disables incompatible visualizations with the reason and emits visualization_changed", async () => {
    const { backend } = await scratch();
    addBlock("chart");
    const inspector = screen.getByRole("region", { name: "Block inspector" });
    const line = radio(inspector, "line");
    expect(line.disabled).toBe(true);
    const reason = document.getElementById(line.getAttribute("aria-describedby")!)!;
    expect(reason.textContent).toBe("Unavailable: needs an ordered dimension such as date");
    const donut = radio(inspector, "donut");
    expect(donut.disabled).toBe(false);
    fireEvent.click(donut);
    expect(donut.checked).toBe(true);
    expect(backend.signal).toHaveBeenCalledWith("visualization_changed", { reportUuid: undefined, visualization: "donut" });
    // Grouping by month makes Line compatible.
    fireEvent.change(within(inspector).getByLabelText("Group by"), { target: { value: "date" } });
    expect((radio(inspector, "line")).disabled).toBe(false);
    // ...and the donut it had is now flagged on the block, blocking the save.
    expect(items()[0].hasAttribute("data-invalid")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    expect(await screen.findByText("Fix the problems marked in the report before saving.")).toBeTruthy();
  });

  it("reuses the computed result when only the visualization changes", async () => {
    const seen = new Set<unknown>();
    const useReport = vi.fn((_backend: unknown, definition: unknown) => { seen.add(definition); return { result: null, loading: false, error: null }; });
    await scratch({}, { useReport });
    addBlock("chart");
    const before = seen.size;
    const inspector = screen.getByRole("region", { name: "Block inspector" });
    fireEvent.click(radio(inspector, "donut"));
    fireEvent.click(radio(inspector, "treemap"));
    fireEvent.change(within(inspector).getByLabelText("Block title"), { target: { value: "Renamed" } });
    expect(seen.size).toBe(before);
    fireEvent.change(within(inspector).getByLabelText("Show top"), { target: { value: "5" } });
    expect(seen.size).toBe(before + 1);
  });
});

describe("Report Builder — save", () => {
  it("saves, then refuses a stale save as a conflict without overwriting, and offers a copy", async () => {
    const onSaved = vi.fn();
    const env = await mockBackend();
    render(<ReportBuilder backend={env.backend} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("button", { name: "Start from scratch" }));
    addBlock("heading");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Household" } });
    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    await screen.findByText("Saved.");
    const [first] = await env.store.listReports();
    expect(first).toMatchObject({ title: "Household", revision: 0, kind: "report" });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ uuid: first.uuid }));
    expect(env.backend.signal).toHaveBeenCalledWith("report_saved", expect.objectContaining({ reportUuid: first.uuid }));

    // Another device saves first.
    await env.store.saveReport({ ...first, title: "Changed elsewhere", definition: { ...first.definition, title: "Changed elsewhere" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    expect(await screen.findByText(/changed elsewhere since you opened it/)).toBeTruthy();
    expect((await env.store.report(first.uuid))!.title).toBe("Changed elsewhere");

    fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
    await screen.findByText("Saved.");
    const titles = (await env.store.listReports()).map((r) => r.title).sort();
    expect(titles).toEqual(["Changed elsewhere", "Mine"]);
  });

  it("saves a personal template as kind template", async () => {
    const env = await scratch();
    addBlock("metric");
    fireEvent.click(screen.getByRole("button", { name: "Save as template" }));
    await screen.findByText("Saved.");
    expect((await env.store.listReports())[0]).toMatchObject({ kind: "template", status: "saved" });
  });

  it("opens a saved report by uuid with its revision and saves over it", async () => {
    const env = await mockBackend();
    const saved = await env.store.saveReport({ kind: "report", status: "saved", title: "Monthly", origin: "manual", templateKey: null, definition: fixtureDefinition() });
    render(<ReportBuilder backend={env.backend} initialUuid={saved.uuid} />);
    await waitFor(() => expect(items()).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Monthly v2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    await screen.findByText("Saved.");
    expect(await env.store.report(saved.uuid)).toMatchObject({ title: "Monthly v2", revision: 1 });
  });
});

describe("Report Builder — Build with AI (mocked, no real AI)", () => {
  const aiDefinition = (): studio.ReportDefinition => ({
    schema: "billie-report/1", title: "Dining by month", period: { preset: "last_6_months" }, comparison: "none", currency: "base", filters: [],
    blocks: [{ id: "c1", type: "chart", query: { metrics: ["total_spending"], dimensions: [{ id: "date", granularity: "month" }] }, visualization: { type: "line" } }],
  });

  async function ai(resolve: ReportsIntegrations["resolve"], generateDefinition?: ReturnType<typeof vi.fn>) {
    const env = await mockBackend(generateDefinition ? { generateDefinition: generateDefinition as unknown as ReportsBackend["generateDefinition"] } : {});
    render(<ReportBuilder backend={env.backend} integrations={{ resolve }} />);
    fireEvent.click(screen.getByRole("button", { name: "Build with AI" }));
    fireEvent.change(screen.getByLabelText("Describe the report you want"), { target: { value: "dining by month" } });
    fireEvent.click(screen.getByRole("button", { name: "Build report" }));
    return env;
  }

  it("uses the deterministic resolver first and does not call Level 2 when it suffices", async () => {
    const resolve = vi.fn(async (): Promise<ResolveOutcome> => ({ level: 0, definition: studio.definitionFromTemplate("spending_breakdown"), explanation: { key: "matched_template", params: { id: "spending_breakdown" } }, matched: { kind: "system_template", id: "spending_breakdown" } }));
    const generateDefinition = vi.fn();
    const env = await ai(resolve, generateDefinition);
    expect(await screen.findByText("Level 0 — matched an existing template or command")).toBeTruthy();
    expect(screen.getByText("Why: matched template: spending_breakdown")).toBeTruthy();
    expect(generateDefinition).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledWith("dining by month", expect.objectContaining({ locale: "en", today: "2026-12-03" }));
    expect(env.backend.signal).toHaveBeenCalledWith("template_selected", { templateId: "spending_breakdown" });
  });

  it("falls back to Level 2 only when Level 0/1 is insufficient, and the result is fully editable", async () => {
    const resolve = vi.fn(async () => null);
    const generateDefinition = vi.fn(async () => ({ level: 2 as const, definition: aiDefinition(), explanation: { key: "generated" } }));
    const env = await ai(resolve, generateDefinition);
    expect(await screen.findByText("Level 2 — generated by Billie AI, then validated")).toBeTruthy();
    expect(generateDefinition).toHaveBeenCalledWith({ text: "dining by month", locale: "en", context: { templates: expect.arrayContaining(["spending_breakdown"]) } });
    expect(screen.getByText("Loaded into the Manual Builder. Everything is editable.")).toBeTruthy();
    // Loaded into the Manual Builder: edit title, block and visualization, then save.
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Dining (edited)" } });
    const inspector = screen.getByRole("region", { name: "Block inspector" });
    fireEvent.click(radio(inspector, "area"));
    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    await screen.findByText("Saved.");
    const [saved] = await env.store.listReports();
    expect(saved).toMatchObject({ title: "Dining (edited)", origin: "ai" });
    expect(saved.definition.blocks[0]).toMatchObject({ visualization: { type: "area" } });
  });

  it("explains Level 3 and never fakes a result", async () => {
    const resolve = vi.fn(async (): Promise<ResolveOutcome> => ({ level: 3, definition: null, explanation: { key: "unknown_metric", params: { metric: "carbon footprint" } } }));
    const env = await ai(resolve);
    expect(await screen.findByText("Level 3 — not supported yet")).toBeTruthy();
    expect(screen.getByText("Why: unknown metric: carbon footprint")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Report canvas" })).toBeNull();
    expect(env.backend.saveReport).not.toHaveBeenCalled();
  });

  it("refuses an invalid generated definition", async () => {
    const generateDefinition = vi.fn(async () => ({ level: 2 as const, definition: { ...aiDefinition(), blocks: [{ id: "c1", type: "chart", query: { metrics: ["total_spending"], dimensions: [{ id: "category" }] }, visualization: { type: "line" } }] } as studio.ReportDefinition, explanation: { key: "generated" } }));
    const env = await ai(undefined, generateDefinition);
    expect(await screen.findByText("The generated definition did not pass validation, so it was not used.")).toBeTruthy();
    expect(env.backend.signal).toHaveBeenCalledWith("report_rejected", expect.anything());
  });

  it("discarding an AI result restores the previous state and records report_rejected", async () => {
    const generateDefinition = vi.fn(async () => ({ level: 2 as const, definition: aiDefinition(), explanation: { key: "generated" } }));
    const env = await ai(undefined, generateDefinition);
    await screen.findByText("Level 2 — generated by Billie AI, then validated");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByRole("button", { name: "Start from scratch" })).toBeTruthy();
    expect(env.backend.signal).toHaveBeenCalledWith("report_rejected", { templateId: undefined });
  });

  it("a BillieCommand deep link's initialRequest runs Build with AI on mount, with no click needed", async () => {
    const resolve = vi.fn(async (): Promise<ResolveOutcome> => ({ level: 0, definition: studio.definitionFromTemplate("spending_breakdown"), explanation: { key: "matched_template", params: { id: "spending_breakdown" } }, matched: { kind: "system_template", id: "spending_breakdown" } }));
    const generateDefinition = vi.fn();
    const env = await mockBackend({ generateDefinition });
    render(<ReportBuilder backend={env.backend} initialRequest="dining by month" integrations={{ resolve }} />);
    expect(await screen.findByText("Level 0 — matched an existing template or command")).toBeTruthy();
    expect(resolve).toHaveBeenCalledWith("dining by month", expect.objectContaining({ locale: "en", today: "2026-12-03" }));
    expect(generateDefinition).not.toHaveBeenCalled();
  });

  it("a deep-linked request runs only once even if the Builder re-renders", async () => {
    const resolve = vi.fn(async (): Promise<ResolveOutcome> => ({ level: 0, definition: studio.definitionFromTemplate("spending_breakdown"), explanation: { key: "matched_template", params: { id: "spending_breakdown" } }, matched: { kind: "system_template", id: "spending_breakdown" } }));
    const env = await mockBackend({});
    const { rerender } = render(<ReportBuilder backend={env.backend} initialRequest="dining by month" integrations={{ resolve }} />);
    await screen.findByText("Level 0 — matched an existing template or command");
    rerender(<ReportBuilder backend={env.backend} initialRequest="dining by month" integrations={{ resolve }} />);
    expect(resolve).toHaveBeenCalledTimes(1);
  });
});

describe("Report Builder — Build with AI as a refinement of the already-loaded report (studio.refine, no mock)", () => {
  it("refines the loaded report in place, deterministically, and keeps it bound to the saved report (no resolve/generateDefinition call)", async () => {
    const resolve = vi.fn();
    const generateDefinition = vi.fn();
    const env = await mockBackend({ generateDefinition: generateDefinition as unknown as ReportsBackend["generateDefinition"] });
    const saved = await env.store.saveReport({ kind: "report", status: "saved", title: "Spending", origin: "manual", templateKey: null, definition: studio.definitionFromTemplate("spending_breakdown") });
    render(<ReportBuilder backend={env.backend} initialUuid={saved.uuid} integrations={{ resolve }} />);
    await waitFor(() => expect(items().length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "Build with AI" }));
    fireEvent.change(screen.getByLabelText("Describe the report you want"), { target: { value: "only last quarter" } });
    fireEvent.click(screen.getByRole("button", { name: "Build report" }));

    expect(await screen.findByText("Level 1 — composed from registered metrics and dimensions")).toBeTruthy();
    expect(resolve).not.toHaveBeenCalled(); // refine() alone was enough
    expect(generateDefinition).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    await screen.findByText("Saved.");
    const all = await env.store.listReports();
    expect(all).toHaveLength(1); // still the SAME saved report, not forked into a new draft
    expect(all[0]).toMatchObject({ uuid: saved.uuid, revision: 1 });
    expect(all[0].definition.period).not.toEqual(studio.definitionFromTemplate("spending_breakdown").period); // the period actually changed
    expect(all[0].definition.period).toMatchObject({ preset: "custom" });
  });

  it("discarding a refinement restores exactly what was there before, still bound to the saved report", async () => {
    const env = await mockBackend();
    const saved = await env.store.saveReport({ kind: "report", status: "saved", title: "Spending", origin: "manual", templateKey: null, definition: studio.definitionFromTemplate("spending_breakdown") });
    render(<ReportBuilder backend={env.backend} initialUuid={saved.uuid} />);
    await waitFor(() => expect(items().length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "Build with AI" }));
    fireEvent.change(screen.getByLabelText("Describe the report you want"), { target: { value: "only last quarter" } });
    fireEvent.click(screen.getByRole("button", { name: "Build report" }));
    await screen.findByText("Level 1 — composed from registered metrics and dimensions");

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    await screen.findByText("Saved.");
    const all = await env.store.listReports();
    expect(all).toHaveLength(1); // discarding never forked a second report either
    expect(all[0].definition.period).toEqual(studio.definitionFromTemplate("spending_breakdown").period); // back to the original period
  });

  it("falls through to Level 2 when refine() does not understand the text as a modification of the loaded report", async () => {
    const resolve = vi.fn(async () => null);
    const generated: studio.ReportDefinition = { schema: "billie-report/1", title: "Dining by month", period: { preset: "last_6_months" }, comparison: "none", currency: "base", filters: [],
      blocks: [{ id: "c1", type: "chart", query: { metrics: ["total_spending"], dimensions: [{ id: "date", granularity: "month" }] }, visualization: { type: "line" } }] };
    const generateDefinition = vi.fn(async () => ({ level: 2 as const, definition: generated, explanation: { key: "generated" } }));
    const env = await mockBackend({ generateDefinition: generateDefinition as unknown as ReportsBackend["generateDefinition"] });
    render(<ReportBuilder backend={env.backend} integrations={{ resolve }} />);
    fireEvent.click(screen.getByRole("button", { name: "Start from scratch" }));
    addBlock("heading"); // a loaded (if blank) definition exists now, so refine() is tried first

    fireEvent.click(screen.getByRole("button", { name: "Build with AI" }));
    fireEvent.change(screen.getByLabelText("Describe the report you want"), { target: { value: "xyzzy quux plugh" } });
    fireEvent.click(screen.getByRole("button", { name: "Build report" }));

    expect(await screen.findByText("Level 2 — generated by Billie AI, then validated")).toBeTruthy();
    expect(generateDefinition).toHaveBeenCalledWith({ text: "xyzzy quux plugh", locale: "en", context: { templates: expect.arrayContaining(["spending_breakdown"]) } });
    // A fresh AI result (not a refinement) replaces the draft outright: no longer bound to anything "saved".
    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    await screen.findByText("Saved.");
    expect(await env.store.listReports()).toHaveLength(1);
  });
});

describe("Report Builder — preview and export", () => {
  it("switches to print preview with the shared ReportView and exports the report", async () => {
    const ReportView = vi.fn(({ mode, definition }: { mode: string; definition: studio.ReportDefinition }) => <div data-testid="view">{mode}:{definition.title}</div>);
    const exportReport = vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), filename: "untitled.pdf", mime: "application/pdf" }));
    const useReport = () => ({ result: fixtureResult(), loading: false, error: null });
    const env = await scratch({}, { ReportView, exportReport, useReport });
    fireEvent.click(screen.getByRole("button", { name: "Print preview" }));
    expect(screen.getByTestId("view").textContent).toBe("print:Untitled report");
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await screen.findByText("Exported.");
    expect(exportReport).toHaveBeenCalledWith(expect.objectContaining({ format: "pdf", result: fixtureResult() }));
    expect(env.backend.saveFile).toHaveBeenCalledWith("untitled.pdf", new Uint8Array([1, 2, 3]), "application/pdf");
    const [record] = await env.store.listExports();
    expect(record).toMatchObject({ format: "pdf", scope: "report", byteSize: 3, status: "completed" });
    expect(env.backend.signal).toHaveBeenCalledWith("report_exported", { reportUuid: undefined, format: "pdf" });
  });

  it("exports one block and says so when export is unavailable", async () => {
    const exportBlock = vi.fn(async () => ({ bytes: new Uint8Array([9]), filename: "chart.png", mime: "image/png" }));
    const useReport = () => ({ result: fixtureResult(), loading: false, error: null });
    const env = await scratch({}, { exportBlock, useReport });
    addBlock("chart");
    const inspector = screen.getByRole("region", { name: "Block inspector" });
    fireEvent.change(within(inspector).getByLabelText("Format"), { target: { value: "png" } });
    fireEvent.click(within(inspector).getByRole("button", { name: "Export block" }));
    await screen.findByText("Exported.");
    expect(exportBlock).toHaveBeenCalledWith(expect.objectContaining({ blockId: "chart-1", format: "png" }));
    expect((await env.store.listExports())[0]).toMatchObject({ scope: "block", format: "png" });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(await screen.findByText("Export is not available here yet.")).toBeTruthy();
  });

  it("adds a chart from the Visual Explorer", async () => {
    await scratch();
    const explorer = screen.getByText("Visual Explorer").closest("details")!;
    explorer.open = true; // jsdom does not toggle <details> on a summary click
    fireEvent(explorer, new Event("toggle"));
    fireEvent.change(within(explorer).getByLabelText("Group by"), { target: { value: "date" } });
    fireEvent.click(radio(explorer, "line"));
    fireEvent.click(within(explorer).getByRole("button", { name: "Add to report" }));
    expect(items()).toHaveLength(1);
    const inspector = screen.getByRole("region", { name: "Block inspector" });
    expect((radio(inspector, "line")).checked).toBe(true);
  });
});
