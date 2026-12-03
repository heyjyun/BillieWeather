// Recurring & Bills (周期记账), its own page (spec: docs/architecture/recurring-bills-redesign.md). Same
// shared component the website mounts (src/recurring/RecurringPage.tsx), backed by this device's local
// SQLite ledger through src/recurring/localBackend.ts instead of Rails JSON. Schedules used to live on
// the Planning page (pages/Planning.tsx) alongside Budgets; that section moved here.
import { Component, type ReactNode, useEffect, useRef, useState } from "react";
import { localToday } from "@billie/finance-core";
import { useFinance } from "../hooks/useFinance";
import { useAccount } from "../hooks/useAccount";
import { useI18n } from "../i18n";
import { localBackend } from "../recurring/localBackend";
import { LocalAssetsAndLoans } from "../components/LocalAssetsAndLoans";
import { localLoanEstimate } from "../services/localAssetsAndLoans";
import { withLoanRepayments } from "../recurring/loanRepayment";
import { pageCopy } from "../recurring/recurringMessages";
import { RecurringPage, type PageData } from "../recurring/RecurringPage";
import type { AccountOption } from "../recurring/QuickAddRecurring";

/** `focus: "schedules"` is the old Planning deep link; this page has nothing else to scroll to. */
export function Recurring({ focus = null }: { focus?: string | null } = {}) {
  void focus;
  const { ownerKey, activeDatabaseId } = useFinance();
  const { locale } = useI18n();
  return <BookBoundary key={JSON.stringify([ownerKey, activeDatabaseId])} locale={locale}><BookRecurring /></BookBoundary>;
}

class BookBoundary extends Component<{ locale: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    const c = pageCopy(this.props.locale);
    return <section className="bw-panel" role="alert"><h1>{c.title}</h1><p>{c.loadFailed}</p>
      <button type="button" onClick={() => this.setState({ failed: false })}>{c.retry}</button></section>;
  }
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
  const [showTerms,setShowTerms]=useState(false);
  const [backend] = useState(() => {
    return withLoanRepayments(localBackend({
      store, ledger: store.ledger, accounts: () => accountsRef.current, today: () => localToday(), getToken: () => getTokenRef.current?.() ?? null,
    }), { ledger: store.ledger, estimate:(id,on,amount,currency)=>localLoanEstimate(store.sql,id,on,amount,currency), recurringOccurrenceEntries: (ids) => store.recurringOccurrenceEntries(ids) }, () => localToday(),
    { financingUrl:"#local-assets-and-loans", openFinancing: () => setShowTerms(true) });
  });

  const [initial, setInitial] = useState<PageData | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setFailed(false);
    let live = true;
    void Promise.all([backend.list({ direction: "all" }), backend.summary("this_month")]).then(([list, summary]) => {
      if (!live) return;
      setInitial({
        rules: list.rules, summary, suggestionsCount: list.suggestionsCount, matchSuggestionsCount: list.matchSuggestionsCount, accounts: accountOptions,
        categories: customCategories, locale, today: localToday(), hasTransactionHistory: transactions.length > 0,
      });
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
    // Reloaded once on mount only; RecurringPage manages its own live reloads through `backend` after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, attempt]);

  if (!initial) {
    const c = pageCopy(locale);
    return <section className="bw-panel"><h1>{c.title}</h1>
      <p role={failed ? "alert" : "status"}>{failed ? c.loadFailed : c.loading}</p>
      {failed && <button type="button" onClick={() => setAttempt(n => n + 1)}>{c.retry}</button>}
    </section>;
  }
  return <>{showTerms && <LocalAssetsAndLoans/>}<RecurringPage initial={initial} backend={backend} /></>;
}
