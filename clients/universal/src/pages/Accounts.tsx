import { AsyncButton, useOperation, useInteractionCopy } from "../components/Interaction";
import { convertFx, centsToDecimalString } from "@billie/finance-core";
import { useFx } from "../hooks/useFx";
import { FxPockets } from "../components/FxPockets";
import { FxPosition } from "../components/FxPosition";
// Accounts (账户): every place money is, grouped into assets and liabilities, with balances and net
// worth. Create, edit, reorder, archive / restore, delete an unused account, and record the real
// balance (余额) as one adjustment entry.
import { ACCOUNT_GROUPS, DISPLAY_TYPES, formatMoney, isLiability, localToday, splitType, type AccountGroup, type DisplayType } from "@billie/finance-core";
import { CURRENCIES } from "@billie/shared-types";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useDraftState, useMode } from "../hooks/useMode";
import { currencyOptions, SearchableSelect } from "../components/SearchableSelect";
import { AccountsPage, type PageData } from "../accounts/AccountsPage";
import type { QuickDraft } from "../accounts/QuickAdd";
import { useFocusWhenLost } from "../hooks/useFocus";
import { bookAccountBackend } from "../accounts/bookAccountBackend";
import { WebsiteBookEditor } from "../components/WebsiteBookEditor";
import { UNIVERSAL_PRODUCT } from "@billie/commands";
import copy from "../../../../packages/shared-types/schema/assistant-copy.json";
import { institutions } from "../../../../public/account-capture.mjs";
import { useAccount } from "../hooks/useAccount";
import { LocalAssetsAndLoans } from "../components/LocalAssetsAndLoans";
import { accountEvidence, statementObservations, type AccountEvidence, type StatementObservation } from "../services/statementObservations";
import type { TableActions } from "../accounts/AccountTable";
import { summarize, type AccountRow, type Summary } from "../accounts/model";
import { localSources } from "../overview/local";
import type { Period } from "@billie/shared-types";
import { parseAmount } from "../components/EntryForm";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { LedgerError, type Account, type AccountInput } from "../services/ledger";
import { CurrencyDisplayChoice } from "../accounts/CurrencyBalances";
import { consolidate, DEFAULT_CURRENCY_DISPLAY, localNativeBalances, readCurrencyDisplayModes, setCurrencyDisplayMode } from "../services/currencyDisplay";
import type { CurrencyBalance, CurrencyDisplayMode } from "../accounts/model";

const bookCurrencies = currencyOptions(CURRENCIES);

const today = () => localToday();
// Position does not depend on a period; the overview's source still takes one.
const ALL_TIME: Period = { preset: "all_time", startDate: null, endDate: null };

type AccountFormProps = { account: Account | null; currency: string; onDone: (message: string) => void; onCancel: () => void };

// The account form's fields are a draft (see useMode), kept across a switch to Default Mode and back.
function AccountForm(props: AccountFormProps) {
  const { m } = useI18n();
  const { hasDraft, clearDraft } = useMode();
  const { activeDatabaseId } = useFinance();
  const draftKey = `${activeDatabaseId}:account-${props.account?.id ?? "new"}`;
  const [generation, setGeneration] = useState(0);
  const [restored, setRestored] = useState(() => hasDraft(draftKey));
  const finish = (done: () => void) => { clearDraft(draftKey); done(); };
  return (
    <>
      {restored && (
        <p className="bw-message bw-draft-note" role="status">
          {m.ledger.mode.draftRestored}{" "}
          <button type="button" className="bw-link-button" onClick={() => { clearDraft(draftKey); setRestored(false); setGeneration((g) => g + 1); }}>{m.ledger.mode.draftDiscard}</button>
        </p>
      )}
      <AccountFormFields key={generation} {...props} draftKey={draftKey} onDone={(message) => finish(() => props.onDone(message))} onCancel={() => finish(props.onCancel)} />
    </>
  );
}

