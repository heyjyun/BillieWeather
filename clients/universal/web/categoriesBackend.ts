// The website's CategoriesBackend implementation: CSRF-protected fetch calls to the Rails JSON
// endpoints Finance::CategoriesController exposes (config/routes/categories.rb's additive routes for
// the new JSON-only actions, plus the existing resources :categories member/collection routes for
// create/rename/move/merge/delete — config/routes.rb stayed claimed by another session throughout this
// build, same workaround web/recurringBackend.ts documents for its own routes). `command` is the real
// BillieCommand client (`@billie/commands`'s `createCommandClient`), pointed at the same site-wide
// `/app/command/v1/...` endpoints (Finance::BillieCommandsController) the global command bar
// (`billie-command.js`) already talks to — those endpoints are not page-specific, so Categories needs
// no server-side wiring of its own for this (see CategoriesAssistant.tsx).
import { commandEndpoints, createCommandClient } from "@billie/commands";
import { BackendError, type AiApplyResult, type AiPreviewResult, type CategoriesBackend, type TreeData } from "../src/categories/backend";
import type { PageData } from "../src/categories/CategoriesPage";
import type { CategoryNode, CategoryRow, Filters, Proposal, ReviewRow, SuggestionRow, TagRow, TransactionRow } from "../src/categories/model";

export interface CategoriesEndpoints {
  index: string; create: string;
  update: string; destroy: string; // "__ID__"
  move: string; reorder: string; merge: string; // "__ID__"
  arrange: string; add_suggested: string; expand: string; // "__ID__"
  transactions: string; review: string; accept_review: string; review_feedback: string; // "__ID__"
  ai_preview: string; ai_apply: string;
  tags: string; create_tag: string; rename_tag: string; destroy_tag: string; apply_tag: string; // "__ID__" for the last three
  approve_proposal: string; dismiss_proposal: string; // "__ID__"
  undo: string; assistant_stream: string;
  open_in_transactions: string; // "__CATEGORY__"
}

const csrf = () => document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "";
const withToken = (template: string, value: string, token: string) => template.replace(token, encodeURIComponent(value));

async function jsonCall<T>(url: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "same-origin",
      ...init,
      headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json", "X-CSRF-Token": csrf() } : {}), ...init.headers },
    });
  } catch {
    throw new BackendError("network");
  }
  if (response.status === 404) throw new BackendError("not_found", 404);
  if (response.status === 422 || response.status === 429) {
    let message = "invalid";
    try { message = (await response.json())?.error ?? message; } catch { /* no body */ }
    const error = new BackendError("invalid", response.status);
    (error as BackendError & { serverMessage?: string }).serverMessage = message;
    throw error;
  }
  if (!response.ok) throw new BackendError("failed", response.status);
  try { return (await response.json()) as T; } catch { return undefined as T; }
}

/** `jsonCall`, but surfaces the server's own error text (ai_preview/ai_apply/accept_review all return
 * a human-readable `error`, already localized server-side — never invented client-side). */
async function jsonCallOrThrowMessage<T>(url: string, init: RequestInit = {}): Promise<T> {
  try {
    return await jsonCall<T>(url, init);
  } catch (err) {
    if (err instanceof BackendError) {
      const message = (err as BackendError & { serverMessage?: string }).serverMessage;
      if (message) throw new Error(message);
    }
    throw err;
  }
}

function treeNodeFromJson(j: any): CategoryNode {
  return {
    id: j.id ?? null, name: j.name, kind: j.kind, depth: j.depth, hidden: !!j.hidden, custom: !!j.custom,
    count: j.count ?? 0, spent: j.spent ?? "0", received: j.received ?? "0", share: j.share ?? null,
    lastOn: j.last_on ?? null, children: (j.children ?? []).map(treeNodeFromJson),
  };
}

function categoryRowFromJson(j: any): CategoryRow {
  return { id: j.id ?? null, name: j.name, depth: j.depth, custom: !!j.custom, count: j.count ?? 0, spent: j.spent ?? "0", received: j.received ?? "0", share: j.share ?? null, lastOn: j.last_on ?? null };
}

function transactionFromJson(j: any): TransactionRow {
  return {
    id: String(j.id), description: j.description, originalDescription: j.original_description ?? null,
    amount: j.amount, currency: j.currency ?? null, amountReportCurrency: j.amount_report_currency ?? null,
    bookedOn: j.booked_on ?? null, category: j.category, tags: j.tags ?? [], merchantName: j.merchant_name ?? null,
    projectName: j.project_name ?? null, accountId: j.account_id ?? null, accountName: j.account_name ?? null,
    kind: j.kind, excluded: !!j.excluded, isTransfer: !!j.is_transfer, note: j.note ?? null,
  };
}

function reviewRowFromJson(j: any): ReviewRow {
  return {
    id: String(j.id), description: j.description, originalDescription: j.original_description ?? null,
    amount: j.amount, currency: j.currency ?? null, bookedOn: j.booked_on ?? null, direction: j.direction,
    accountName: j.account_name ?? null, note: j.note ?? null, kind: j.kind, suggestedCategory: j.suggested_category ?? null,
  };
}

