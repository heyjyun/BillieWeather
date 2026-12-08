// @vitest-environment jsdom
import { afterEach } from "vitest";
import { webCategoriesBackend, type CategoriesEndpoints } from "../../web/categoriesBackend";

const endpoints: CategoriesEndpoints = {
  index: "/app/categories", create: "/app/categories", update: "/app/categories/__ID__", destroy: "/app/categories/__ID__",
  move: "/app/categories/__ID__/move", reorder: "/app/categories/__ID__/reorder", merge: "/app/categories/__ID__/merge",
  arrange: "/app/categories/arrange", add_suggested: "/app/categories/add_suggested", expand: "/app/categories/__ID__/expand",
  transactions: "/app/categories/transactions", review: "/app/categories/review", accept_review: "/app/categories/review/__ID__/accept",
  review_feedback: "/app/categories/review/__ID__/feedback",
  ai_preview: "/app/categories/ai_preview", ai_apply: "/app/categories/ai_apply",
  tags: "/app/categories/tags", create_tag: "/app/categories/tags", rename_tag: "/app/categories/tags/__ID__",
  destroy_tag: "/app/categories/tags/__ID__", apply_tag: "/app/categories/tags/__ID__/apply",
  approve_proposal: "/app/category_proposals/__ID__/approve", dismiss_proposal: "/app/category_proposals/__ID__/dismiss",
  undo: "/app/activity/__ID__/undo", assistant_stream: "/app/assistant/stream",
  open_in_transactions: "/app/transactions?category=__CATEGORY__",
};

afterEach(() => vi.unstubAllGlobals());

it("builds the drill-down's Open in Transactions link by substituting the category placeholder, URL-encoded", () => {
  const backend = webCategoriesBackend(endpoints);
  expect(backend.openInTransactionsUrl("Food & dining")).toBe("/app/transactions?category=Food%20%26%20dining");
});

// Task 1 (wiring the embedded assistant into the real BillieCommand protocol): `command` is now always
// the real @billie/commands client, pointed at the same site-wide /app/command/v1/... endpoints the
// global command bar already uses — not a page-specific preview/confirm pair, so there is nothing for
// categories_endpoints to supply for it to exist.
it("command is the real BillieCommand client (the same interpret/clarify/confirm/cancel/undo/recover protocol the global command bar uses)", () => {
  const backend = webCategoriesBackend(endpoints);
  expect(backend.command).toBeDefined();
  expect(typeof backend.command!.interpret).toBe("function");
  expect(typeof backend.command!.clarify).toBe("function");
  expect(typeof backend.command!.confirm).toBe("function");
  expect(typeof backend.command!.cancel).toBe("function");
  expect(typeof backend.command!.undo).toBe("function");
  expect(typeof backend.command!.recover).toBe("function");
});

for (const [method, outcome] of [["dismissReview", "dismiss"], ["laterReview", "later"], ["rejectReview", "reject"]] as const) {
  it(`${method} posts outcome "${outcome}" to the review-feedback endpoint (durable, server-backed)`, async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response(JSON.stringify({ id: "9", outcome, state: {} }), { status: 200 });
    }));
    const backend = webCategoriesBackend(endpoints);
    await backend[method]("9");
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0];
    expect(url).toBe("/app/categories/review/9/feedback");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ outcome });
  });
}

it("acceptReview is unchanged: still posts only the category to the accept endpoint", async () => {
  const calls: Array<[string, RequestInit]> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    return new Response(JSON.stringify({ id: "9", category: "Pets" }), { status: 200 });
  }));
  const backend = webCategoriesBackend(endpoints);
  await backend.acceptReview("9", "Pets");
  expect(calls).toEqual([["/app/categories/review/9/accept", expect.objectContaining({ method: "POST", body: JSON.stringify({ category: "Pets" }) })]]);
});

// Production defect (/app/categories threw "Cannot read properties of undefined (reading 'every')"): the
// embedded data-page is Rails' snake_case page_json, but the page read it as camelCase PageData.
it("pageDataFromJson maps the server's snake_case page_json so the page's first render has every field", async () => {
  const { pageDataFromJson } = await import("../../web/categoriesBackend");
  const data = pageDataFromJson({
    tree: [{ id: "1", name: "Pets", kind: "expense", depth: 0, count: 2, spent: "9.00", last_on: "2026-01-03", children: [] }],
    category_rows: [{ id: "1", name: "Pets", depth: 0, count: 2, spent: "9.00", last_on: "2026-01-03" }],
    uncategorized_count: 3, proposals: [{ id: 7, parent_name: "Pets", name: "Vet", count: 1, examples: ["x"] }],
    missing_suggestions: 1, ai_available: true, report_currency: "EUR", review_count: 4, locale: "es", today: "2026-01-05",
    accounts: [{ id: "a", name: "A", currency: "USD" }], merchants: [], projects: [], tags: [{ id: "t", name: "T", count: 1 }],
  });
  expect(data.categoryRows.every((r) => r.count === 0)).toBe(false);
  expect(data.categoryRows[0].lastOn).toBe("2026-01-03");
  expect(data).toMatchObject({ uncategorizedCount: 3, reportCurrency: "EUR", reviewCount: 4, aiAvailable: true, locale: "es" });
  expect(data.proposals[0]).toMatchObject({ id: "7", parentName: "Pets" });
});

it("pageDataFromJson tolerates an empty/partial payload (demo account with no data) without undefined collections", async () => {
  const { pageDataFromJson } = await import("../../web/categoriesBackend");
  const data = pageDataFromJson({});
  expect(data.categoryRows).toEqual([]);
  expect(data.categoryRows.every((r) => r.count === 0)).toBe(true);
  expect(data.tree).toEqual([]);
});

// MOCKED responses. An L4 preview (Development, BILLIE_NLP_L4) makes the apply request carry l4=1 and each row's own
// model and usage event; a legacy preview keeps the old body.
for (const l4 of [true, false]) {
  it(`aiApply after a ${l4 ? "L4" : "legacy"} preview sends ${l4 ? "l4=1 with each row's model and usage event" : "the shared model and usage event"}`, async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      const body = url.endsWith("ai_preview")
        ? { rows: [{ ids: [1, 2], text: "QWERTY", direction: "out", category: "Shopping", model: "gemini_decisions+nlp-l4.v1", usage_event_id: "7" }], sent: 1, ...(l4 ? { l4: true } : { model: "openai", usage_event_id: "3" }) }
        : { updated: 2, batch_id: "b1" };
      return new Response(JSON.stringify(body), { status: 200 });
    }));
    const backend = webCategoriesBackend(endpoints);
    const preview = await backend.aiPreview(true);
    await backend.aiApply(preview.rows, preview.model, preview.usageEventId);
    const sent = JSON.parse(String(calls[1][1].body));
    if (l4) expect(sent).toEqual({ l4: "1", assignments: [{ ids: ["1", "2"], category: "Shopping", model: "gemini_decisions+nlp-l4.v1", usage_event_id: "7" }] });
    else expect(sent).toEqual({ model: "openai", usage_event_id: "3", assignments: [{ ids: ["1", "2"], category: "Shopping" }] });
  });
}