function AccountFormFields({ account, currency, onDone, onCancel, draftKey }: AccountFormProps & { draftKey: string }) {
  const { m, locale } = useI18n();
  const text = copy[locale];
  const { account: owner } = useAccount();
  const x = m.ledger.accounts;
  const { store, refresh } = useFinance();
  const [name, setName] = useDraftState(draftKey, "name", account?.name ?? "");
  const [accountCurrency, setAccountCurrency] = useDraftState(draftKey, "currency", account?.currency ?? currency);
  const [type, setType] = useDraftState<DisplayType>(draftKey, "type", account?.displayType ?? "checking");
  const baseType = splitType(type).type;
  const [institution, setInstitution] = useDraftState(draftKey, "institution", account?.institution ?? "");
  const [last4, setLast4] = useDraftState(draftKey, "last4", account?.last4 ?? "");
  const [opening, setOpening] = useDraftState(draftKey, "opening", account && account.openingBalanceSource !== "unknown" ? ((isLiability(account.type) ? -1 : 1) * account.openingBalanceCents / 100).toFixed(2) : "");
  const [openingOn, setOpeningOn] = useDraftState(draftKey, "openingOn", account?.openingBalanceOn ?? "");
  const [limit, setLimit] = useDraftState(draftKey, "limit", account?.creditLimitCents !== null && account?.creditLimitCents !== undefined ? (account.creditLimitCents / 100).toFixed(2) : "");
  const [statementDay, setStatementDay] = useDraftState(draftKey, "statementDay", account?.statementDay ? String(account.statementDay) : "");
  const [dueDay, setDueDay] = useDraftState(draftKey, "dueDay", account?.dueDay ? String(account.dueDay) : "");
  const [include, setInclude] = useDraftState(draftKey, "include", account?.includeInNetWorth ?? true);
  const [note, setNote] = useDraftState(draftKey, "note", account?.note ?? "");
  // Currency Display: this device's presentation choice for the account (account_display_preferences), never an account field.
  const [display, setDisplay] = useDraftState<CurrencyDisplayMode | null>(draftKey, "currencyDisplay", null);
  const [savedDisplay, setSavedDisplay] = useState<CurrencyDisplayMode>(DEFAULT_CURRENCY_DISPLAY);
  useEffect(() => {
    if (!account) return;
    let live = true;
    void readCurrencyDisplayModes(store.sql).then((modes) => { if (live) setSavedDisplay(modes.get(account.id) ?? DEFAULT_CURRENCY_DISPLAY); });
    return () => { live = false; };
  }, [store, account]);
  const [error, setError] = useState("");

  const op = useOperation();
  const feedback = useInteractionCopy();
  async function submit(event: FormEvent) {
    event.preventDefault();
    const openingCents = parseAmount(opening, true);
    const limitCents = limit.trim() ? parseAmount(limit) : null;
    if ((opening.trim() && openingCents === null) || (limit.trim() && limitCents === null)) return setError(m.ledger.problems.amount_required);
    const day = (text: string) => (text.trim() ? Math.min(31, Math.max(1, Math.trunc(Number(text)))) : null);
    const input: AccountInput = {
      name: name.trim() || [institution, m.ledger.accountTypes[type]].filter(Boolean).join(" "), type, institution: institution || null, last4: last4 || null, openingBalanceCents: openingCents !== null && isLiability(baseType) ? -openingCents : openingCents, openingBalanceOn: openingOn || null,
      creditLimitCents: isLiability(baseType) ? limitCents : null, statementDay: type === "credit_card" ? day(statementDay) : null, dueDay: isLiability(baseType) ? day(dueDay) : null,
      includeInNetWorth: include, note: note || null,
    };
    if (!op.begin("save")) return;
    try {
      const saved = account ? await store.ledger.updateAccount(account.id, input) : await store.ledger.createAccount({ ...input, currency: accountCurrency });
      if (display && (display !== savedDisplay || !account)) await setCurrencyDisplayMode(store.sql, saved.id, display);
      await refresh();
      onDone(m.ledger.common.saved);
    } catch (caught) {
      setError(caught instanceof LedgerError ? m.ledger.errors[caught.code] ?? m.ledger.errors.unknown : m.ledger.errors.unknown);
    } finally { op.end(); }
  }

  return (
    <form className="bw-panel bw-entry-form" aria-label={account ? x.editTitle : x.newTitle} onSubmit={submit}>
      <h2>{account ? x.editTitle : x.newTitle}</h2>
      <div className="bw-form-grid">
        {!account && <div className="bw-field"><label htmlFor="manual-account-currency">{x.currency}</label><SearchableSelect id="manual-account-currency" kind="currency" options={bookCurrencies} value={accountCurrency} onChange={setAccountCurrency} /></div>}
        <label className="bw-field"><span>{x.name}</span><input list="manual-account-names" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={[institution, m.ledger.accountTypes[type]].filter(Boolean).join(" ")} /><datalist id="manual-account-names">{[...new Set([m.ledger.accountTypes[type],[institution,m.ledger.accountTypes[type]].filter(Boolean).join(" ")])].map(n => <option key={n} value={n} />)}</datalist></label>
        <label className="bw-field">
          <span>{x.type}</span>
          <select value={type} onChange={(e) => setType(e.target.value as DisplayType)}>
            {(Object.entries(ACCOUNT_GROUPS) as [AccountGroup, DisplayType[]][]).map(([group, options]) => <optgroup key={group} label={m.ledger.accountGroups[group]}>{options.map((option) => <option key={option} value={option}>{m.ledger.accountTypes[option]}</option>)}</optgroup>)}
          </select>
        </label>
        <label className="bw-field"><span>{x.institution} <small>({m.ledger.common.optional})</small></span><input list="manual-account-banks" value={institution} onChange={(e) => setInstitution(e.target.value)} maxLength={60} /><datalist id="manual-account-banks">{(institutions[owner?.usageRegion || ""] || []).map(bank => <option key={bank} value={bank} />)}</datalist></label>
        <label className="bw-field"><span>{x.last4} <small>({m.ledger.common.optional})</small></span><input value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" /></label>
        <label className="bw-field"><span>{isLiability(baseType) ? text.owed : type === "cash" ? text.cash : text.balance}</span><input inputMode="decimal" placeholder={text.unknown} value={opening} onChange={(e) => setOpening(e.target.value)} /></label>
      </div>
      <CurrencyDisplayChoice locale={locale} value={display ?? savedDisplay} onChange={setDisplay} name={`currency-display-${account?.id ?? "new"}`} />
      <details><summary>{text.advanced}</summary><div className="bw-form-grid">
        <label className="bw-field"><span>{x.openingOn} <small>({m.ledger.common.optional})</small></span><input type="date" value={openingOn} onChange={(e) => setOpeningOn(e.target.value)} /></label>
        {isLiability(baseType) && <label className="bw-field"><span>{x.creditLimit} <small>({m.ledger.common.optional})</small></span><input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} /></label>}
        {type === "credit_card" && <label className="bw-field"><span>{x.statementDay} <small>({m.ledger.common.optional})</small></span><input type="number" min={1} max={31} value={statementDay} onChange={(e) => setStatementDay(e.target.value)} /></label>}
        {isLiability(baseType) && <label className="bw-field"><span>{x.dueDay} <small>({m.ledger.common.optional})</small></span><input type="number" min={1} max={31} value={dueDay} onChange={(e) => setDueDay(e.target.value)} /></label>}
        <label className="bw-check"><input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} /> {x.includeInNetWorth}</label>
        <label className="bw-field bw-grow"><span>{x.note} <small>({m.ledger.common.optional})</small></span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label>
      </div></details>
      {error && <p className="bw-message bw-message-error" role="alert">{error}</p>}
      <div className="bw-actions">
        <AsyncButton type="submit" className="bw-button bw-button-dark" pending={op.active !== null} loadingLabel={account ? feedback.save : feedback.account}>{m.ledger.common.save}</AsyncButton>
        <button type="button" className="bw-button bw-button-outline" onClick={onCancel}>{m.ledger.common.cancel}</button>
      </div>
    </form>
  );
}

