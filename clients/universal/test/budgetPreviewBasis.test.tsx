// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CardView } from "../../../packages/billie-commands/src/web/CommandPanel";
import { PANEL_STRINGS } from "../../../packages/billie-commands/src/web/panelMessages";

afterEach(cleanup);
const preview = {type: "change", entity: "budget", label: "Exposition", currency: "USD",
  changes: [{field: "amount", before: null, after: "72.00"}]};

it("shows the approved prior-month source and its exact decimal in the supplied currency", () => {
  const basis = {source: "spending.query", period: "last_month", amount: "80.01", currency: "CAD", project_id: "9944"};
  render(<CardView card={{...preview, basis}} p={PANEL_STRINGS["zh-CN"]} locale="zh-CN" />);
  expect(screen.getByText("上月支出")).toBeTruthy();
  expect(screen.getByText("CAD 80.01")).toBeTruthy();
  expect(screen.getByText("72.00")).toBeTruthy();
  expect(screen.queryByText("9944")).toBeNull();
});

it("reads the current-budget source in older cards using the parent currency", () => {
  render(<CardView card={{...preview, basis: {source: "budget", amount: "91500.50"}}} p={PANEL_STRINGS.en} locale="en" />);
  expect(screen.getByText("Current budget")).toBeTruthy();
  expect(screen.getByText("USD 91500.50")).toBeTruthy();
});

it("keeps the original change preview when the source is missing, malformed or unrecognized", () => {
  const base = {source: "spending.query", period: "last_month", amount: "8.00"};
  for (const props of [{}, {basis: {...base, source: "model"}}, {basis: {...base, period: "future"}},
    {basis: {...base, amount: "8e1"}}, {basis: {...base, currency: "???"}}, {entity: "transaction", basis: base}]) {
    const view = render(<CardView card={{...preview, ...props}} p={PANEL_STRINGS.en} locale="en" />);
    expect(screen.getByText("72.00")).toBeTruthy();
    expect(screen.queryByText("Last month’s spending")).toBeNull();
    view.unmount();
  }
});
