// The Categories page (spec items 1–12): a compact header with a single "Manage Categories & Tags"
// dialog (ManageCategoriesDialog) replacing the old always-visible AI panel and add-category form; a
// CategoriesAssistant (Q&A-only — see its header comment); a compact review bar with "Review"
// (ReviewPanel, real-data-only) and "AI Suggestions" (SuggestionsPanel, preview-before-apply); a
// Donut/Bar/Tags view switcher remembering the last choice in localStorage; compact horizontal filters
// (date range, accounts, type, depth-controlled category, tags, merchant, project, currency); a
// hierarchical category tree (arbitrary depth, collapsed past 2 levels by default); and a same-page
// drill-down detail card. clients/universal/src/pages/Categories.tsx (the Tauri desktop page) is a
// separate implementation and is not touched by this pass — this component and its backend only serve
// the standalone website bundle (web/categories.tsx).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CategoriesBackend } from "./backend";
import {
  EMPTY_FILTERS, type CategoryNode, type CategoryRow, type Direction, type Filters, type Proposal,
  type ReviewRow, type SuggestionRow, type TagRow, type TransactionRow, type ViewStyle,
  type AccountOption, type MerchantOption, type ProjectOption,
} from "./model";
import { CategoriesDonut, CategoriesBar } from "./CategoriesCharts";
import { TagsView } from "./TagsView";
import { ReviewPanel } from "./ReviewPanel";
import { SuggestionsPanel } from "./SuggestionsPanel";
import { StandingRules } from "./StandingRules";
import { ManageCategoriesDialog } from "./ManageCategoriesDialog";
import { CategoriesAssistant } from "./CategoriesAssistant";
import { CategoriesEmptyState } from "./CategoriesEmptyState";
import { pageCopy, fill } from "./categoriesMessages";
import "./categories.css";

export interface PageData {
  tree: CategoryNode[];
  categoryRows: CategoryRow[];
  uncategorizedCount: number;
  proposals: Proposal[];
  missingSuggestions: number;
  aiAvailable: boolean;
  reportCurrency: string;
  reviewCount: number;
  locale: string;
  today: string;
  accounts: AccountOption[];
  merchants: MerchantOption[];
  projects: ProjectOption[];
  tags: TagRow[];
}

const VIEW_KEY = "billie.categories.view";

function flatten(nodes: CategoryNode[]): CategoryNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

function useMoney(locale: string) {
  const cache = useMemo(() => new Map<string, Intl.NumberFormat>(), [locale]);
  return useCallback((amount: number | string, currency: string | null) => {
    const n = typeof amount === "string" ? Number(amount) : amount;
    if (!currency) return new Intl.NumberFormat(locale).format(n);
    let f = cache.get(currency);
    if (!f) { try { f = new Intl.NumberFormat(locale, { style: "currency", currency }); } catch { f = new Intl.NumberFormat(locale); } cache.set(currency, f); }
    return f.format(n);
  }, [locale, cache]);
}

function CategoryTreeRow({ node, c, money, currency, onSelect }: {
  node: CategoryNode; c: ReturnType<typeof pageCopy>; money: (a: number | string, cur: string | null) => string; currency: string; onSelect: (name: string) => void;
}) {
  const row = (
    <div className="cat-tree-row">
      <button type="button" className="cat-tree-name" onClick={() => onSelect(node.name)}>
        {"— ".repeat(Math.max(0, node.depth))}{node.name}
        {node.custom && <small className="cat-tree-custom"> *</small>}
      </button>
      <span className="cat-tree-stats">
        <span>{fill(c.detail.count, { count: node.count })}</span>
        <strong>{money(node.spent, currency)}</strong>
        {node.share !== null && <span className="bw-caption">{Math.round(node.share * 100)}%</span>}
      </span>
    </div>
  );
  if (node.children.length === 0) return <li>{row}</li>;
  // Depth 0/1 expanded by default (collapsed past 2 levels), expandable via native <details> (spec item 7).
  return (
    <li>
      <details open={node.depth < 1}>
        <summary>{row}</summary>
        <ul className="cat-tree-children">
          {node.children.map((child) => <CategoryTreeRow key={child.id ?? child.name} node={child} c={c} money={money} currency={currency} onSelect={onSelect} />)}
        </ul>
      </details>
    </li>
  );
}