function proposalFromJson(j: any): Proposal {
  return { id: String(j.id), parentName: j.parent_name, name: j.name, count: j.count ?? 0, examples: j.examples ?? [] };
}

/** The server embeds Finance::CategoriesController#page_json (snake_case, same JSON as `GET /app/categories.json`)
 * in the page's `data-page`; the React page wants camelCase `PageData`. Without this mapping `categoryRows`,
 * `uncategorizedCount`, `reportCurrency`, `aiAvailable`, … were all undefined on first render and
 * `categoryRows.every(...)` threw. Missing collections default to empty so a partial payload cannot crash the page. */
export function pageDataFromJson(j: any): PageData {
  return {
    tree: (j.tree ?? []).map(treeNodeFromJson), categoryRows: (j.category_rows ?? []).map(categoryRowFromJson),
    uncategorizedCount: j.uncategorized_count ?? 0, proposals: (j.proposals ?? []).map(proposalFromJson),
    missingSuggestions: j.missing_suggestions ?? 0, aiAvailable: !!j.ai_available, reportCurrency: j.report_currency ?? "USD",
    reviewCount: j.review_count ?? 0, locale: j.locale ?? "en", today: j.today ?? "",
    accounts: j.accounts ?? [], merchants: j.merchants ?? [], projects: j.projects ?? [], tags: j.tags ?? [],
  };
}

function query(filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.dateFrom) params.set("date_from", filters.dateFrom);
  if (filters.dateTo) params.set("date_to", filters.dateTo);
  for (const id of filters.accountIds) params.append("account_id[]", id);
  if (filters.type && filters.type !== "all") params.set("type", filters.type);
  if (filters.category) params.set("category", filters.category);
  for (const tag of filters.tags) params.append("tags[]", tag);
  if (filters.tags.length) params.set("tag_mode", filters.tagMode);
  if (filters.merchantId) params.set("merchant_id", filters.merchantId);
  if (filters.projectId) params.set("project_id", filters.projectId);
  if (filters.currency) params.set("currency", filters.currency);
  return params.toString();
}

