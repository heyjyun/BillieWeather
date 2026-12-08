// Computed semantic review (ADR-009 SEM-2): why the meaning of a row is not settled. A pure function of the row, the
// person's AccountContext and the NLP engine's reading; nothing is stored. A row leaves the queue when the person
// confirms it through the existing edit path, which locks category/kind; locked rows are never listed. Port of
// app/services/finance/semantic_review.rb (fixture fixtures/semantic-review-cases.json). Named "semantic review",
// never "needs_review" or "treatment": those belong to Tax.
import { emptyAccountContext, loanWithTerms, paymentAppMentioned, type AccountContext } from "./accountContext";
import { inferKind, isLiability, type AccountType } from "./ledger/domain";
import { sharedNlp, type Classification } from "./nlp";
import { isLoanProceedsText } from "./semanticsV3";

export const SEMANTIC_REVIEW_REASONS = [
  "tax_refund_as_income", "reimbursement_unlinked", "atm_untracked_cash", "cash_deposit_unverified", "payment_received_unverified",
  "incoming_funds_unverified", "loan_payment_unsplit", "loan_proceeds_as_income", "p2p_inflow_unverified",
] as const;
export type SemanticReviewReason = (typeof SEMANTIC_REVIEW_REASONS)[number];

export interface SemanticReviewEntry {
  description: string;
  /** Signed, in minor units (only the sign and zero matter). */
  amountMinor: number;
  accountType?: string | null;
  /** The stored kind; derived when absent. */
  kind?: string | null;
  lockedFields?: readonly string[];
  /** A confirmed transfer, card_payment or refund_of link exists. */
  linkConfirmed?: boolean;
  refundLinked?: boolean;
}

const INCOMING_TRANSFER_RULES = ["transfer.wallet", "transfer.generic", "transfer.directed"];

function knownAssetAccount(accountType: string | null | undefined): boolean {
  return !!accountType && accountType !== "other" && !isLiability(accountType as AccountType);
}

export function semanticReview(entry: SemanticReviewEntry, context: AccountContext = emptyAccountContext, reading?: Classification): SemanticReviewReason[] {
  if (entry.amountMinor === 0) return [];
  if (entry.lockedFields?.some((field) => field === "category" || field === "kind")) return [];
  if (entry.linkConfirmed === true) return [];
  const accountType = (entry.accountType || context.accountType || null) as AccountType | null;
  const inflow = entry.amountMinor > 0;
  const read = reading ?? sharedNlp().classify({ description: entry.description, amountMinor: inflow ? 1 : -1, accountType });
  const kind = entry.kind || inferKind({ amountMinor: entry.amountMinor, accountType, description: entry.description });
  const semantic = read.semantic;
  const folded = read.normalized.folded;
  const ruleId = read.evidence.find((item) => item.layer === "semantics")?.id;
  const paired = context.paired;
  const found = new Set<SemanticReviewReason>();

  if (semantic === "tax_refund" && inflow && kind === "income") found.add("tax_refund_as_income");
  if (semantic === "reimbursement" && inflow && kind === "income" && entry.refundLinked !== true) found.add("reimbursement_unlinked");
  if (semantic === "cash" && !inflow && !context.hasCashAccount && !paired) found.add("atm_untracked_cash");
  if (semantic === "cash" && inflow && !paired) found.add("cash_deposit_unverified");
  if (inflow && kind === "card_payment" && !paired && knownAssetAccount(accountType) && /(^| )payment (received|thank you)( |$)/.test(folded)) found.add("payment_received_unverified");
  if (inflow && semantic === "transfer" && ruleId !== undefined && INCOMING_TRANSFER_RULES.includes(ruleId) && !paired &&
      !(accountType && isLiability(accountType)) && !paymentAppMentioned(context, folded)) found.add("incoming_funds_unverified");
  if (semantic === "loan_payment" && !inflow && !loanWithTerms(context)) found.add("loan_payment_unsplit");
  if (inflow && kind === "income" && isLoanProceedsText(folded)) found.add("loan_proceeds_as_income");
  if (semantic === "p2p" && inflow && kind === "income" && !paired) found.add("p2p_inflow_unverified");
  return SEMANTIC_REVIEW_REASONS.filter((reason) => found.has(reason));
}