function ProposalRow({ proposal, c, onApprove, onDismiss }: {
  proposal: Proposal; c: ReturnType<typeof pageCopy>; onApprove: (name: string) => void; onDismiss: () => void;
}) {
  const [name, setName] = useState(proposal.name);
  return (
    <li className="cat-proposal-row">
      <span><strong>{proposal.parentName} › </strong><input value={name} onChange={(e) => setName(e.target.value)} /></span>
      <span className="bw-caption">{proposal.examples.join(", ")} ({proposal.count})</span>
      <span className="bw-heading-actions">
        <button type="button" className="bw-button bw-button-small bw-button-dark" disabled={!name.trim()} onClick={() => onApprove(name.trim())}>{c.manageDialog.add}</button>
        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={onDismiss}>{c.review.dismiss}</button>
      </span>
    </li>
  );
}

export function CategoriesPage({ initial, backend }: { initial: PageData; backend: CategoriesBackend }) {
  const c = pageCopy(initial.locale);
  const money = useMoney(initial.locale);

  const [tree, setTree] = useState(initial.tree);
  const [categoryRows, setCategoryRows] = useState(initial.categoryRows);
  const [uncategorizedCount, setUncategorizedCount] = useState(initial.uncategorizedCount);
  const [tags, setTags] = useState(initial.tags);
  const [reviewCount, setReviewCount] = useState(initial.reviewCount);

  const [manageOpen, setManageOpen] = useState(false);

  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewRows, setReviewRows] = useState<ReviewRow[] | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);

  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestPreview, setSuggestPreview] = useState<Awaited<ReturnType<CategoriesBackend["aiPreview"]>> | null>(null);
  const [suggestBusy, setSuggestBusy] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);

  // Billie's proposed new subcategories from an earlier AI run (stored server-side as pending
  // Finance::CategoryProposal rows) — its own approve/dismiss review, separate from the per-transaction
  // "AI Suggestions" panel above (spec item 2's preview-before-apply covers categorizing existing
  // transactions; this covers Billie proposing a category that doesn't exist yet).
  const [proposals, setProposals] = useState(initial.proposals);

  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [rows, setRows] = useState<TransactionRow[]>([]);
  const [loadingRows, setLoadingRows] = useState(false);
  const reloadToken = useRef(0);

  const [viewStyle, setViewStyle] = useState<ViewStyle>(() => {
    try { return (localStorage.getItem(VIEW_KEY) as ViewStyle) || "donut"; } catch { return "donut"; }
  });
  const setView = (v: ViewStyle) => { setViewStyle(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* storage unavailable */ } };

  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [tagMulti, setTagMulti] = useState<string[]>([]);

  const reload = useCallback(async (next: Filters) => {
    const token = ++reloadToken.current;
    setLoadingRows(true);
    try {
      const result = await backend.transactions(next);
      if (token === reloadToken.current) setRows(result.rows);
    } finally {
      if (token === reloadToken.current) setLoadingRows(false);
    }
  }, [backend]);

  useEffect(() => { void reload(filters); }, [filters, reload]);

  const refreshTree = useCallback(async () => {
    const data = await backend.tree();
    setTree(data.tree);
    setCategoryRows(data.categoryRows);
    setUncategorizedCount(data.uncategorizedCount);
    setProposals(data.proposals);
    await reload(filters);
  }, [backend, filters, reload]);

  const refreshTags = useCallback(async () => { setTags(await backend.tags()); }, [backend]);

  const approveProposal = async (proposal: Proposal, name: string) => {
    await backend.approveProposal(proposal.id, name);
    setProposals((list) => list.filter((p) => p.id !== proposal.id));
    await refreshTree();
  };
  const dismissProposal = async (proposal: Proposal) => {
    await backend.dismissProposal(proposal.id);
    setProposals((list) => list.filter((p) => p.id !== proposal.id));
  };

  const selectCategory = (name: string) => {
    setSelectedCategory(name);
    setFilters((f) => ({ ...f, category: name }));
  };

  const openReview = async () => {
    setReviewOpen(true);
    setSuggestOpen(false);
    if (!reviewRows) setReviewRows(await backend.reviewQueue());
  };
  const acceptReview = async (id: string, category: string) => {
    setReviewBusy(true);
    try {
      await backend.acceptReview(id, category);
      setReviewRows((list) => list?.filter((row) => row.id !== id) ?? null);
      setReviewCount((n) => Math.max(0, n - 1));
      setUncategorizedCount((n) => Math.max(0, n - 1));
      await reload(filters);
    } finally {
      setReviewBusy(false);
    }
  };
  // Dismiss/Later/Reject (model spec's other three review outcomes — see backend.ts): none of them
  // change the transaction's own category, so unlike Apply above, `uncategorizedCount` is left alone —
  // only which rows this person still has to look at today changes, durably (server-backed) now instead
  // of resetting on reload.
  const leaveReviewQueue = async (id: string, send: () => Promise<void>) => {
    setReviewBusy(true);
    try {
      await send();
      setReviewRows((list) => list?.filter((row) => row.id !== id) ?? null);
      setReviewCount((n) => Math.max(0, n - 1));
    } finally {
      setReviewBusy(false);
    }
  };
  const dismissReview = (id: string) => leaveReviewQueue(id, () => backend.dismissReview(id));
  const laterReview = (id: string) => leaveReviewQueue(id, () => backend.laterReview(id));
  const rejectReview = (id: string) => leaveReviewQueue(id, () => backend.rejectReview(id));

  const openSuggestions = () => { setSuggestOpen(true); setReviewOpen(false); setSuggestError(null); };
  const runAiPreview = async () => {
    setSuggestBusy(true);
    setSuggestError(null);
    try {
      setSuggestPreview(await backend.aiPreview(true));
    } catch (err) {
      setSuggestError(err instanceof Error ? err.message : String(err));
    } finally {
      setSuggestBusy(false);
    }
  };
  const editSuggestionRow = (index: number, category: string) => {
    setSuggestPreview((preview) => {
      if (!preview) return preview;
      const next = preview.rows.slice();
      next[index] = { ...next[index], category };
      return { ...preview, rows: next };
    });
  };
  const applySuggestions = async (selected: SuggestionRow[]) => {
    if (!suggestPreview) return;
    setSuggestBusy(true);
    setSuggestError(null);
    try {
      await backend.aiApply(selected, suggestPreview.model, suggestPreview.usageEventId);
      setSuggestPreview(null);
      setSuggestOpen(false);
      await refreshTree();
    } catch (err) {
      setSuggestError(err instanceof Error ? err.message : String(err));
    } finally {
      setSuggestBusy(false);
    }
  };

  const names = useMemo(() => flatten(tree), [tree]);
  const [maxDepth, setMaxDepth] = useState(2);

  const setTagMode = (mode: Filters["tagMode"]) => setFilters((f) => ({ ...f, tagMode: mode }));
  const toggleTag = (tag: string) => {
    setTagMulti((list) => {
      const next = list.includes(tag) ? list.filter((t) => t !== tag) : [...list, tag];
      setFilters((f) => ({ ...f, tags: next }));
      return next;
    });
  };

  const resetFilters = () => { setFilters(EMPTY_FILTERS); setTagMulti([]); setSelectedCategory(null); };

  const detailRow = selectedCategory ? categoryRows.find((r) => r.name === selectedCategory) ?? null : null;
  const detailTransactions = selectedCategory ? rows.filter((r) => r.category === selectedCategory).slice(0, 20) : [];

  const showEmptyState = tree.length === 0 || (categoryRows.every((r) => r.count === 0) && uncategorizedCount === 0);

  return (
    <div className="cat-page">
      <header className="bw-page-heading">
        <div>
          <h1>{c.title}</h1>
          <p className="bw-page-subtitle">{c.subtitle}</p>
        </div>
        <div className="bw-heading-actions">
          <button type="button" className="bw-button bw-button-dark" onClick={() => setManageOpen(true)}>{c.manage}</button>
        </div>
      </header>

      {backend.standingRules && <StandingRules backend={backend.standingRules} locale={initial.locale} changed={() => { void refreshTree(); void refreshTags(); }} />}
      <CategoriesAssistant c={c} backend={backend} locale={initial.locale} onActionCommitted={() => void refreshTree()} />

      {reviewCount > 0 && (
        <div className="bw-panel cat-context-bar">
          <span>{fill(c.reviewBar.label, { count: reviewCount })}</span>
          <span className="bw-heading-actions">
            <button type="button" className="bw-button bw-button-small bw-button-dark" onClick={() => void openReview()}>{c.reviewBar.review}</button>
            <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={openSuggestions}>{c.reviewBar.aiSuggestions}</button>
          </span>
        </div>
      )}

      {reviewOpen && (
        <ReviewPanel rows={reviewRows} tree={tree} c={c} money={money} busy={reviewBusy}
          onAccept={(id, category) => void acceptReview(id, category)}
          onDismiss={(id) => void dismissReview(id)}
          onLater={(id) => void laterReview(id)}
          onReject={(id) => void rejectReview(id)}
          onClose={() => setReviewOpen(false)} />
      )}

      {suggestOpen && (
        <SuggestionsPanel preview={suggestPreview} tree={tree} c={c} aiAvailable={initial.aiAvailable}
          serviceName="your AI provider" maxItems={150} busy={suggestBusy} error={suggestError}
          onConsent={() => void runAiPreview()} onEditRow={editSuggestionRow} onToggleRow={() => {}}
          onApply={(selected) => void applySuggestions(selected)} onClose={() => { setSuggestOpen(false); setSuggestPreview(null); }} />
      )}

      {proposals.length > 0 && (
        <section className="bw-panel cat-proposals" aria-label={c.suggestions.proposalsNote}>
          <p>{fill(c.suggestions.proposalsNote, { count: proposals.length })}</p>
          <ul>
            {proposals.map((proposal) => (
              <ProposalRow key={proposal.id} proposal={proposal} c={c} onApprove={(name) => void approveProposal(proposal, name)} onDismiss={() => void dismissProposal(proposal)} />
            ))}
          </ul>
        </section>
      )}

      <div className="bw-filter-bar cat-filter-bar">
        <label>{c.filters.dateFrom}<input type="date" value={filters.dateFrom ?? ""} onChange={(e) => setFilters((f) => ({ ...f, dateFrom: e.target.value || null }))} /></label>
        <label>{c.filters.dateTo}<input type="date" value={filters.dateTo ?? ""} onChange={(e) => setFilters((f) => ({ ...f, dateTo: e.target.value || null }))} /></label>
        <select multiple value={filters.accountIds} onChange={(e) => setFilters((f) => ({ ...f, accountIds: Array.from(e.target.selectedOptions, (o) => o.value) }))} aria-label={c.filters.account}>
          {initial.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <select value={filters.type} onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value as Direction }))} aria-label={c.filters.type}>
          {(["all", "income", "expense", "transfer"] as Direction[]).map((d) => <option key={d} value={d}>{c.direction[d]}</option>)}
        </select>
        <select value={filters.category ?? ""} onChange={(e) => { setFilters((f) => ({ ...f, category: e.target.value || null })); setSelectedCategory(e.target.value || null); }} aria-label={c.filters.category}>
          <option value="">{c.filters.category}</option>
          {names.filter((n) => n.depth < maxDepth).map((n) => <option key={n.id ?? n.name} value={n.name}>{"— ".repeat(n.depth)}{n.name}</option>)}
        </select>
        <button type="button" className="bw-link-button" onClick={() => setMaxDepth((d) => (d >= 8 ? 2 : d + 2))}>
          {maxDepth >= 8 ? c.filters.collapse : c.filters.expand}
        </button>
        <details className="cat-filter-more">
          <summary>{c.filters.toggle}</summary>
          <div className="cat-filter-more-grid">
            <div className="cat-tag-filter">
              {tags.map((tag) => (
                <label key={tag.id} className="bw-checkbox-inline">
                  <input type="checkbox" checked={tagMulti.includes(tag.name)} onChange={() => toggleTag(tag.name)} /> {tag.name}
                </label>
              ))}
              <span className="bw-segmented">
                <button type="button" aria-current={filters.tagMode === "any"} onClick={() => setTagMode("any")}>{c.filters.tagModeAny}</button>
                <button type="button" aria-current={filters.tagMode === "all"} onClick={() => setTagMode("all")}>{c.filters.tagModeAll}</button>
              </span>
            </div>
            <select value={filters.merchantId ?? ""} onChange={(e) => setFilters((f) => ({ ...f, merchantId: e.target.value || null }))} aria-label={c.filters.merchant}>
              <option value="">{c.filters.merchant}</option>
              {initial.merchants.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <select value={filters.projectId ?? ""} onChange={(e) => setFilters((f) => ({ ...f, projectId: e.target.value || null }))} aria-label={c.filters.project}>
              <option value="">{c.filters.project}</option>
              {initial.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select value={filters.currency ?? ""} onChange={(e) => setFilters((f) => ({ ...f, currency: e.target.value || null }))} aria-label={c.filters.currency}>
              <option value="">{c.filters.currency}</option>
              {[...new Set(initial.accounts.map((a) => a.currency))].map((cur) => <option key={cur} value={cur}>{cur}</option>)}
            </select>
            <button type="button" onClick={resetFilters}>{c.filters.reset}</button>
          </div>
        </details>
      </div>

      <nav className="bw-segmented cat-view-nav" aria-label="View">
        {(["donut", "bar", "tags"] as ViewStyle[]).map((v) => (
          <button type="button" key={v} aria-current={viewStyle === v} className={viewStyle === v ? "is-active" : undefined} onClick={() => setView(v)}>
            {c.views[v]}
          </button>
        ))}
      </nav>

      {showEmptyState ? (
        <CategoriesEmptyState c={c} onAddFirst={() => setManageOpen(true)} />
      ) : loadingRows ? (
        <p className="bw-caption">{c.assistant.thinking}</p>
      ) : viewStyle === "donut" ? (
        <CategoriesDonut rows={rows} c={c} money={money} currency={initial.reportCurrency} onSelect={selectCategory} />
      ) : viewStyle === "bar" ? (
        <CategoriesBar rows={rows} c={c} money={money} currency={initial.reportCurrency} onSelect={selectCategory} />
      ) : (
        <TagsView rows={rows} c={c} money={money} currency={initial.reportCurrency} onSelectTag={(tag) => toggleTag(tag)} />
      )}

      <section className="bw-panel cat-tree-section" aria-label={c.filters.category}>
        <ul className="cat-tree-root">
          {tree.map((node) => <CategoryTreeRow key={node.id ?? node.name} node={node} c={c} money={money} currency={initial.reportCurrency} onSelect={selectCategory} />)}
        </ul>
      </section>

      {selectedCategory && detailRow && (
        <section className="bw-panel cat-detail" aria-label={c.detail.eyebrow}>
          <div className="bw-panel-heading">
            <div>
              <span className="bw-eyebrow">{c.detail.eyebrow}</span>
              <h2>{selectedCategory}</h2>
              <p>{fill(c.detail.count, { count: detailRow.count })} — {money(detailRow.spent, initial.reportCurrency)}</p>
            </div>
            <span className="bw-heading-actions">
              <a className="bw-button bw-button-outline" href={backend.openInTransactionsUrl(selectedCategory)}>{c.detail.openInTransactions}</a>
              <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => setSelectedCategory(null)}>{c.detail.close}</button>
            </span>
          </div>
          {detailTransactions.length === 0 ? (
            <p className="bw-empty-state">{c.detail.noTransactions}</p>
          ) : (
            <ul className="cat-detail-list">
              {detailTransactions.map((row) => (
                <li key={row.id} className="cat-detail-row">
                  <span>{row.bookedOn} · {row.description}</span>
                  <strong>{money(row.amount, row.currency)}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {manageOpen && (
        <ManageCategoriesDialog tree={tree} tags={tags} c={c} backend={backend}
          onChanged={() => { void refreshTree(); void refreshTags(); }} onClose={() => setManageOpen(false)} />
      )}
    </div>
  );
}