export function webCategoriesBackend(endpoints: CategoriesEndpoints): CategoriesBackend {
  let l4Preview = false;
  const l4Rows = new Map<string, { model: string | null; usage_event_id: string | null }>();
  return {
    standingRules: {
      read: () => jsonCall("/app/tag_rules"),
      save: (id, fields, revision) => jsonCallOrThrowMessage("/app/tag_rules" + (id ? "/" + encodeURIComponent(id) : ""), {
        method: id ? "PATCH" : "POST", body: JSON.stringify({tag_rule: fields, revision})
      }),
      remove: (id, revision) => jsonCall("/app/tag_rules/" + encodeURIComponent(id), {method: "DELETE", body: JSON.stringify({revision})}),
      undo: id => jsonCall("/app/tag_rules/undo/" + encodeURIComponent(id), {method: "POST", body: "{}"})
    },
    async tree(): Promise<TreeData> {
      const j = await jsonCall<any>(endpoints.index);
      return {
        tree: (j.tree ?? []).map(treeNodeFromJson), categoryRows: (j.category_rows ?? []).map(categoryRowFromJson),
        uncategorizedCount: j.uncategorized_count ?? 0, proposals: (j.proposals ?? []).map(proposalFromJson),
      };
    },
    async createCategory(name, parentName, kind) {
      await jsonCallOrThrowMessage<void>(endpoints.create, { method: "POST", body: JSON.stringify({ category: { name, parent_name: parentName, category_kind: kind } }) });
    },
    async renameCategory(id, newName) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.update, id, "__ID__"), { method: "PATCH", body: JSON.stringify({ category: { name: newName } }) });
    },
    async moveCategory(id, newParentName) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.move, id, "__ID__"), { method: "PATCH", body: JSON.stringify({ parent_name: newParentName }) });
    },
    async mergeCategory(id, intoName) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.merge, id, "__ID__"), { method: "POST", body: JSON.stringify({ into: intoName }) });
    },
    async deleteCategory(id, moveTo) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.destroy, id, "__ID__") + `?move_to=${encodeURIComponent(moveTo)}`, { method: "DELETE" });
    },

    async tags() {
      const j = await jsonCall<{ tags: any[] }>(endpoints.tags);
      return j.tags.map((t): TagRow => ({ id: String(t.id), name: t.name, count: t.count ?? 0 }));
    },
    async createTag(name) {
      await jsonCallOrThrowMessage<void>(endpoints.create_tag, { method: "POST", body: JSON.stringify({ name }) });
    },
    async renameTag(id, name) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.rename_tag, id, "__ID__"), { method: "PATCH", body: JSON.stringify({ name }) });
    },
    async deleteTag(id) {
      await jsonCall<void>(withToken(endpoints.destroy_tag, id, "__ID__"), { method: "DELETE" });
    },
    async applyTag(id, transactionIds) {
      await jsonCall<void>(withToken(endpoints.apply_tag, id, "__ID__"), { method: "POST", body: JSON.stringify({ transaction_ids: transactionIds }) });
    },

    async transactions(filters) {
      const q = query(filters);
      const j = await jsonCall<any>(`${endpoints.transactions}${q ? `?${q}` : ""}`);
      return { rows: (j.rows ?? []).map(transactionFromJson), totalCount: j.total_count ?? 0, shownCount: j.shown_count ?? 0, reportCurrency: j.report_currency };
    },

    async reviewQueue() {
      const j = await jsonCall<{ rows: any[] }>(endpoints.review);
      return j.rows.map(reviewRowFromJson);
    },
    async acceptReview(id, category) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.accept_review, id, "__ID__"), { method: "POST", body: JSON.stringify({ category }) });
    },
    async dismissReview(id) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.review_feedback, id, "__ID__"), { method: "POST", body: JSON.stringify({ outcome: "dismiss" }) });
    },
    async laterReview(id) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.review_feedback, id, "__ID__"), { method: "POST", body: JSON.stringify({ outcome: "later" }) });
    },
    async rejectReview(id) {
      await jsonCallOrThrowMessage<void>(withToken(endpoints.review_feedback, id, "__ID__"), { method: "POST", body: JSON.stringify({ outcome: "reject" }) });
    },

    // L4 (Development, BILLIE_NLP_L4): rows come with their own model and usage event. Kept here, keyed by row ids, so
    // the apply request can send them back with l4=1. Empty for the legacy preview.
    async aiPreview(consent): Promise<AiPreviewResult> {
      const j = await jsonCallOrThrowMessage<any>(endpoints.ai_preview, { method: "POST", body: JSON.stringify({ consent: consent ? "1" : "0" }) });
      l4Rows.clear();
      l4Preview = j.l4 === true;
      if (l4Preview) for (const r of j.rows ?? []) l4Rows.set((r.ids ?? []).map(String).join(","), { model: r.model ?? null, usage_event_id: r.usage_event_id ?? null });
      const rows: SuggestionRow[] = (j.rows ?? []).map((r: any) => ({ ids: (r.ids ?? []).map(String), text: r.text, direction: r.direction, category: r.category }));
      return { rows, sent: j.sent ?? 0, remaining: j.remaining ?? 0, proposals: j.proposals ?? 0, model: j.model ?? "openai", usageEventId: j.usage_event_id ?? null };
    },
    async aiApply(rows, model, usageEventId): Promise<AiApplyResult> {
      const assignments = rows.map((row) => ({ ids: row.ids, category: row.category, ...(l4Preview ? l4Rows.get(row.ids.join(",")) : {}) }));
      const body = l4Preview ? { assignments, l4: "1" } : { assignments, model, usage_event_id: usageEventId };
      const j = await jsonCallOrThrowMessage<any>(endpoints.ai_apply, { method: "POST", body: JSON.stringify(body) });
      return { updated: j.updated ?? 0, batchId: j.batch_id ?? null };
    },

    async approveProposal(id, name) {
      await jsonCall<void>(withToken(endpoints.approve_proposal, id, "__ID__"), { method: "POST", body: JSON.stringify({ name }) });
    },
    async dismissProposal(id) {
      await jsonCall<void>(withToken(endpoints.dismiss_proposal, id, "__ID__"), { method: "POST" });
    },

    openInTransactionsUrl(category) {
      return withToken(endpoints.open_in_transactions, category, "__CATEGORY__");
    },

    // The real BillieCommand client, not page-specific endpoints: `/app/command/v1/...` is the same
    // fixed, site-wide surface for every page (Finance::BillieCommandsController's URLS allowlist
    // already includes `finance_categories`), so there is nothing for `categories_endpoints` to hand
    // this backend beyond what `commandEndpoints()` already knows.
    command: createCommandClient({ endpoints: commandEndpoints(), csrfToken: csrf }),

    async ask(text, onToken, signal) {
      let response: Response;
      try {
        response = await fetch(endpoints.assistant_stream, {
          method: "POST", credentials: "same-origin", signal,
          headers: { "Content-Type": "application/json", Accept: "text/event-stream", "X-CSRF-Token": csrf() },
          body: JSON.stringify({ question: text, page: "categories" }),
        });
      } catch {
        throw new BackendError("network");
      }
      if (!response.ok || !response.body) throw new BackendError("failed", response.status);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const lines = block.split("\n");
          const event = lines.find((l) => l.startsWith("event:"))?.slice(6).trim();
          const data = lines.filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
          if (!data) continue;
          try {
            const parsed = JSON.parse(data) as { text?: string; error?: string };
            if (event === "delta" && parsed.text) onToken(parsed.text);
            if (event === "error") throw new BackendError("failed");
          } catch {
            // malformed block, skip
          }
        }
      }
    },
  };
}
