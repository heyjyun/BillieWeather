// The Categories page backend contract. The website (web/categoriesBackend.ts) implements this against
// Rails JSON endpoints; same split as clients/universal/src/recurring/backend.ts vs
// web/recurringBackend.ts. A desktop implementation is not part of this pass (clients/universal/src/
// pages/Categories.tsx keeps its own Tauri-local implementation; see docs note in CategoriesPage.tsx).
import type { CommandClient } from "@billie/commands";
import type { CategoryNode, CategoryRow, Filters, Proposal, ReviewRow, SuggestionRow, TagRow, TransactionRow } from "./model";

export class BackendError extends Error {
  constructor(readonly code: "network" | "timeout" | "invalid" | "failed" | "not_found" | "unavailable", readonly status?: number) {
    super(code);
    this.name = "BackendError";
  }
}

export interface TreeData { tree: CategoryNode[]; categoryRows: CategoryRow[]; uncategorizedCount: number; proposals: Proposal[] }

export interface AiPreviewResult { rows: SuggestionRow[]; sent: number; remaining: number; proposals: number; model: string; usageEventId: string | null }
export interface AiApplyResult { updated: number; batchId: string | null }

export interface CategoriesBackend {
  standingRules?: import("./standingRulesModel").RuleBackend;
  /** The category tree plus totals, re-fetched after any create/rename/move/merge/delete. */
  tree(): Promise<TreeData>;
  /** `parentName`/`kind` target an existing category by name (matches Finance::Category.create_for!'s
   * own lookup); there is no id yet for a category that doesn't exist. */
  createCategory(name: string, parentName: string | null, kind: "expense" | "income"): Promise<void>;
  /** `id`: the category's own Finance::Category row id (CategoryNode#id) — rename/move/merge/delete are
   * id-based routes (config/routes.rb's `resources :categories`), even though every other reference to
   * a category on this page (filters, assignment, destinations below) is by name. */
  renameCategory(id: string, newName: string): Promise<void>;
  moveCategory(id: string, newParentName: string | null): Promise<void>;
  mergeCategory(id: string, intoName: string): Promise<void>;
  /** `moveTo`: required — never silently orphans a non-empty category's transactions. */
  deleteCategory(id: string, moveTo: string): Promise<void>;

  tags(): Promise<TagRow[]>;
  createTag(name: string): Promise<void>;
  renameTag(id: string, name: string): Promise<void>;
  deleteTag(id: string): Promise<void>;
  /** Bulk-applies one tag to every selected transaction in one action. */
  applyTag(id: string, transactionIds: string[]): Promise<void>;

  /** The same-page filtered transaction list the donut/bar/tags views, filters and drill-down read. */
  transactions(filters: Filters): Promise<{ rows: TransactionRow[]; totalCount: number; shownCount: number; reportCurrency: string }>;

  /** Uncategorized transactions nobody has reviewed yet — the manual review queue (distinct from AI
   * Suggestions below: no AI call, no invented confidence or counterparty). */
  reviewQueue(): Promise<ReviewRow[]>;
  /** Apply: saves the chosen (or `suggestedCategory`-agreed) category. The only review outcome that is
   * a Ledger write, and the only one with a positive learning signal (already true server-side). */
  acceptReview(id: string, category: string): Promise<void>;
  /** Dismiss: "I saw this, don't ask again for this one." Durable (server-backed), no learning signal. */
  dismissReview(id: string): Promise<void>;
  /** Later: hidden from today's queue, resurfaces on its own — not a permanent dismissal, and not a
   * learning signal either. */
  laterReview(id: string): Promise<void>;
  /** Reject: "that `suggestedCategory` is wrong." A real negative signal, fed into the same
   * correction-evidence Finance::Knowledge / Finance::MerchantRule pipeline a manual recategorization
   * already uses — never confused with Dismiss. */
  rejectReview(id: string): Promise<void>;

  /** Computes AI suggestions without writing anything (the preview-before-apply panel's data). */
  aiPreview(consent: boolean): Promise<AiPreviewResult>;
  /** Applies only the rows the person left checked (and possibly re-categorized). */
  aiApply(rows: SuggestionRow[], model: string, usageEventId: string | null): Promise<AiApplyResult>;

  approveProposal(id: string, name: string): Promise<void>;
  dismissProposal(id: string): Promise<void>;

  /** The real Transactions page, filtered to one category — drill-down's "Open in Transactions" link
   * (spec item 6), not a second, divergent transaction list. */
  openInTransactionsUrl(category: string): string;

  /**
   * The real, centralized BillieCommand protocol (billie-command/1.0: interpret → clarify →
   * confirm → execute → audit → undo) — the same `@billie/commands` client and the same
   * `/app/command/v1/...` endpoints (Finance::BillieCommandsController) the site-wide command bar
   * (`billie-command.js`) and Ask Billie's command proposals already use. `tag.create`/`tag.apply`/
   * `category.move` (BillieCommand::Registry) reach a person through this, exactly like every other
   * registered command — no second, page-specific command engine. Optional in the type (a future
   * non-web CategoriesBackend might not have a live HTTP command surface to wire); the website
   * implementation always provides it. See CategoriesAssistant.tsx for how it drives interpret/clarify/
   * confirm/undo through the shared `reduce`/`INITIAL` state machine instead of a second one.
   */
  command?: CommandClient;
  /** Plain-language Q&A (Ask Billie), always available. */
  ask(text: string, onToken: (chunk: string) => void, signal?: AbortSignal): Promise<void>;
}
