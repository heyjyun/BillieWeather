// Budget Template Library (docs/architecture/budget-engine.md §5). A structured, extensible catalog —
// adding a template is a data entry here, never a new UI implementation. Search is deterministic
// keyword/synonym matching (System 0): no model call, so it never fabricates a template that doesn't
// exist. User-created personal templates (spec §5.4) are not modeled here yet — they need
// `finance_budget_templates` rows, which are queued behind the `db/schema.rb` claim (see the progress
// tracker); this file is the system catalog only.
import type { BudgetMethod } from "../ledger/domain";

/** A template's recommended cadence — a hint only (§7 lists the full set the eventual Budget Period UI
 * should offer). It is wider than the `BudgetPeriod` the current `Finance::Budget` model enforces
 * (month/year only); a template may recommend "quarter" long before the schema supports it. */
export type RecommendedPeriod = "daily" | "weekly" | "biweekly" | "month" | "quarter" | "year" | "custom_range" | "one_time" | "until_goal_reached";

export type TemplateCategory =
  | "personal_household"
  | "travel"
  | "shopping"
  | "life_events"
  | "financial_goals"
  | "education"
  | "health_wellness"
  | "transportation"
  | "business_freelance"
  | "projects"
  | "custom";

export const TEMPLATE_CATEGORIES: TemplateCategory[] = [
  "personal_household",
  "travel",
  "shopping",
  "life_events",
  "financial_goals",
  "education",
  "health_wellness",
  "transportation",
  "business_freelance",
  "projects",
  "custom",
];

export interface BudgetTemplate {
  id: string;
  category: TemplateCategory;
  /** English canonical name; the UI resolves a localized label via `m.budgets.templates[id]`, falling
   * back to this when a locale hasn't been translated yet (see docs/progress/BUDGET_ENGINE.md). */
  name: string;
  description: string;
  /** Search terms: English synonyms plus a few seeded localized terms; not exhaustive (see §5.2). */
  keywords: string[];
  recommendedMethod: BudgetMethod;
  recommendedPeriod: RecommendedPeriod;
  icon: string;
  /** A human-readable hint only; the actual scope is built in the creation workflow, never inferred silently. */
  recommendedScopeHint?: string;
}

