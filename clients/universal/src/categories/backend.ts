// The Categories page backend contract. The website (web/categoriesBackend.ts) implements this against
// Rails JSON endpoints; same split as clients/universal/src/recurring/backend.ts vs
// web/recurringBackend.ts. A desktop implementation is not part of this pass (clients/universal/src/
// pages/Categories.tsx keeps its own Tauri-local implementation; see docs note in CategoriesPage.tsx).
import type { CategoryNode, CategoryRow, Filters, Proposal, ReviewRow, SuggestionRow, TagRow, TransactionRow } from "./model";

export class BackendError extends Error {
  constructor(readonly code: "network" | "timeout" | "invalid" | "failed" | "not_found" | "unavailable", readonly status?: number) {
    super(code);
    this.name = "BackendError";
  }
}

/** A generic, not-yet-committed action preview from the Billie Command engine (see RecurringAssistant /
 * CategoriesAssistant for why this stays optional and undefined for now). */
export interface CommandPreview {
  executionId: string;
  card: { type: string; label?: string; changes?: Array<{ field: string; before?: unknown; after?: unknown }>; [key: string]: unknown } | null;
  requiresConfirmation: boolean;
}

export interface TreeData { tree: CategoryNode[]; categoryRows: CategoryRow[]; uncategorizedCount: number; proposals: Proposal[] }

export interface AiPreviewResult { rows: SuggestionRow[]; sent: number; remaining: number; proposals: number; model: string; usageEventId: string | null }
export interface AiApplyResult { updated: number; batchId: string | null }

export interface CategoriesBackend {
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
  acceptReview(id: string, category: string): Promise<void>;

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
   * Natural-language action preview/execute, through the same Billie Command engine as the global
   * assistant. `undefined` for this page: BillieCommand::Registry already has category.create/rename/
   * move registered and committed, but wiring the full interpret→confirm protocol (events, clarification,
   * confirmation tokens) into this generic {executionId, card, requiresConfirmation} contract was not
   * completed this pass — see CategoriesAssistant.tsx's header comment for the full reasoning. Matches
   * RecurringAssistant's own degrade-to-Q&A-only default.
   */
  command?: {
    preview(text: string): Promise<CommandPreview>;
    confirm(executionId: string): Promise<void>;
  };
  /** Plain-language Q&A (Ask Billie), always available. */
  ask(text: string, onToken: (chunk: string) => void, signal?: AbortSignal): Promise<void>;
}
