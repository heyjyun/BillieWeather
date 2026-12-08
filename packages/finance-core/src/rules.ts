// "Remember my change" (app/models/finance/merchant_rule.rb + Categorizer.apply_rule_to_uncategorized).
import type { Category, MerchantRule, Transaction } from "@billie/shared-types";
import { Categorizer, merchantKey } from "./categorizer";
import type { CategoryTree } from "./categoryTree";
import { sharedNlp } from "./nlp";
import { semanticsV3Enabled, type SemanticsV3Overrides } from "./semanticsV3";

/** The rule to save when someone recategorizes a transaction, or null when none can be made. */
export function ruleFor(transaction: Pick<Transaction, "description" | "amountCents">, category: Category): MerchantRule | null {
  const key = merchantKey(transaction.description);
  if (key === null || category === "Uncategorized") return null;
  // A transfer, a check or a payment to a person shares its first words with every other one ("zelle to"):
  // the change stays with that transaction (docs/architecture/nlp-v2/ADR-004-feedback-scope.md).
  if (sharedNlp().classify({ description: transaction.description, amountMinor: transaction.amountCents }).correctionScope === "transaction") return null;
  return { merchantKey: key, income: transaction.amountCents > 0, category };
}

/** Uncategorized transactions (other than `exceptId`) that a new rule should now categorize. */
export function transactionsMatchingRule(transactions: readonly Transaction[], rule: MerchantRule, exceptId?: number): Transaction[] {
  return transactions.filter((transaction) =>
    transaction.id !== exceptId &&
    transaction.category === "Uncategorized" &&
    transaction.amountCents > 0 === rule.income &&
    merchantKey(transaction.description) === rule.merchantKey);
}

/**
 * Re-run today's rules over Uncategorized rows only; categories a person chose are never changed. This sweep runs
 * by itself after an import, so it keeps to the person's rules and the keyword lists (`nlp: false`): the NLP engine
 * files new rows as they arrive and stored rows only on request (docs/architecture/nlp-v2/ADR-005-rollout.md).
 * With semv3_p2p_inflow_review on, a person-to-person payment received stays Uncategorized: without an engine reading
 * the structural step would file it as Income and undo the review (ADR-009 OD-S7).
 */
export function recategorizeUncategorized(transactions: readonly Transaction[], rules: readonly MerchantRule[], tree?: CategoryTree | null, options: { nlp?: boolean; semanticsV3?: SemanticsV3Overrides } = {}): Array<{ id: number; category: Category }> {
  const categorizer = new Categorizer(rules, options.nlp ? { tree, semanticsV3: options.semanticsV3 } : { tree, nlp: false, semanticsV3: options.semanticsV3 });
  const guardP2p = semanticsV3Enabled("semv3_p2p_inflow_review", options.semanticsV3);
  return transactions.flatMap((transaction) => {
    if (transaction.category !== "Uncategorized") return [];
    if (guardP2p && transaction.amountCents > 0) {
      const reading = sharedNlp().classify({ description: transaction.description, amountMinor: transaction.amountCents });
      if (reading.semantic === "p2p" && reading.correctionScope === "transaction") return [];
    }
    const category = categorizer.categorize(transaction.description, transaction.amountCents);
    return category === "Uncategorized" ? [] : [{ id: transaction.id, category }];
  });
}
