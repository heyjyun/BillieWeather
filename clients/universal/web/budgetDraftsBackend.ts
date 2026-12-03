// Website-only transport for budget drafts: CSRF-protected same-origin JSON calls to /app/budget_drafts.
// It lives in web/ (not src/) so the desktop sources keep no network code (test/privacy.test.ts); desktop
// apps never pass a draftBackend, because the local SQLite ledger must not write budgets to the cloud.
import type { BudgetDraftBackend, SavedDraft } from "../src/services/budgetDrafts";

export interface BudgetDraftEndpoints { base: string } // e.g. "/app/budget_drafts"

const csrf = () => (typeof document === "undefined" ? "" : document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "");

/** The website backend: CSRF-protected same-origin JSON calls. Refusals (4xx with a JSON body) resolve
 * with `ok: false` and the server's code so the UI can explain them; only network failures throw. */
export function httpBudgetDraftBackend({ base }: BudgetDraftEndpoints, fetchImpl: typeof fetch = (...args) => fetch(...args)): BudgetDraftBackend {
  async function call(path: string, method: string, body?: unknown): Promise<any> {
    const response = await fetchImpl(`${base}${path}`, {
      method, credentials: "same-origin",
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json", "X-CSRF-Token": csrf() }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    try { return await response.json(); } catch { return { ok: false, code: response.ok ? "invalid_response" : "failed" }; }
  }
  return {
    list: async () => ((await call("", "GET")).drafts ?? []) as SavedDraft[],
    load: (id) => call(`/${id}`, "GET"),
    propose: (plan) => call("/proposal", "POST", { plan }),
    revise: (token, plan) => call("/revise", "POST", { token, plan }),
    confirm: ({ token, plan, idempotencyKey, confirmed, activate }) =>
      call("/confirm", "POST", { token, plan, idempotency_key: idempotencyKey, confirmed, activate }),
    reject: (token) => call("/reject", "POST", { token }),
    activate: (id, expectedVersion, confirmed) => call(`/${id}/activate`, "POST", { expected_version: expectedVersion, confirmed }),
    discard: (id, expectedVersion) => call(`/${id}`, "DELETE", { expected_version: expectedVersion }),
    undo: (undoToken) => call("/undo", "POST", { undo_token: undoToken }),
  };
}
