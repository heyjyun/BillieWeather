import { useAccount } from "../hooks/useAccount";
import { useAskBillieCopy } from "../i18n/askBillie";
import { Conversation } from "./AskBilliePanel";

/**
 * The Budgets page's persistent "Plan with Billie" panel (spec §3.2): the same Ask Billie conversation
 * as the floating widget, embedded inline in the page instead of floating in a corner. It is the
 * server's real BillieWeather AI — answers to informational questions ("How much can I afford to
 * spend?") work today; turning a reply into an actual budget draft (§9.4/§9.5) is not wired yet (see
 * docs/progress/BUDGET_ENGINE.md) because the billie_command action pipeline is claimed by another
 * session. This component does not fake that part — it only embeds the conversation.
 */
export function PlanWithBillie({ heading, placeholder, suggestions }: { heading: string; placeholder: string; suggestions: readonly string[] }) {
  const { getToken, offline } = useAccount();
  const t = useAskBillieCopy();
  const token = offline ? null : getToken?.() ?? null;
  const copy = { ...t, placeholder };
  return (
    <section className="bw-panel abw bw-plan-with-billie" aria-labelledby="plan-with-billie-heading">
      <h2 id="plan-with-billie-heading">{heading}</h2>
      <div className="abw-panel">
        <div className="abw-body">
          {token ? <Conversation token={token} active t={copy} suggestions={suggestions} /> : <p className="abw-status" role="status">{t.offline}</p>}
        </div>
      </div>
    </section>
  );
}
