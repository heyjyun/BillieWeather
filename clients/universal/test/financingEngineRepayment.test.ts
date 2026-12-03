// @vitest-environment jsdom
// The website's Financing Engine script (public/financing-engine.js, no build step) tested headlessly in jsdom:
// the Record repayment form's live principal (payment − interest − fees − escrow) and the shared entry point
// (app/views/finance/financing/_entry.html.erb → [data-open-financing]). The markup below mirrors the hooks that
// app/views/finance/financing/_repayment.html.erb renders; test/integration/financing_entry_points_test.rb pins
// those hooks on the Rails side so the two cannot drift apart.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Vitest runs from clients/universal (vite.config.ts test.root); jsdom gives import.meta.url an http scheme.
const SCRIPT = readFileSync(resolve(process.cwd(), "../../public/financing-engine.js"), "utf8");

function form(currency = "USD") {
  document.body.innerHTML = `
    <form data-repayment-form>
      <input data-repayment-part="payment" id="p">
      <input data-repayment-part="interest" id="i">
      <input data-repayment-part="fees" id="f">
      <input data-repayment-part="escrow" id="e">
      <p data-principal-live hidden>Principal: <output data-repayment-principal-live data-currency="${currency}"></output></p>
    </form>`;
}

function type(id: string, value: string) {
  const input = document.getElementById(id) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const live = () => document.querySelector("[data-repayment-principal-live]") as HTMLOutputElement;
const wrapper = () => document.querySelector("[data-principal-live]") as HTMLElement;

beforeAll(() => {
  document.documentElement.lang = "en-US";
  // Runs the real script once: its listeners live on `document` for the whole file.
  new Function(SCRIPT)();
});

beforeEach(() => form());

describe("Record repayment: live principal", () => {
  it("recomputes principal = payment − interest − fees − escrow while the person types", () => {
    type("p", "1,850.00");
    type("i", "1,200.50");
    expect(wrapper().hidden).toBe(false);
    expect(live().textContent).toBe("$649.50");
    type("f", "25");
    type("e", "300");
    expect(live().textContent).toBe("$324.50");
    expect(live().getAttribute("data-state")).toBe("ok");
    expect(live().getAttribute("data-negative")).toBe("false");
  });

  it("a blank interest is unknown, never 0: no principal is shown until it is filled", () => {
    type("p", "1850");
    expect(wrapper().hidden).toBe(true);
    expect(live().textContent).toBe("");
    expect(live().getAttribute("data-state")).toBe("interest_required");
    type("i", "0");
    expect(wrapper().hidden).toBe(false);
    expect(live().textContent).toBe("$1,850.00");
    type("i", "   ");
    expect(wrapper().hidden).toBe(true);
    expect(live().getAttribute("data-state")).toBe("interest_required");
  });

  it("an extra payment above the scheduled amount goes to principal in full", () => {
    type("p", "2850");
    type("i", "1200");
    expect(live().textContent).toBe("$1,650.00");
  });

  it("parts above the payment are flagged as negative (the server refuses them)", () => {
    type("p", "100");
    type("i", "80");
    type("f", "30");
    expect(live().getAttribute("data-negative")).toBe("true");
    expect(live().textContent).toContain("10.00");
  });

  it("an unreadable amount hides the principal instead of guessing", () => {
    type("p", "1850");
    type("i", "12abc");
    expect(wrapper().hidden).toBe(true);
    expect(live().getAttribute("data-state")).toBe("invalid");
  });

  it("reads European decimal commas and the account currency", () => {
    form("EUR");
    type("p", "1.234,56");
    type("i", "234,56");
    expect(live().textContent).toBe("€1,000.00");
  });

  it("only reacts inside a repayment form", () => {
    document.body.innerHTML += `<input data-repayment-part="payment" id="stray">`;
    type("stray", "999");
    expect(wrapper().hidden).toBe(true);
  });
});

describe("shared entry point", () => {
  it("opens the Financing Engine dialog for the loan (tool, account_id, frame=1)", async () => {
    const fetchMock = vi.fn(async () => new Response(`<section data-financing-engine><h2 id="financing-engine-title">Financing Engine</h2></section>`, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    document.body.innerHTML = `<a href="/app/financing?tool=loans&account_id=7" data-open-financing data-tool="loans" data-account-id="7">Financing Engine</a>`;
    (document.querySelector("a") as HTMLAnchorElement).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toBe("/app/financing");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ tool: "loans", account_id: "7", frame: "1" });
    await vi.waitFor(() => expect(document.querySelector("#financing-engine-dialog [data-financing-engine]")).not.toBeNull());
    vi.unstubAllGlobals();
  });
});
