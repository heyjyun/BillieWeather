// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CardView } from "../../../packages/billie-commands/src/web/CommandPanel";
import { panelEn } from "../../../packages/billie-commands/src/web/panelMessages";

afterEach(cleanup);
it("explains partial evidence for positive and negative projections", () => {
  const warning = "Some balances could not be valued.";
  const card = {type: "forecast", days: 30, balance_available: true, evidence_warnings: [warning]};
  const view = render(<CardView card={card} p={panelEn} locale="en" />);
  expect(screen.getByText(warning)).toBeTruthy();
  expect(screen.queryByText(panelEn.forecast.shortfallUnknown)).toBeNull();
  view.rerender(<CardView card={{...card, shortfall: true, shortfall_on: "2026-12-07"}} p={panelEn} locale="en" />);
  expect(screen.getByText(/2026-12-07/)).toBeTruthy();
  expect(screen.getByText(warning)).toBeTruthy();
});
