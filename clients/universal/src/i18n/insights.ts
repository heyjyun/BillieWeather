// AI Insight 2.0 card and feedback copy for the desktop app. English only for now — follow
// clients/universal/scripts/sync-rails-translations.rb / the pattern in askBillie.ts to add the other
// 5 locales (es/ja/ko/zh-CN/zh-TW) before this ships to non-English users.
import { useI18n, type Locale } from "./index";

export interface InsightsCopy {
  forYou: string;
  history: string;
  learning: string;
  empty: string;
  whyAmISeeingThis: string;
  reviewAction: string;
  later: string;
  dismiss: string;
  helpful: string;
  notHelpful: string;
  changeRating: string;
  withdrawRating: string;
  addDetail: string;
  notePlaceholder: string;
  submit: string;
  cancel: string;
  confidenceUnavailable: string;
  freshnessAsOf: string;
  priority: {high: string; medium: string; low: string};
  learningConfirmedTitle: string;
  learningPendingTitle: string;
  learningHistoryTitle: string;
  learningEmpty: string;
  learningReject: string;
  learningFeedbackSummary: string;
  positiveReasons: Record<string, string>;
  negativeReasons: Record<string, string>;
}

const en: InsightsCopy = {
  forYou: "For You",
  history: "History",
  learning: "Learning",
  empty: "No insights yet. Check back after your next import or budget update.",
  whyAmISeeingThis: "Why am I seeing this?",
  reviewAction: "Review",
  later: "Later",
  dismiss: "Dismiss",
  helpful: "Helpful",
  notHelpful: "Not helpful",
  changeRating: "Change your feedback",
  withdrawRating: "Withdraw feedback",
  addDetail: "Add detail (optional)",
  notePlaceholder: "Anything else to add?",
  submit: "Submit feedback",
  cancel: "Cancel",
  confidenceUnavailable: "",
  freshnessAsOf: "As of",
  priority: {high: "High priority", medium: "Medium priority", low: "Low priority"},
  learningConfirmedTitle: "What Billie has confirmed",
  learningPendingTitle: "Still learning",
  learningHistoryTitle: "Learning history",
  learningEmpty: "Billie hasn't learned anything from your transactions yet.",
  learningReject: "This isn't right",
  learningFeedbackSummary: "Insight feedback",
  positiveReasons: {
    accurate_information: "Accurate information",
    relevant_to_my_goals: "Relevant to my goals",
    actionable_advice: "Actionable advice",
    new_information: "New information",
    clear_explanation: "Clear explanation",
    other: "Other",
  },
  negativeReasons: {
    incorrect_information: "Incorrect information",
    not_relevant_to_me: "Not relevant to me",
    already_knew_this: "Already knew this",
    unrealistic_suggestion: "Unrealistic suggestion",
    too_repetitive: "Too repetitive",
    poor_timing: "Poor timing",
    unclear_explanation: "Unclear explanation",
    other: "Other",
  },
};

export const insightsMessages: Partial<Record<Locale, InsightsCopy>> = {en};

export function useInsightsCopy(): InsightsCopy {
  const {locale} = useI18n();
  return insightsMessages[locale as Locale] ?? en;
}