function AdjustForm({ account, onDone, onCancel }: { account: Account; onDone: (message: string) => void; onCancel: () => void }) {
  const { m, locale } = useI18n();
  const x = m.ledger.accounts;
  const { store, refresh } = useFinance();
  const [target, setTarget] = useState(account.openingBalanceSource === "unknown" ? "" : ((isLiability(account.type) ? -1 : 1) * account.balanceCents / 100).toFixed(2));
  const [date, setDate] = useState(today());
  const [observation, setObservation] = useState<StatementObservation>();
  useEffect(() => {
    let active = true;
    void statementObservations(store,today()).then(rows => { if (active) setObservation(rows.find(r => r.id === account.id)); }).catch(() => {});
    return () => { active = false; };
  },[account.id,store]);
  const [error, setError] = useState("");
  const op = useOperation();
  const feedback = useInteractionCopy();
  async function submit(event: FormEvent) {
    event.preventDefault();
    const cents = parseAmount(target, true);
    if (cents === null) return setError(m.ledger.problems.amount_required);
    if (!op.begin("save")) return;
    try {
      await store.ledger.adjustBalance(account.id, isLiability(account.type) ? -cents : cents, date);
      await refresh();
      onDone(m.ledger.common.save + " · " + formatMoney(cents, account.currency));
    } catch (err) {
      setError(err instanceof LedgerError && err.problems.includes("date_invalid") ? m.ledger.problems.date_invalid : copy[locale].failure);
    } finally { op.end(); }
  }
  return (
    <form className="bw-panel bw-entry-form" aria-label={x.adjustTitle} onSubmit={submit}>
      <h2>{x.adjustTitle}: {account.name}</h2>
      <p className="bw-caption">{x.adjustHelp}</p>
      {observation && <button type="button" className="bw-link-button" onClick={() => { setDate(observation.day); setTarget((observation.cents/100).toFixed(2)); }}>
        {copy[locale].observed} · {observation.filename} · {observation.day} · {formatMoney(observation.cents,account.currency)}</button>}
      <div className="bw-form-grid">
        <label className="bw-field"><span>{isLiability(account.type) ? copy[locale].owed : x.actualBalance}</span><input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
        <label className="bw-field"><span>{m.ledger.entry.date}</span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      {error && <p className="bw-message bw-message-error" role="alert">{error}</p>}
      <div className="bw-actions">
        <AsyncButton type="submit" className="bw-button bw-button-dark" pending={op.active !== null} loadingLabel={feedback.save}>{x.adjust}</AsyncButton>
        <button type="button" className="bw-button bw-button-outline" onClick={onCancel}>{m.ledger.common.cancel}</button>
      </div>
    </form>
  );
}

