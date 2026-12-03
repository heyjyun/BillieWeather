import {useEffect, useState} from "react";
import type {InsightsCopy} from "../i18n/insights";
import type {InsightsClient, LearningOverview} from "./types";

interface Props {
  client: InsightsClient | null;
  copy: InsightsCopy;
}

/** Learning Center (AI Insight 2.0 §7): confirmed knowledge and pending candidates are rendered in
 * disjoint sections on purpose — see Finance::LearningCenter's doc comment. There is deliberately no
 * "confirm" action: a candidate only becomes confirmed knowledge after independent evidence
 * accumulates on its own (Finance::Knowledge.usable?), never from a single UI click. */
export function LearningPanel({client, copy}: Props) {
  const [overview, setOverview] = useState<LearningOverview | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!client) return;
    void client.getLearning().then(
      (result) => { if (!cancelled) setOverview(result); },
      () => { if (!cancelled) setUnavailable(true); },
    );
    return () => { cancelled = true; };
  }, [client]);

  async function reject(matchKey: string) {
    if (!client) return;
    const result = await client.rejectCandidate(matchKey);
    setOverview(result);
  }

  if (unavailable) return <p className="bw-caption">{copy.empty}</p>;
  if (!overview) return <p className="bw-caption" role="status">…</p>;

  const hasAnything = overview.confirmed_knowledge.length > 0 || overview.pending_candidates.length > 0;

  return (
    <div className="fic-learning">
      {!hasAnything ? <p className="bw-caption">{copy.learningEmpty}</p> : null}

      {overview.confirmed_knowledge.length > 0 ? (
        <section className="fic-learning-section" aria-labelledby="fic-learning-confirmed">
          <h2 id="fic-learning-confirmed" className="bw-caption">{copy.learningConfirmedTitle}</h2>
          <ul className="fic-learning-list">
            {overview.confirmed_knowledge.map((item) => (
              <li key={item.match_key}>
                <strong>{item.match_key}</strong> → {item.category}
                <p className="bw-caption">{item.provenance}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {overview.pending_candidates.length > 0 ? (
        <section className="fic-learning-section" aria-labelledby="fic-learning-pending">
          <h2 id="fic-learning-pending" className="bw-caption">{copy.learningPendingTitle}</h2>
          <ul className="fic-learning-list">
            {overview.pending_candidates.map((item) => (
              <li key={item.match_key}>
                <strong>{item.match_key}</strong> → {item.category}
                <p className="bw-caption">{item.provenance}</p>
                <button type="button" className="bw-chat-clear" onClick={() => void reject(item.match_key)}>
                  {copy.learningReject}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="fic-learning-section" aria-labelledby="fic-learning-feedback">
        <h2 id="fic-learning-feedback" className="bw-caption">{copy.learningFeedbackSummary}</h2>
        <p>
          {copy.helpful}: {overview.insight_feedback_summary.helpful} · {copy.notHelpful}: {overview.insight_feedback_summary.not_helpful}
        </p>
      </section>

      {overview.learning_history.length > 0 ? (
        <section className="fic-learning-section" aria-labelledby="fic-learning-history">
          <h2 id="fic-learning-history" className="bw-caption">{copy.learningHistoryTitle}</h2>
          <ul className="fic-learning-list">
            {overview.learning_history.map((item, index) => (
              <li key={`${item.match_key}-${item.version}-${index}`}>
                <span className="bw-caption">{new Date(item.occurred_at).toLocaleDateString()}</span> {item.match_key}
                {item.category ? ` → ${item.category}` : ""} ({item.state})
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
