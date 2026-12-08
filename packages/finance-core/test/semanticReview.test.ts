import cases from "../fixtures/semantic-review-cases.json";
import { emptyAccountContext, semanticReview, type AccountContext } from "../src";

type Raw = { has_cash_account?: boolean; payment_apps?: string[]; loans?: Array<{ name: string; subtype: string | null; has_terms: boolean }>; paired?: boolean; account_type?: string; account_subtype?: string };
const contextOf = (raw: Raw = {}): AccountContext => ({
  ...emptyAccountContext, accountType: raw.account_type ?? null, accountSubtype: raw.account_subtype ?? null, hasCashAccount: raw.has_cash_account === true,
  paymentApps: raw.payment_apps ?? [], loans: (raw.loans ?? []).map((l) => ({ name: l.name, subtype: l.subtype, hasTerms: l.has_terms })), paired: raw.paired === true,
});

describe("semantic review (shared fixture)", () => {
  for (const c of cases.cases as Array<{ name: string; entry: Record<string, unknown>; context?: Raw; reasons: string[] }>) {
    it(c.name, () => {
      const e = c.entry;
      const reasons = semanticReview({
        description: String(e.description), amountMinor: Math.round(Number(e.amount) * 100), accountType: (e.account_type as string) ?? null,
        kind: (e.kind as string) ?? null, lockedFields: (e.locked_fields as string[]) ?? [], linkConfirmed: e.link_confirmed === true, refundLinked: e.refund_linked === true,
      }, contextOf(c.context));
      expect(reasons).toEqual(c.reasons);
    });
  }
});
