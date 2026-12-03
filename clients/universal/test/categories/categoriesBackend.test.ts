import { webCategoriesBackend, type CategoriesEndpoints } from "../../web/categoriesBackend";

const endpoints: CategoriesEndpoints = {
  index: "/app/categories", create: "/app/categories", update: "/app/categories/__ID__", destroy: "/app/categories/__ID__",
  move: "/app/categories/__ID__/move", reorder: "/app/categories/__ID__/reorder", merge: "/app/categories/__ID__/merge",
  arrange: "/app/categories/arrange", add_suggested: "/app/categories/add_suggested", expand: "/app/categories/__ID__/expand",
  transactions: "/app/categories/transactions", review: "/app/categories/review", accept_review: "/app/categories/review/__ID__/accept",
  ai_preview: "/app/categories/ai_preview", ai_apply: "/app/categories/ai_apply",
  tags: "/app/categories/tags", create_tag: "/app/categories/tags", rename_tag: "/app/categories/tags/__ID__",
  destroy_tag: "/app/categories/tags/__ID__", apply_tag: "/app/categories/tags/__ID__/apply",
  approve_proposal: "/app/category_proposals/__ID__/approve", dismiss_proposal: "/app/category_proposals/__ID__/dismiss",
  undo: "/app/activity/__ID__/undo", assistant_stream: "/app/assistant/stream",
  open_in_transactions: "/app/transactions?category=__CATEGORY__",
};

it("builds the drill-down's Open in Transactions link by substituting the category placeholder, URL-encoded", () => {
  const backend = webCategoriesBackend(endpoints);
  expect(backend.openInTransactionsUrl("Food & dining")).toBe("/app/transactions?category=Food%20%26%20dining");
});

it("has no command (Q&A-only) when the server payload supplies no command endpoints", () => {
  const backend = webCategoriesBackend(endpoints);
  expect(backend.command).toBeUndefined();
});

it("builds a command object only when both command endpoints are present", () => {
  const backend = webCategoriesBackend({...endpoints, command_preview: "/app/command/v1/preview", command_confirm: "/app/command/v1/__ID__/confirm"});
  expect(backend.command).toBeDefined();
});
