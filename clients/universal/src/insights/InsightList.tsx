import type {ReactNode} from "react";
import type {InsightCardData} from "./types";
import type {InsightsCopy} from "../i18n/insights";
import {groupCards, type InsightGroup} from "./groups";

interface Props {
  view: "for_you" | "history";
  cards: InsightCardData[] | null;
  copy: InsightsCopy;
  renderCard: (card: InsightCardData) => ReactNode;
  /** Opens the page's one Ask Billie conversation (the global panel) — never a second chat here. */
  onAskBillie?: () => void;
}

const headingId = (group: InsightGroup) => `fic-group-${group}`;

function jumpTo(group: InsightGroup) {
  const heading = document.getElementById(headingId(group));
  heading?.scrollIntoView?.({behavior: "smooth", block: "start"});
  heading?.focus({preventScroll: true});
}

/** The For You / History card area, shared by Desktop (pages/Insights.tsx) and Web (web/insights.tsx)
 * so both surfaces render the same hierarchy. For You is grouped (see groups.ts); History stays one
 * chronological list, since its job is "what did Billie tell me", not "what needs attention". */
export function InsightList({view, cards, copy, renderCard, onAskBillie}: Props) {
  if (cards === null) return <p className="bw-caption fic-status" role="status">{copy.loading}</p>;

  if (cards.length === 0) {
    return (
      <div className="fic-empty">
        <p className="fic-empty-title">{copy.empty}</p>
        {view === "for_you" ? (
          <>
            <p className="bw-caption">{copy.emptyHint}</p>
            {onAskBillie ? <button type="button" className="bw-button bw-button-dark" onClick={onAskBillie}>{copy.askBillie}</button> : null}
          </>
        ) : null}
      </div>
    );
  }

  if (view === "history") return <div className="fic-card-list">{cards.map(renderCard)}</div>;

  const groups = groupCards(cards);
  return (
    <>
      {groups.length > 1 ? (
        // With a single group the tiles would only repeat that section's heading, so they're omitted.
        <section className="bw-metrics fic-summary" aria-label={copy.summaryTitle}>
          {groups.map(({group, cards: inGroup}) => (
            <button key={group} type="button" className="bw-metric fic-summary-tile" onClick={() => jumpTo(group)}>
              <span>{copy.groups[group]}</span>
              <strong>{inGroup.length}</strong>
            </button>
          ))}
        </section>
      ) : null}
      {groups.map(({group, cards: inGroup}) => (
        <section key={group} className={`fic-group fic-group-${group}`} aria-labelledby={headingId(group)}>
          <h2 id={headingId(group)} tabIndex={-1}>{copy.groups[group]}</h2>
          <div className="fic-card-list">{inGroup.map(renderCard)}</div>
        </section>
      ))}
    </>
  );
}
