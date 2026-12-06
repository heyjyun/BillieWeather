// @vitest-environment jsdom
//
// Permanent regression gate for "safe fallback rendering when React initialization fails" (the
// Recurring & Bills blank-page incident: 53f3c54d/35d8304f/2363faa3). web/recurring.tsx already had a
// recover-to-fallback guard; web/accounts.tsx and web/insights.tsx did not, so a thrown mount error
// there would have replaced a working server-rendered page with nothing. This tests all three
// mountX entry points: a normal mount must hide the fallback and show the real content, and any
// failure (malformed data, a synchronous throw from render(), or React's own onUncaughtError) must
// never leave the host blank.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every real root a test mounts is unmounted before jsdom is torn down. Leaving them mounted let React's
// scheduler run after teardown ("ReferenceError: window is not defined" from performWorkUntilDeadline),
// which Vitest reports as an unhandled error and fails the whole run on CI. Tests that mock
// react-dom/client themselves replace this wrapper, so their fake roots are not tracked.
const mountedRoots: { unmount(): void }[] = [];
beforeEach(() => {
  vi.doMock("react-dom/client", async (importOriginal) => {
    const actual = await importOriginal<typeof import("react-dom/client")>();
    return {
      ...actual,
      createRoot: (...args: Parameters<typeof actual.createRoot>) => {
        const root = actual.createRoot(...args);
        mountedRoots.push(root);
        return root;
      },
    };
  });
});

afterEach(() => {
  act(() => { mountedRoots.splice(0).forEach((root) => root.unmount()); });
  vi.resetModules();
  vi.doUnmock("react-dom/client");
  document.body.innerHTML = "";
});

const minimalAccountsData = {
  context: {locale: "en", primary: "USD", today: "2026-12-03", typeNames: {}, typeOrder: []},
  rows: [], positions: [], summary: null, currencies: ["USD"], groups: [],
  classification: {personalInstitutions: [], categories: [], tags: []},
  command: {product: "web", tenant: "test"},
  fixedAssets: null, financing: null, recent: [], ai: {available: false, consented: false}, suggestion: null,
  endpoints: {preview: "/preview", execute: "/execute", undo: "/undo", capture: "/capture", captureUndo: "/capture-undo"},
  links: {
    edit: "/edit/__ID__", transactions: "/tx/__ID__", entry: "/entry/__ID__", adjust: "/adjust/__ID__",
    statements: "/statements", archive: "/archive/__ID__", unarchive: "/unarchive/__ID__", destroy: "/destroy/__ID__",
    reorder: "/reorder", manual: "/manual", fx: "/fx", profile: "/profile",
  },
};

function accountsHost(dataTable: string) {
  document.body.innerHTML = `
    <div id="accounts-table" data-table='${dataTable}'>
      <div data-accounts-fallback><p>fallback content</p></div>
      <div data-accounts-root></div>
    </div>`;
  return document.getElementById("accounts-table") as HTMLElement;
}

describe("mountAccounts", () => {
  it("hides the fallback and renders into the root on a normal mount", async () => {
    vi.doMock("../src/accounts/AccountsPage", () => ({ AccountsPage: () => <div data-testid="stub">accounts page</div> }));
    const { mountAccounts } = await import("../web/accounts");
    const host = accountsHost(JSON.stringify(minimalAccountsData));
    act(() => { mountAccounts(host); });
    const fallback = host.querySelector("[data-accounts-fallback]") as HTMLElement;
    const root = host.querySelector("[data-accounts-root]") as HTMLElement;
    expect(fallback.hidden).toBe(true);
    expect(root.textContent).toContain("accounts page");
  });

  it("leaves the fallback visible and untouched when data-table is malformed JSON", async () => {
    const { mountAccounts } = await import("../web/accounts");
    const host = accountsHost("not json");
    mountAccounts(host);
    const fallback = host.querySelector("[data-accounts-fallback]") as HTMLElement;
    const root = host.querySelector("[data-accounts-root]") as HTMLElement;
    expect(fallback.hidden).toBe(false);
    expect(root.children.length).toBe(0);
  });

  it("restores the fallback when createRoot().render throws synchronously", async () => {
    vi.doMock("react-dom/client", () => ({ createRoot: () => ({ render: () => { throw new Error("boom"); }, unmount: vi.fn() }) }));
    const { mountAccounts } = await import("../web/accounts");
    const host = accountsHost(JSON.stringify(minimalAccountsData));
    mountAccounts(host);
    const fallback = host.querySelector("[data-accounts-fallback]") as HTMLElement;
    const root = host.querySelector("[data-accounts-root]") as HTMLElement;
    expect(fallback.hidden).toBe(false);
    expect(root.children.length).toBe(0);
  });

  it("wires onUncaughtError to restore the fallback if React reports an error later (e.g. during an update)", async () => {
    let onUncaughtError: (() => void) | undefined;
    vi.doMock("react-dom/client", () => ({
      createRoot: (_el: Element, opts: { onUncaughtError?: () => void }) => {
        onUncaughtError = opts.onUncaughtError;
        return { render: vi.fn(), unmount: vi.fn() };
      },
    }));
    const { mountAccounts } = await import("../web/accounts");
    const host = accountsHost(JSON.stringify(minimalAccountsData));
    mountAccounts(host);
    const fallback = host.querySelector("[data-accounts-fallback]") as HTMLElement;
    const root = host.querySelector("[data-accounts-root]") as HTMLElement;
    root.innerHTML = "<p>partially rendered before the error</p>";
    fallback.hidden = true; // as if an earlier successful commit had already hidden it
    expect(onUncaughtError).toBeTypeOf("function");
    onUncaughtError!();
    expect(fallback.hidden).toBe(false);
    expect(root.children.length).toBe(0);
  });
});

