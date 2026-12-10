// @vitest-environment jsdom
// A review command whose reply is lost may still have been recorded by the website. The page then shows the
// website's current state instead of the stale rows, so the same command is never repeated against old revisions.
// Every website reply here is a mocked fetch.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { CloudRecurringMatches } from "../src/components/CloudRecurringMatches";
import { CloudSettlements } from "../src/components/CloudSettlements";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(container: HTMLElement) {
  const details = container.querySelector("details")!;
  await act(async () => { details.open = true; fireEvent(details, new Event("toggle")); });
}

it("recurring matches: after a lost reply the list is read again and the applied unlink is shown", async () => {
  const linked = { rule: 1, name: "Rent", on: "2026-12-03", primary: 2, companions: [], description: "SYNTH RENT", revision: "v1" };
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ suggestions: [], linked: [linked] }))
    .mockRejectedValueOnce(new TypeError("reply lost"))
    .mockResolvedValueOnce(Response.json({ suggestions: [], linked: [] }));
  vi.stubGlobal("fetch", fetcher);
  const onChange = vi.fn(async () => undefined);
  const { container } = render(<CloudRecurringMatches locale="en" getToken={() => "t"} onChange={onChange} />);
  await open(container);
  await screen.findByText(/SYNTH RENT/);
  fireEvent.click(container.querySelector("p button")!);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(screen.queryByText(/SYNTH RENT/)).toBeNull());
  expect(fetcher.mock.calls.map(call => call[1].method)).toEqual(["GET", "POST", "GET"]);
  expect(onChange).toHaveBeenCalledTimes(1);
});

it("settlements: a stale command (409) reloads the page, so the next command carries the current revision", async () => {
  const entry = (revision: string) => ({ id: 5, account: 1, description: "SYNTH HOTEL", on: "2026-12-01", currency: "USD", revision, partial: false, bank_rows: [], original: { amount: "80.00", currency: "EUR" }, matches: [] });
  const page = (revision: string) => ({ entries: [entry(revision)], settlements: [], next_before: null, next_after: null });
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json(page("r1")))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json(page("r2")))
    .mockResolvedValueOnce(Response.json({ entries: [], settlements: [], next_before: null, next_after: null }));
  vi.stubGlobal("fetch", fetcher);
  const { container } = render(<CloudSettlements locale="en" getToken={() => "t"} onChange={async () => undefined} />);
  await open(container);
  await screen.findByText(/SYNTH HOTEL/);
  const asEntered = () => [...container.querySelectorAll("details details > button")].at(-1) as HTMLButtonElement;
  fireEvent.click(asEntered());
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(asEntered().disabled).toBe(false));
  fireEvent.click(asEntered());
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ decision: "as_entered", id: 5, revision: "r1" });
  expect(JSON.parse(fetcher.mock.calls[3][1].body)).toMatchObject({ decision: "as_entered", id: 5, revision: "r2" });
});
