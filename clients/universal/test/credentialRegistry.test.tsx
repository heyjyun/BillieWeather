// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CredentialRegistry } from "../src/components/ai/CredentialRegistry";
import { developmentRegistry, testDevelopmentLayer } from "../src/services/ai/backendRegistry";

vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ getToken: () => "test-session", offline: false }) }));
vi.mock("../src/services/ai/backendRegistry", () => ({ developmentRegistry: vi.fn(), testDevelopmentLayer: vi.fn() }));
afterEach(cleanup);

it("clears the password on save and keeps connection testing a separate authorized operation", async () => {
  const initial = { records: [], layers: {}, provider_caps: {}, live_enabled: false };
  vi.mocked(developmentRegistry).mockResolvedValueOnce(initial).mockResolvedValueOnce({
    ...initial, records: [{ id: 4, provider: "gemini", has_secret: true, monthly_requests: 0, updated_at: "revision" }],
  });
  render(<CredentialRegistry />);
  fireEvent.click(screen.getByText("Development credentials and intelligence layers"));
  const input = await screen.findByLabelText<HTMLInputElement>("API key");
  fireEvent.change(input, { target: { value: "synthetic-test-value" } });
  fireEvent.click(screen.getByRole("button", { name: "Save credential" }));
  await waitFor(() => expect(developmentRegistry).toHaveBeenCalledWith("test-session", "save", expect.objectContaining({
    provider: "gemini", secret: "synthetic-test-value",
  })));
  expect(input.value).toBe("");
  expect(screen.getByText(/Credential saved/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /live test/ })).toBeNull();
  expect(testDevelopmentLayer).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("synthetic-test-value");
  expect(JSON.stringify(localStorage)).not.toContain("synthetic-test-value");
});
