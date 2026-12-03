// Recurring & Bills (周期记账), its own page (spec: docs/architecture/recurring-bills-redesign.md). Same
// shared component the website mounts (src/recurring/RecurringPage.tsx), backed by this device's local
// SQLite ledger through src/recurring/localBackend.ts instead of Rails JSON. Schedules used to live on
// the Planning page (pages/Planning.tsx) alongside Budgets; that section moved here.
import { useEffect, useRef, useState } from "react";
import { localToday } from "@billie/finance-core";
import { useFinance } from "../hooks/useFinance";
import { useAccount } from "../hooks/useAccount";
import { useI18n } from "../i18n";
import { localBackend } from "../recurring/localBackend";
import { withLoanRepayments } from "../recurring/loanRepayment";
import { websiteUrl } from "../services/account";
import { openExternal } from "../services/session";
import { RecurringPage, type PageData } from "../recurring/RecurringPage";
import type { AccountOption } from "../recurring/QuickAddRecurring";

/** `focus: "schedules"` is the old Planning deep link; this page has nothing else to scroll to. */
export function Recurring({ focus = null }: { focus?: string | null } = {}) {
  void focus;
  const { ownerKey, activeDatabaseId } = useFinance();
  return <BookRecurring key={JSON.stringify([ownerKey, activeDatabaseId])} />;
}

function BookRecurring() {
  const { locale } = useI18n();
  const { store, accounts, customCategories, transactions } = useFinance();
  const { getToken } = useAccount();

  const accountOptions: AccountOption[] = accounts.filter((a) => !a.archived && !a.unassigned).map((a) => ({ id: String(a.id), name: a.name, currency: a.currency }));
  const accountsRef = useRef(accountOptions);
  accountsRef.current = accountOptions;
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  // Loan repayment schedules never post a payment as all principal on this device (no loan terms here): the
  // wrapper records them as "allocation pending" first (src/recurring/loanRepayment.ts).
  const [backend] = useState(() => {
    const financingUrl = (() => { const url = new URL(websiteUrl("/app/financing", locale)); url.searchParams.set("tool", "loans"); return url.toString(); })();
    return withLoanRepayments(localBackend({
      store, ledger: store.ledger, accounts: () => accountsRef.current, today: () => localToday(), getToken: () => getTokenRef.current?.() ?? null,
    }), { ledger: store.ledger, recurringOccurrenceEntries: (ids) => store.recurringOccurrenceEntries(ids) }, () => localToday(),
    { financingUrl, openFinancing: () => void openExternal(financingUrl) });
  });

  const [initial, setInitial] = useState<PageData | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([backend.list({ direction: "all" }), backend.summary("this_month")]).then(([list, summary]) => {
      if (!live) return;
      setInitial({
        rules: list.rules, summary, suggestionsCount: list.suggestionsCount, matchSuggestionsCount: list.matchSuggestionsCount, accounts: accountOptions,
        categories: customCategories, locale, today: localToday(), hasTransactionHistory: transactions.length > 0,
      });
    });
    return () => { live = false; };
    // Reloaded once on mount only; RecurringPage manages its own live reloads through `backend` after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend]);

  if (!initial) return null;
  return <RecurringPage initial={initial} backend={backend} />;
}
