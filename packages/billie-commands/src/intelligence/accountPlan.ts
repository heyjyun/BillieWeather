// account.create_batch: from a description to a billie-actions/1 plan, and from the person's final,
// edited plan to the rows the trusted side persists (Finance::AccountCapture on the website,
// localBackend.createAccounts on the desktop). Cards fold into the credit line they draw on, so the line
// is the only liability; a card is never persisted without its line.
import { ACTION_LANGUAGE, selectedOperations, validatePlan, type ActionPlan, type Issue, type Operation } from "./actionLanguage";
import { describeAccounts, facilityNote } from "./accountDescription";
import { requiredFields } from "./operationRegistry";
import { routeIntent, type RouteContext } from "./intentRouter";

export interface PlanContext extends RouteContext { bookCurrency: string; locale: string; today: string; idempotencyKey: string }

/** The plan for a request the router classified as account.create_batch; null for anything else. */
export function planAccounts(input: string, context: PlanContext): ActionPlan | null {
  const route = routeIntent(input, context);
  if (route.operation !== "account.create_batch" || (route.kind !== "ACTION" && route.kind !== "HYBRID")) return null;
  const { operations } = describeAccounts(input, context);
  if (!operations.length) return null;
  return {
    language: ACTION_LANGUAGE,
    intent: { kind: route.kind, operation: "account.create_batch", confidence: route.confidence, reasons: route.reasons },
    queries: [], operations, confirmation: "preview", clarification: null, system: 0, idempotencyKey: context.idempotencyKey,
  };
}

export interface CaptureCard { currency: string; label: string; settles_into?: string; settlement_mode?: string; last4?: string }

/** One persisted account; cards are details of their credit line, not accounts. */
export interface CaptureRow {
  ref: string;
  origins?: Record<string, "edited" | "suggested" | "text" | "unknown">;
  name: string; type: string; currency: string; institution: string; last4: string; amount: string; date: string;
  credit_limit?: string; available_credit?: string; shared_credit?: "true"; installments?: "true"; cards?: CaptureCard[];
  /** Plain description of the facts without a column (desktop stores it; the website rebuilds it server side). */
  note?: string;
}

const v = (op: Operation, name: string) => op.fields[name]?.value ?? "";

export class PlanInvalid extends Error {
  constructor(readonly issues: Issue[]) { super("plan_invalid"); this.name = "PlanInvalid"; }
}

/** The rows to persist for the SELECTED operations of the final plan. Throws PlanInvalid when it is not valid. */
export function captureRows(plan: ActionPlan, locale: string): CaptureRow[] {
  const issues = validatePlan(plan, requiredFields);
  if (issues.length) throw new PlanInvalid(issues);
  const chosen = selectedOperations(plan);
  const cardsOf = (ref: string) => chosen.filter((op) => op.entity === "payment_instrument" && op.dependsOn.includes(ref));
  return chosen.filter((op) => op.entity !== "payment_instrument").map((op) => {
    const base: CaptureRow = { ref: op.ref, name: v(op, "name"), type: v(op, "account_type") || (op.entity === "credit_facility" ? "credit_card" : "other"), currency: v(op, "currency"),
      institution: v(op, "institution"), last4: v(op, "last4"), amount: "", date: "" };
    const fields = {name: "name", type: "account_type", currency: "currency", institution: "institution", last4: "last4",
      amount: op.entity === "credit_facility" ? "outstanding_balance" : "balance", date: "balance_date"};
    base.origins = Object.fromEntries(Object.entries(fields).map(([key, field]) => {
      const state = op.fields[field]?.state ?? "unknown";
      return [key, state === "stated" ? "text" : state === "inferred" || state === "derived" ? "suggested" : state];
    }));
    if (op.entity !== "credit_facility") {
      const amount = v(op, "balance");
      return { ...base, amount, date: amount ? v(op, "balance_date") : "" };
    }
    const cards = cardsOf(op.ref);
    const owed = v(op, "outstanding_balance");
    return {
      ...base, amount: owed, date: owed ? v(op, "balance_date") : "",
      ...(v(op, "credit_limit") ? { credit_limit: v(op, "credit_limit") } : {}),
      ...(v(op, "available_credit") ? { available_credit: v(op, "available_credit") } : {}),
      ...(v(op, "shared") === "true" || cards.length > 1 ? { shared_credit: "true" as const } : {}),
      ...(v(op, "installments") === "true" ? { installments: "true" as const } : {}),
      ...(cards.length ? { cards: cards.map((c) => ({ currency: v(c, "currency"), label: v(c, "label"), ...(v(c, "settles_into") ? { settles_into: v(c, "settles_into"), settlement_mode: v(c, "settlement_mode") || "full" } : {}), ...(v(c, "last4") ? { last4: v(c, "last4") } : {}) })) } : {}),
      note: facilityNote(op, cards, locale),
    };
  });
}
