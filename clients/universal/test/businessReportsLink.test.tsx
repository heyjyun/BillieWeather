// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { BusinessAccountingLink } from "../src/pages/Reports";
import { API_ORIGIN } from "../src/services/account";
import { openExternal } from "../src/services/session";

vi.mock("../src/services/session", () => ({openExternal: vi.fn()}));

it("opens the signed-in web book report without transmitting device or account data", () => {
  render(<BusinessAccountingLink locale="fr" label="Business accounting on the website" />);
  fireEvent.click(screen.getByRole("button", {name: /Business accounting/}));
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(`${API_ORIGIN}/app/reports?locale=fr#business-accounting`);
});