function insightsHost(dataCopy: string) {
  document.body.innerHTML = `<div id="insight-cards" data-locale="en" data-copy='${dataCopy}'></div>`;
  return document.getElementById("insight-cards") as HTMLElement;
}

describe("mountInsights", () => {
  it("mounts normally when data-copy parses", async () => {
    vi.doMock("../src/insights/InsightCard", () => ({ InsightCard: () => null }));
    vi.doMock("../src/insights/LearningPanel", () => ({ LearningPanel: () => null }));
    vi.doMock("../web/insightsBackend", () => ({ webInsightsClient: () => ({ listCards: async () => [], recordEvent: async () => {}, rate: async () => ({}), withdrawRating: async () => {}, proposeAction: async () => {}, confirmAction: async () => {} }) }));
    const { mountInsights } = await import("../web/insights");
    const host = insightsHost(JSON.stringify({empty: "No insights yet."}));
    act(() => { mountInsights(host); });
    expect(host.children.length).toBeGreaterThan(0);
  });

  it("leaves the host alone (no throw) when data-copy is malformed", async () => {
    const { mountInsights } = await import("../web/insights");
    const host = insightsHost("not json");
    expect(() => mountInsights(host)).not.toThrow();
  });

  it("shows the safe localized empty copy, never a blank or half-rendered tree, if render throws synchronously", async () => {
    vi.doMock("react-dom/client", () => ({ createRoot: () => ({ render: () => { throw new Error("boom"); }, unmount: vi.fn() }) }));
    const { mountInsights } = await import("../web/insights");
    const host = insightsHost(JSON.stringify({empty: "No insights yet."}));
    mountInsights(host);
    expect(host.textContent).toBe("No insights yet.");
  });

  it("wires onUncaughtError to the same safe-empty recovery", async () => {
    let onUncaughtError: (() => void) | undefined;
    vi.doMock("react-dom/client", () => ({
      createRoot: (_el: Element, opts: { onUncaughtError?: () => void }) => {
        onUncaughtError = opts.onUncaughtError;
        return { render: vi.fn(), unmount: vi.fn() };
      },
    }));
    const { mountInsights } = await import("../web/insights");
    const host = insightsHost(JSON.stringify({empty: "No insights yet."}));
    mountInsights(host);
    host.innerHTML = "<p>partial</p>";
    onUncaughtError!();
    expect(host.textContent).toBe("No insights yet.");
  });
});

function recurringHost(dataPage: string) {
  document.body.innerHTML = `
    <div id="recurring-bills" data-page='${dataPage}'>
      <div data-recurring-fallback hidden><p>fallback content</p></div>
      <div data-recurring-root></div>
    </div>`;
  return document.getElementById("recurring-bills") as HTMLElement;
}

const minimalRecurringPage = {
  rules: [],
  summary: {period: "month", from: "2026-12-01", to: "2026-12-31", currency: "USD", income: {total: "0"}, expenses: {total: "0"}, transfers: {total: "0"}, net_cash_flow: {total: "0"}},
  suggestions_count: 0, match_suggestions_count: 0, accounts: [], categories: [],
  locale: "en", today: "2026-12-03", has_transaction_history: false, edit_url_template: "/edit/__ID__",
  endpoints: {list: "/list", update: "/update", destroy: "/destroy", toggle: "/toggle", post_due: "/post-due", next_steps: "/next-steps", assistant_stream: "/assistant"},
};

describe("mountRecurring (already had a recover() guard; this is its first test coverage)", () => {
  it("hides the fallback and shows the page root on a normal mount", async () => {
    vi.doMock("../src/recurring/RecurringPage", () => ({ RecurringPage: () => <div data-testid="stub">recurring page</div> }));
    const { mountRecurring } = await import("../web/recurring");
    const host = recurringHost(JSON.stringify(minimalRecurringPage));
    act(() => { mountRecurring(host); });
    const fallback = host.querySelector("[data-recurring-fallback]") as HTMLElement;
    expect(fallback.hidden).toBe(true);
    expect(host.querySelector("[data-recurring-root]")!.textContent).toContain("recurring page");
  });

  it("recovers to the fallback with a retry link when data-page is malformed", async () => {
    const { mountRecurring } = await import("../web/recurring");
    const host = recurringHost("not json");
    mountRecurring(host);
    const fallback = host.querySelector("[data-recurring-fallback]") as HTMLElement;
    expect(fallback.hidden).toBe(false);
    expect(host.querySelector("[data-recurring-root]")!.querySelector("a")).not.toBeNull();
  });

  it("recovers to the fallback when required endpoints are missing", async () => {
    const { mountRecurring } = await import("../web/recurring");
    const incomplete = {...minimalRecurringPage, endpoints: {list: "/list"}};
    const host = recurringHost(JSON.stringify(incomplete));
    mountRecurring(host);
    const fallback = host.querySelector("[data-recurring-fallback]") as HTMLElement;
    expect(fallback.hidden).toBe(false);
  });

  it("recovers to the fallback when createRoot().render throws synchronously", async () => {
    vi.doMock("react-dom/client", () => ({ createRoot: () => ({ render: () => { throw new Error("boom"); }, unmount: vi.fn() }) }));
    const { mountRecurring } = await import("../web/recurring");
    const host = recurringHost(JSON.stringify(minimalRecurringPage));
    mountRecurring(host);
    const fallback = host.querySelector("[data-recurring-fallback]") as HTMLElement;
    expect(fallback.hidden).toBe(false);
  });
});