function toRow(account: Account, evidence: AccountEvidence | undefined, differs: boolean, today: string): AccountRow {
  // A dated opening balance, the latest adjustment and a matching statement each confirm a balance on a day.
  const candidates: Array<[string, "manual" | "statement"]> = [];
  if (account.openingBalanceSource !== "unknown" && account.openingBalanceOn && account.openingBalanceOn <= today) {
    candidates.push([account.openingBalanceOn, account.openingBalanceSource === "statement" ? "statement" : "manual"]);
  }
  if (evidence?.lastAdjustmentOn) candidates.push([evidence.lastAdjustmentOn, "manual"]);
  if (evidence?.statementMatches && evidence.statementOn) candidates.push([evidence.statementOn, "statement"]);
  const [confirmedOn, confirmedBy] = candidates.sort((a, b) => b[0].localeCompare(a[0]))[0] ?? [null, null];
  return {
    id: String(account.id), name: account.unassigned ? "" : account.name, institution: account.institution, last4: account.last4, type: account.displayType,
    liability: isLiability(account.type), currency: account.currency,
    balance: account.unassigned || account.openingBalanceSource === "unknown" ? null : account.balanceCents,
    archived: account.archived, includeInNetWorth: account.includeInNetWorth, origin: evidence?.imported ? "imported" : "manual",
    confirmedOn, confirmedBy, lastEntryOn: evidence?.lastEntryOn ?? null, statementDiffers: differs,
    creditLimit: account.creditLimitCents, sortOrder: account.sortOrder, canDelete: account.entryCount === 0 && !account.unassigned,
  };
}

export type AccountsNavigate = (target: "transactions" | "entry", accountId: number) => void;

