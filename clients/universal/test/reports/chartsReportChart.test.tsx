// @vitest-environment jsdom
// <ReportChart> in jsdom with a mocked ECharts instance: init/setOption/dispose lifecycle, aria summary,
// data-table toggle, drill-down by click and keyboard, refusal, table/pivot/KPI rendering, no refetch on type switch.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { studio } from "@billie/reporting";
import { kpis, spendingByCategory, spendingByCategoryAndAccount, surplusByMonth } from "./chartsFixtures";

const mocked = vi.hoisted(() => {
  const instances: Array<{ setOption: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; handlers: Record<string, (p: unknown) => void> }> = [];
  const init = vi.fn((_el: unknown, _theme: unknown, opts: { renderer: string }) => {
    const instance = { setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(), handlers: {} as Record<string, (p: unknown) => void>, opts, on: vi.fn() };
    instance.on = vi.fn((name: string, handler: (p: unknown) => void) => { instance.handlers[name] = handler; });
    instances.push(instance);
    return instance;
  });
  return { instances, init };
});

vi.mock("../../src/reports/charts/echarts", () => ({ ensureEcharts: () => ({ init: mocked.init }) }));

import { ReportChart } from "../../src/reports/charts";

const base = { currency: "USD", exponent: 2, locale: "en-US" };

afterEach(() => {
  cleanup();
  mocked.instances.length = 0;
  mocked.init.mockClear();
  document.documentElement.removeAttribute("data-theme");
});

describe("ReportChart", () => {
  it("shows a stable-size skeleton, then inits ECharts with the SVG renderer and sets the option", async () => {
    render(<ReportChart spec={{ type: "bar" }} query={spendingByCategory.query} dataset={spendingByCategory.dataset} {...base} title="Spending" height={280} />);
    const img = screen.getByRole("img");
    expect(img.parentElement?.style.height).toBe("280px");
    await waitFor(() => expect(mocked.instances[0]?.setOption).toHaveBeenCalled());
    expect(mocked.init.mock.calls[0][2]).toMatchObject({ renderer: "svg" });
    expect(screen.queryByTestId("rc-skeleton")).toBeNull();
    expect(img.getAttribute("aria-label")).toMatch(/^Spending\. Bar chart of Total spending by Category, 6 items/);
    expect(img.getAttribute("tabindex")).toBe("0");
    const [option, settings] = mocked.instances[0].setOption.mock.calls[0];
    expect(settings).toMatchObject({ notMerge: true });
    expect(option.series[0].type).toBe("bar");
  });

  it("toggles an accessible data table with a visible button; rows drill down by keyboard", async () => {
    const onDrill = vi.fn();
    render(<ReportChart spec={{ type: "bar" }} query={spendingByCategory.query} dataset={spendingByCategory.dataset} {...base} title="Spending" onDrill={onDrill} />);
    const button = screen.getByRole("button", { name: "Show data table" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.textContent).toBe("Hide data table");
    const table = screen.getByRole("table");
    expect(button.getAttribute("aria-controls")).toBe(table.id);
    expect(table.querySelector("caption")?.textContent).toBe("Spending");
    expect([...table.querySelectorAll("thead th")].map((th) => th.getAttribute("scope"))).toEqual(["col", "col"]);
    expect(table.querySelector("tbody th")?.getAttribute("scope")).toBe("row");
    const amount = table.querySelector("tbody tr td.rc-num");
    expect(amount?.textContent).toBe("$420.00");
    expect(table.querySelector("tfoot")?.textContent).toContain("$2,217.50");
    const housing = table.querySelectorAll("tbody tr")[1] as HTMLElement;
    expect(housing.tabIndex).toBe(0);
    fireEvent.keyDown(housing, { key: "Enter" });
    expect(onDrill).toHaveBeenCalledWith(1);
  });

  it("drills down when a mark is clicked", async () => {
    const onDrill = vi.fn();
    render(<ReportChart spec={{ type: "bar" }} query={spendingByCategory.query} dataset={spendingByCategory.dataset} {...base} onDrill={onDrill} />);
    await waitFor(() => expect(mocked.instances[0]?.handlers.click).toBeDefined());
    act(() => mocked.instances[0].handlers.click({ data: { rows: [3] } }));
    expect(onDrill).toHaveBeenCalledWith(3);
    act(() => mocked.instances[0].handlers.click({ data: { rows: [2, 3] } })); // Other: several rows, no single drill target
    expect(onDrill).toHaveBeenCalledTimes(1);
  });

  it("switching type rebuilds the option from the same dataset without re-initializing; disposes on unmount", async () => {
    const dataset = surplusByMonth.dataset;
    const { rerender, unmount } = render(<ReportChart spec={{ type: "line" }} query={surplusByMonth.query} dataset={dataset} {...base} />);
    await waitFor(() => expect(mocked.instances[0]?.setOption).toHaveBeenCalledTimes(1));
    rerender(<ReportChart spec={{ type: "waterfall" }} query={surplusByMonth.query} dataset={dataset} {...base} />);
    await waitFor(() => expect(mocked.instances[0].setOption).toHaveBeenCalledTimes(2));
    expect(mocked.init).toHaveBeenCalledTimes(1);
    expect(mocked.instances[0].setOption.mock.calls[1][0].series).toHaveLength(4);
    unmount();
    expect(mocked.instances[0].dispose).toHaveBeenCalled();
  });

  it("follows the document theme", async () => {
    document.documentElement.setAttribute("data-theme", "dark");
    render(<ReportChart spec={{ type: "bar_grouped" }} query={surplusByMonth.query} dataset={surplusByMonth.dataset} {...base} />);
    await waitFor(() => expect(mocked.instances[0]?.setOption).toHaveBeenCalled());
    expect(mocked.instances[0].setOption.mock.calls.at(-1)![0].tooltip.backgroundColor).toBe("#2D3035");
  });

  it("explains a refusal instead of drawing a misleading chart, and still offers the data", () => {
    const { container } = render(<ReportChart spec={{ type: "line" }} query={spendingByCategory.query} dataset={spendingByCategory.dataset} {...base} />);
    const note = screen.getByRole("note");
    expect(note.getAttribute("data-refusal")).toContain("needs_ordered_dimension");
    expect(note.textContent).toMatch(/cannot show this data/);
    expect(container.querySelector("table")).not.toBeNull();
    expect(mocked.init).not.toHaveBeenCalled();
  });

  it("renders table and pivot visualizations as real tables", () => {
    const { rerender } = render(<ReportChart spec={{ type: "table" }} query={spendingByCategory.query} dataset={spendingByCategory.dataset} {...base} title="All" />);
    expect(screen.getByRole("table").querySelector("caption")?.textContent).toBe("All");
    rerender(<ReportChart spec={{ type: "pivot" }} query={spendingByCategoryAndAccount.query} dataset={spendingByCategoryAndAccount.dataset} {...base} title="Pivot" />);
    const headers = [...screen.getByRole("table").querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headers).toEqual(["Category", "Checking", "Credit card"]);
    expect(mocked.init).not.toHaveBeenCalled();
  });

  it("renders KPI figures as accessible cards with signed changes", () => {
    render(<ReportChart spec={{ type: "kpi" }} query={kpis.query as studio.Query} dataset={kpis.dataset} {...base} />);
    expect(screen.getByText("$5,200.00")).toBeTruthy();
    expect(screen.getByText(/\+\$200\.00/)).toBeTruthy();
    expect(screen.getByText("26.9%")).toBeTruthy();
  });
});
