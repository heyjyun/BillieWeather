import type {InsightCardData} from "./types";

export const INSIGHT_GROUPS = ["priority", "actionable", "recommendations", "risksAndOpportunities", "trends"] as const;
export type InsightGroup = (typeof INSIGHT_GROUPS)[number];

// First match wins, so every card lands in exactly one group and the summary counts always equal what
// each section shows. Derived only from fields the server already sends — never from free-text kind.
export function groupOf(card: InsightCardData): InsightGroup {
  if (card.priority === "high") return "priority";
  if (card.recommended_action?.steps?.length) return "actionable";
  if (card.recommended_action) return "recommendations";
  if (card.impact.direction === "risk" || card.impact.direction === "savings") return "risksAndOpportunities";
  return "trends";
}

export function groupCards(cards: InsightCardData[]): {group: InsightGroup; cards: InsightCardData[]}[] {
  const buckets = new Map<InsightGroup, InsightCardData[]>();
  for (const card of cards) {
    const group = groupOf(card);
    buckets.set(group, [...(buckets.get(group) ?? []), card]);
  }
  return INSIGHT_GROUPS.filter((g) => buckets.has(g)).map((group) => ({group, cards: buckets.get(group)!}));
}
