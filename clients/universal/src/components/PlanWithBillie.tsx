import { useAccount } from "../hooks/useAccount";
import { useAskBillieCopy } from "../i18n/askBillie";
import type { BudgetDraftBackend } from "../services/budgetDrafts";
import { Conversation } from "./AskBilliePanel";
import { BudgetDraftWorkspace } from "./BudgetDraftWorkspace";

/**
 * The Budgets page's persistent "Plan with Billie" panel (spec §3.2): the same shared Ask Billie
 * Conversation as the floating widget (used as-is, never forked), embedded inline, plus — when the page
 * passes a `draftBackend` — the editable budget draft workspace (§9.4/§9.5): saved drafts (including the
 * ones Billie prepares through the shared Billie Command pipeline), editing with instant totals, the
 * server-side check and impact preview, explicit confirmation, reject and undo.
 *
 * `draftBackend` is optional so existing mounts keep working. Only website-ledger clients pass one
 * (web/budgetDraftsBackend.ts `httpBudgetDraftBackend({ base: "/app/budget_drafts" })`); desktop apps keep
 * their local SQLite ledger and must not write budgets to the cloud from here.
 */
export function PlanWithBillie({ heading, placeholder, suggestions, seed = null, onSeedUsed, draftBackend, onDraftsChanged }: {
  heading: string; placeholder: string; suggestions: readonly string[];
  /** A template's "Ask Billie" action or similar (BudgetsHome's `seed`/`onSeedUsed`, §5.2.7): pre-fills
   * the embedded conversation's compose box instead of silently doing nothing (desktop apps have no
   * second, global Ask Billie panel to hand the question to, unlike the website's Plan with Billie). */
  seed?: string | null; onSeedUsed?: () => void;
  draftBackend?: BudgetDraftBackend; onDraftsChanged?: () => void;
}) {
  const { getToken, offline } = useAccount();
  const t = useAskBillieCopy();
  const token = offline ? null : getToken?.() ?? null;
  const copy = { ...t, placeholder };
  return (
    <section className="bw-panel abw bw-plan-with-billie" aria-labelledby="plan-with-billie-heading">
      <h2 id="plan-with-billie-heading">{heading}</h2>
      <div className="abw-panel">
        <div className="abw-body">
          {token ? <Conversation token={token} active t={copy} suggestions={suggestions} seed={seed} onSeedUsed={onSeedUsed} /> : <p className="abw-status" role="status">{t.offline}</p>}
        </div>
      </div>
      {draftBackend && <BudgetDraftWorkspace backend={draftBackend} onChanged={onDraftsChanged} />}
    </section>
  );
}