type AccountsProps = { suggestion?: string; create?: boolean; onStatement?: () => void; adjustId?: number; navigate?: AccountsNavigate };
export function Accounts(props: AccountsProps = {}) {
  const { activeDatabaseId } = useFinance();
  return <BookAccounts key={activeDatabaseId} {...props} />;
}
function BookAccounts({ create = false, onStatement, adjustId, suggestion, navigate }: AccountsProps) {
  const { m, locale } = useI18n();
  const x = m.ledger.accounts;
  const finance = useFinance();
  const { store, accounts, currency, refresh, ownerKey, activeDatabaseId } = finance;
  const pageDraft = `${activeDatabaseId}:accounts-page`;
  const newDraft = `${activeDatabaseId}:account-new`;
  // Which form is open is part of the draft too, so it reopens after a mode switch.
  const [editing, setEditing] = useDraftState<Account | "new" | null>(pageDraft, "editing", null);
  const [adjusting, setAdjusting] = useState<Account | null>(null);
  useEffect(() => { if (adjustId) setAdjusting(accounts.find(a => a.id === adjustId) ?? null); }, [adjustId, accounts]);
  const [status, setStatus] = useState("");
  const [bookCurrency, setBookCurrency] = useState("USD");
  const today = localToday();
  const cur = currency ?? accounts[0]?.currency ?? bookCurrency;
  const {state: fx} = useFx();
  const [evidence, setEvidence] = useState<{ dates: Map<number, AccountEvidence>; differs: Set<number> }>({ dates: new Map(), differs: new Set() });
  const [summaries, setSummaries] = useState<Summary[]>([]);
  useEffect(() => {
    let live = true;
    void Promise.all([accountEvidence(store, today), statementObservations(store, today)]).then(([dates, observed]) => {
      if (live) setEvidence({ dates, differs: new Set(observed.map((row) => Number(row.id))) });
    }).catch(() => {});
    return () => { live = false; };
  }, [store, accounts, today]);
  useEffect(() => {
    let live = true;
    // The dashboard's own position for each currency, so both pages always agree.
    const codes = [...new Set([cur, ...accounts.map((a) => a.currency)])];
    void Promise.all(codes.map(async (code) => summarize(code, await localSources(finance, { currency: code, account: "", period: ALL_TIME }, today, (name) => name).position())))
      .then((rows) => { if (live) setSummaries(rows.filter((row) => row.currency === cur || accounts.some((a) => a.currency === row.currency))); })
      .catch(() => {});
    return () => { live = false; };
  }, [finance, accounts, cur, today]);
  // Currency subledgers and the Currency Display choice (multi-currency-ledger.md §7), read from this device's book.
  const [subledgers, setSubledgers] = useState<{ natives: Map<number, CurrencyBalance[]>; modes: Map<number, CurrencyDisplayMode> }>({ natives: new Map(), modes: new Map() });
  useEffect(() => {
    let live = true;
    const known = accounts.map((a) => ({ id: a.id, currency: a.currency, balanceCents: a.unassigned || a.openingBalanceSource === "unknown" ? null : a.balanceCents }));
    void Promise.all([localNativeBalances(store.sql, known, today), readCurrencyDisplayModes(store.sql)])
      .then(([natives, modes]) => { if (live) setSubledgers({ natives, modes }); }).catch(() => {});
    return () => { live = false; };
  }, [store, accounts, today, editing]);
  const rows = accounts.map((account) => {
    const row = toRow(account, evidence.dates.get(account.id), evidence.differs.has(account.id), today);
    if (fx && account.currency !== fx.preferences.base_currency) {
      row.equivalent = convertFx(row.balance === null ? null : centsToDecimalString(row.balance), account.currency,
        fx.preferences.base_currency, today, fx.sheet);
    }
    const natives = subledgers.natives.get(account.id);
    if (natives) {
      row.currencies = natives;
      row.consolidated = fx ? consolidate(natives, fx.preferences.base_currency, today, fx.sheet) : null;
    }
    row.currency_display = subledgers.modes.get(account.id) ?? DEFAULT_CURRENCY_DISPLAY;
    return account.unassigned ? { ...row, name: x.unassigned } : row;
  });
  const byId = new Map(accounts.map((a) => [String(a.id), a]));
  const done = (message: string) => { setEditing(null); setAdjusting(null); setStatus(message); };
  async function act(action: () => Promise<unknown>, message: string) {
    try {
      await action();
      await refresh();
      setStatus(message);
    } catch (caught) {
      setStatus(caught instanceof LedgerError ? m.ledger.errors[caught.code] ?? m.ledger.errors.unknown : m.ledger.errors.unknown);
      throw caught;
    }
  }
  const account = (row: AccountRow) => byId.get(row.id)!;
  const actions: TableActions = {
    open: (row) => setEditing(account(row)),
    edit: (row) => setEditing(account(row)),
    transactions: (row) => navigate?.("transactions", Number(row.id)),
    addTransaction: (row) => navigate?.("entry", Number(row.id)),
    updateBalance: (row) => setAdjusting(account(row)),
    importStatement: onStatement ? () => onStatement() : undefined,
    archive: (row) => act(() => store.ledger.setAccountArchived(Number(row.id), true), x.archivedDone),
    unarchive: (row) => act(() => store.ledger.setAccountArchived(Number(row.id), false), x.restoredDone),
    remove: (row) => act(() => store.ledger.deleteAccount(Number(row.id)), x.deleted),
    reorder: (ids) => act(() => store.ledger.reorderAccounts(ids.map(Number).filter((id) => !byId.get(String(id))?.archived)), m.ledger.common.saved),
  };
  // The shared Accounts & Assets page (src/accounts/AccountsPage.tsx), the same one the website mounts.
  // This device's ledger is its backend: private local accounts, with reviewed amounts in each account’s native currency.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const curRef = useRef(cur);
  curRef.current = cur;
  const [backend] = useState(() => bookAccountBackend({ ledger: store.ledger, credit: store.credit, rows: () => rowsRef.current, today: () => localToday(), primary: () => curRef.current, refresh }));
  // Credit lines saved before migration 0019 kept their facts in the note: give them a structured profile (idempotent).
  useEffect(() => { void store.credit.backfillFromNotes().catch(() => 0); }, [store]);
  const own = summaries.find((s) => s.currency === cur) ?? null;
  const others = accounts.filter((a) => a.currency !== cur && !a.archived && a.includeInNetWorth).length;
  const dec = (cents: number | null) => (cents === null ? null : (cents / 100).toFixed(2));
  const { hasDraft, clearDraft } = useMode();
  const [generation, setGeneration] = useState(0);
  const [restored, setRestored] = useState(() => hasDraft(newDraft));
  // Quick Add's fields are a draft like the other forms: kept across a switch to the other mode and back.
  const draft: QuickDraft = {
    use: (field, initial) => useDraftState(field === "open" ? pageDraft : newDraft, field, initial),
    restored, generation, text: { restored: m.ledger.mode.draftRestored, discard: m.ledger.mode.draftDiscard },
    discard: () => { clearDraft(newDraft); setRestored(false); setGeneration((g) => g + 1); },
    clear: () => { clearDraft(newDraft); setRestored(false); },
  };
  const heading = useFocusWhenLost<HTMLHeadingElement>("accounts");
  const data: PageData = {
    context: { locale, primary: cur, today, typeNames: m.ledger.accountTypes, typeOrder: DISPLAY_TYPES, storageKey: `billie.accounts.table.v1:${ownerKey ?? "preview"}:${activeDatabaseId}` },
    rows, currencies: [...CURRENCIES], groups: ACCOUNT_GROUPS,
    summary: own && { currency: cur, net: dec(own.worth), financial: dec(own.assets), liabilities: dec(own.liabilities), liquid: dec(own.available),
      complete: own.unknown === 0 && others === 0, unknown: own.unknown, unconverted: others },
    command: { product: UNIVERSAL_PRODUCT, tenant: `local:${ownerKey ?? "preview"}:${activeDatabaseId}` },
    suggestion: suggestion ?? null,
  };
  function openPrivateRegister() {
    const register = document.getElementById("local-assets-and-loans");
    register?.focus();
    register?.scrollIntoView?.({ block: "start" });
  }
  return (
    <>
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
      {!currency && accounts.length === 0 && (
        <div className="bw-field">
          <label htmlFor="accounts-book-currency">{x.currency}</label>
          <SearchableSelect id="accounts-book-currency" kind="currency" options={bookCurrencies} value={bookCurrency}
            onChange={setBookCurrency} aria-describedby="accounts-book-currency-help" />
          <small id="accounts-book-currency-help">{x.currencyHelp}</small>
        </div>
      )}
      {editing && editing !== "new" && (
        <AccountForm account={editing} currency={cur} onCancel={() => setEditing(null)} onDone={done} />
      )}
      {editing && editing !== "new" && <FxPockets account={editing} onSaved={() => void refresh()} />}
      {adjusting && <AdjustForm account={adjusting} onDone={done} onCancel={() => setAdjusting(null)} />}
      <AccountsPage data={data} openQuickAdd={create} headingRef={heading} banner={status ? <p className="bw-message bw-message-ok">{status}</p> : undefined} platform={{
        backend, table: actions, draft,
        statement: () => onStatement?.(),
        edit: (row) => { const a = byId.get(row.id); if (a) setEditing(a); },
        transactions: (row) => navigate?.("transactions", Number(row.id)),
        openFinancing: () => openPrivateRegister(),
      }} />
      <button type="button" className="bw-link-button" onClick={openPrivateRegister}>{m.modules.names.fixed_assets}</button>
      <WebsiteBookEditor page="accounts" />
      <WebsiteBookEditor page="financing" />
      <LocalAssetsAndLoans />
      <FxPosition />
    </>
  );
}