export const BUDGET_TEMPLATES: BudgetTemplate[] = [
  // Personal & Household
  { id: "monthly_living", category: "personal_household", name: "Monthly living expenses", description: "Everything you spend to live day to day, in one place.", keywords: ["monthly", "living", "everyday", "cost of living", "general budget", "月度开支"], recommendedMethod: "category", recommendedPeriod: "month", icon: "home" },
  { id: "household_expenses", category: "personal_household", name: "Household expenses", description: "Shared costs for the home: rent, utilities, groceries.", keywords: ["household", "home", "family budget", "shared expenses", "家庭开支"], recommendedMethod: "category", recommendedPeriod: "month", icon: "home" },
  { id: "groceries", category: "personal_household", name: "Groceries", description: "A simple weekly or monthly cap on food shopping.", keywords: ["groceries", "food", "supermarket", "食品"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "cart" },
  { id: "dining_out", category: "personal_household", name: "Dining & takeout", description: "Restaurants, delivery, and coffee runs.", keywords: ["dining", "restaurants", "takeout", "eating out", "coffee", "外卖"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "wallet" },
  { id: "subscriptions", category: "personal_household", name: "Subscriptions", description: "Streaming, software, and membership fees added up.", keywords: ["subscriptions", "streaming", "memberships", "recurring bills", "订阅"], recommendedMethod: "category", recommendedPeriod: "month", icon: "repeat" },

  // Travel
  { id: "international_trip", category: "travel", name: "International trip", description: "A full trip budget: flights, stay, food, activities, and a buffer.", keywords: ["travel", "international travel", "vacation", "holiday", "trip abroad", "japan trip", "旅行", "旅游"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "plane" },
  { id: "domestic_trip", category: "travel", name: "Domestic trip", description: "A trip within your own country.", keywords: ["domestic travel", "road trip", "weekend trip", "getaway", "staycation", "国内旅行"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "plane" },
  { id: "business_trip", category: "travel", name: "Business trip", description: "Travel for work, with reimbursable categories kept separate.", keywords: ["business travel", "work trip", "conference travel", "出差"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "briefcase" },
  { id: "weekend_getaway", category: "travel", name: "Weekend trip", description: "A short, simple trip budget.", keywords: ["weekend trip", "short trip", "quick getaway", "周末旅行"], recommendedMethod: "simple", recommendedPeriod: "custom_range", icon: "plane" },

  // Shopping
  { id: "general_shopping", category: "shopping", name: "General shopping", description: "A spending cap for everyday shopping.", keywords: ["shopping", "general shopping", "retail", "购物"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "cart" },
  { id: "electronics_purchase", category: "shopping", name: "Electronics purchase", description: "Saving for or planning a specific electronics purchase.", keywords: ["electronics", "laptop", "new laptop", "phone", "gadget", "tech purchase", "笔记本电脑"], recommendedMethod: "goal", recommendedPeriod: "until_goal_reached", icon: "cart" },
  { id: "clothing", category: "shopping", name: "Clothing", description: "Clothes and accessories.", keywords: ["clothing", "clothes", "apparel", "fashion", "服装"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "cart" },
  { id: "holiday_shopping", category: "shopping", name: "Holiday shopping", description: "Gifts and seasonal spending with a firm cap.", keywords: ["holiday shopping", "gifts", "christmas", "seasonal", "节日购物"], recommendedMethod: "envelope", recommendedPeriod: "custom_range", icon: "cart" },
  { id: "major_purchase", category: "shopping", name: "Major purchase", description: "A large, one-off purchase you're saving toward.", keywords: ["major purchase", "big purchase", "furniture", "appliance", "大件购物"], recommendedMethod: "goal", recommendedPeriod: "until_goal_reached", icon: "cart" },

  // Life Events
  { id: "wedding", category: "life_events", name: "Wedding", description: "Plan and track every wedding cost category.", keywords: ["wedding", "marriage", "婚礼", "婚宴"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "heart" },
  { id: "moving", category: "life_events", name: "Moving", description: "Movers, deposits, and setup costs for a move.", keywords: ["moving", "relocation", "new apartment", "搬家"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "home" },
  { id: "home_renovation", category: "life_events", name: "Home renovation", description: "Materials, labor, and a contingency reserve.", keywords: ["renovation", "remodel", "home improvement", "装修"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "home" },
  { id: "new_baby", category: "life_events", name: "New baby", description: "One-time setup plus ongoing costs for a new child.", keywords: ["new baby", "newborn", "baby budget", "新生儿"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "heart" },

  // Financial Goals
  { id: "emergency_fund", category: "financial_goals", name: "Emergency fund", description: "Build a safety net toward a target number of months of expenses.", keywords: ["emergency fund", "safety net", "rainy day fund", "应急基金"], recommendedMethod: "goal", recommendedPeriod: "until_goal_reached", icon: "target" },
  { id: "savings_goal", category: "financial_goals", name: "Savings goal", description: "A general savings target with a deadline.", keywords: ["savings goal", "save money", "nest egg", "储蓄目标"], recommendedMethod: "goal", recommendedPeriod: "until_goal_reached", icon: "target" },
  { id: "debt_repayment", category: "financial_goals", name: "Debt repayment", description: "Pay down a balance on a schedule.", keywords: ["debt repayment", "pay off debt", "loan payoff", "credit card payoff", "还债"], recommendedMethod: "goal", recommendedPeriod: "until_goal_reached", icon: "target" },
  { id: "home_down_payment", category: "financial_goals", name: "Home down payment", description: "Save toward a down payment with a target date.", keywords: ["down payment", "home down payment", "house savings", "首付"], recommendedMethod: "goal", recommendedPeriod: "until_goal_reached", icon: "target" },

  // Education
  { id: "tuition", category: "education", name: "Tuition", description: "Tuition and required fees for a term.", keywords: ["tuition", "school fees", "university", "学费"], recommendedMethod: "simple", recommendedPeriod: "custom_range", icon: "library" },
  { id: "study_abroad", category: "education", name: "Studying abroad", description: "Tuition, travel, housing, and living costs for a program abroad.", keywords: ["study abroad", "exchange program", "overseas study", "留学"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "library" },
  { id: "professional_training", category: "education", name: "Professional training", description: "Courses, certifications, and materials.", keywords: ["professional training", "certification", "course fees", "bootcamp", "职业培训"], recommendedMethod: "simple", recommendedPeriod: "custom_range", icon: "library" },

  // Health & Wellness
  { id: "medical_expenses", category: "health_wellness", name: "Medical expenses", description: "Out-of-pocket medical costs for a period.", keywords: ["medical", "healthcare", "doctor", "hospital", "医疗费用"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "heart" },
  { id: "fitness", category: "health_wellness", name: "Fitness", description: "Gym, classes, and equipment.", keywords: ["fitness", "gym", "wellness", "exercise", "健身"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "heart" },
  { id: "pet_healthcare", category: "health_wellness", name: "Pet healthcare", description: "Vet visits, medication, and routine pet care.", keywords: ["pet healthcare", "vet", "pet care", "宠物医疗"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "heart" },

  // Transportation
  { id: "vehicle_purchase", category: "transportation", name: "Vehicle purchase", description: "Saving toward a car, including fees and taxes.", keywords: ["vehicle purchase", "car purchase", "new car", "买车"], recommendedMethod: "goal", recommendedPeriod: "until_goal_reached", icon: "chart" },
  { id: "vehicle_maintenance", category: "transportation", name: "Vehicle maintenance", description: "Routine service, repairs, and registration.", keywords: ["vehicle maintenance", "car repair", "auto maintenance", "汽车保养"], recommendedMethod: "simple", recommendedPeriod: "year", icon: "chart" },
  { id: "commuting", category: "transportation", name: "Commuting", description: "Transit passes, fuel, and parking.", keywords: ["commuting", "transit", "fuel", "parking", "gas", "通勤"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "chart" },

  // Business & Freelance
  { id: "freelance_income_expenses", category: "business_freelance", name: "Freelance income & expenses", description: "Plan around variable income: revenue, costs, and tax reserve.", keywords: ["freelance", "self-employed", "contractor", "freelance budget", "自由职业"], recommendedMethod: "revenue_expense", recommendedPeriod: "month", icon: "briefcase" },
  { id: "business_operations", category: "business_freelance", name: "Business operations", description: "Operating revenue and expenses for a small business.", keywords: ["business budget", "small business", "operations budget", "经营"], recommendedMethod: "revenue_expense", recommendedPeriod: "quarter", icon: "briefcase" },
  { id: "startup_expenses", category: "business_freelance", name: "Startup expenses", description: "One-time setup costs for a new venture.", keywords: ["startup", "launch costs", "equipment", "marketing budget", "创业"], recommendedMethod: "zero_based", recommendedPeriod: "custom_range", icon: "briefcase" },

  // Projects
  { id: "personal_project", category: "projects", name: "Personal project", description: "A budget for a hobby or personal project with a defined scope.", keywords: ["personal project", "hobby project", "side project", "个人项目"], recommendedMethod: "zero_based", recommendedPeriod: "custom_range", icon: "layers" },
  { id: "event_planning", category: "projects", name: "Event planning", description: "Costs for a one-off event.", keywords: ["event", "party", "celebration", "birthday", "聚会"], recommendedMethod: "category", recommendedPeriod: "custom_range", icon: "layers" },

  // Custom
  { id: "custom_blank", category: "custom", name: "Custom budget", description: "Start from nothing and build exactly what you need, with Billie or on your own.", keywords: ["custom", "blank", "something else", "other", "自定义"], recommendedMethod: "simple", recommendedPeriod: "month", icon: "settings" },
];

export interface TemplateSearchResult {
  template: BudgetTemplate;
  /** Higher is more relevant: 3 = name match, 2 = exact keyword, 1 = keyword/description substring. */
  score: number;
}

/** Deterministic substring/keyword search (§5.2) — no ranking depends on a model call. Empty query
 * returns every template (score 0) so "browse all" and "search" share one code path. */
export function searchTemplates(query: string, templates: readonly BudgetTemplate[] = BUDGET_TEMPLATES): TemplateSearchResult[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return templates.map((template) => ({ template, score: 0 }));
  const results: TemplateSearchResult[] = [];
  for (const template of templates) {
    let score = 0;
    if (template.name.toLowerCase().includes(needle)) score = Math.max(score, 3);
    if (template.keywords.some((k) => k.toLowerCase() === needle)) score = Math.max(score, 2.5);
    if (template.keywords.some((k) => k.toLowerCase().includes(needle))) score = Math.max(score, 2);
    if (template.description.toLowerCase().includes(needle)) score = Math.max(score, 1);
    if (score > 0) results.push({ template, score });
  }
  return results.sort((a, b) => b.score - a.score || a.template.name.localeCompare(b.template.name));
}

export function templatesByCategory(category: TemplateCategory, templates: readonly BudgetTemplate[] = BUDGET_TEMPLATES): BudgetTemplate[] {
  return templates.filter((template) => template.category === category);
}

export function findTemplate(id: string, templates: readonly BudgetTemplate[] = BUDGET_TEMPLATES): BudgetTemplate | undefined {
  return templates.find((template) => template.id === id);
}
