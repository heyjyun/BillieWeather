// Quick Add Account: a dismissible card on Accounts & Assets for adding one account by hand, with a
// live preview of the account as it will appear. Deterministic: no AI call. The account's currency is
// preselected from the person's default currency and stays editable; the default itself never changes.
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CurrencySelect, Field, TextInput, TypeSelect, normalizeAmount } from "./fields";
import { BackendError, newKey, type AccountBackend, type ClassificationCategory, type ClassificationTag } from "./backend";
import { fill } from "./messages";
import type { PageMessages } from "./pageMessages";
import { InstitutionIcon } from "./InstitutionIcon";
import { InstitutionSelect } from "./InstitutionSelect";
import { AccountCategorySelect } from "./AccountCategorySelect";
import { AccountTagsInput } from "./AccountTagsInput";
import { CryptoHoldings, type CryptoHoldingDraft } from "./CryptoHoldings";
import { INSTITUTIONS, institutionDisplayName } from "../../../../packages/finance-core/src/institutions";

/**
 * Where the fields live. The desktop app keeps them as a draft across a switch to Manual Mode and back
 * (hooks/useMode useDraftState); the website keeps them in the card.
 */
export interface QuickDraft {
  use<T>(field: string, initial: T): [T, (next: T) => void];
  /** A draft from earlier was restored into the card. */
  restored: boolean;
  /** Empties the draft and the card (the card stays open). */
  discard(): void;
  /** Forgets the draft after a save or a close. */
  clear(): void;
  generation: number;
  text: { restored: string; discard: string };
}

function useCardState<T>(_field: string, initial: T) { return useState(initial); }

const LIABILITY = new Set(["credit_card", "loan", "mortgage", "auto_loan", "personal_loan"]);

export interface QuickAddProps {
  copy: PageMessages;
  locale: string;
  currency: string;
  currencies: readonly string[];
  typeNames: Record<string, string>;
  groups: Record<string, readonly string[]>;
  groupNames: Record<string, string>;
  today: string;
  backend: AccountBackend;
  onClose(): void;
  onAdded(name: string): void;
  /** "Other ways to add": focus Billie, import a statement, read a screenshot. */
  other: { billie(): void; statement(): void; screenshot?(): void };
  draft?: QuickDraft;
}

export function QuickAdd({ copy, locale, currency, currencies, typeNames, groups, groupNames, today, backend, onClose, onAdded, other, draft }: QuickAddProps) {
  const q = copy.quick;
  const a = copy.assistant;
  const field = draft ? draft.use : useCardState; // fixed for the card's lifetime, so the hook order never changes
  const [name, setName] = field("name", "");
  const [institution, setInstitution] = field("institution", "");
  const [type, setType] = field("type", "");
  const [amount, setAmount] = field("amount", "");
  const [cur, setCur] = field("currency", currency);
  const [last4, setLast4] = field("last4", "");
  const [asOf, setAsOf] = field("asOf", today);
  const [limit, setLimit] = field("limit", "");
  const [include, setInclude] = field("include", true);
  const [accountCategoryId, setAccountCategoryId] = field<number | null>("accountCategoryId", null);
  const [newCategoryName, setNewCategoryName] = field("newCategoryName", "");
  const [tagIds, setTagIds] = field<number[]>("tagIds", []);
  const [newTagName, setNewTagName] = field("newTagName", "");
  const [cryptoKind, setCryptoKind] = field<"" | "exchange" | "self_custody" | "other">("cryptoKind", "");
  const [cryptoHoldings, setCryptoHoldings] = field<CryptoHoldingDraft[]>("cryptoHoldings", []);
  const classification = backend.classification;
  const [institutionNames, setInstitutionNames] = useState<string[]>([]);
  const [categories, setCategories] = useState<ClassificationCategory[]>([]);
  const [tags, setTags] = useState<ClassificationTag[]>([]);
  useEffect(() => {
    if (!classification) return;
    let active = true;
    Promise.all([classification.institutionNames(), classification.categories(), classification.tags()]).then(([names, cats, tagRows]) => {
      if (active) { setInstitutionNames(names); setCategories(cats); setTags(tagRows); }
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const close = () => { draft?.clear(); onClose(); };
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  const [saving, setSaving] = useState(false);
  const key = useRef(newKey());
  const liability = LIABILITY.has(type);
  const normalized = normalizeAmount(amount);
  const money = useMemo(() => {
    try { return new Intl.NumberFormat(locale, { style: "currency", currency: cur }); } catch { return new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }); }
  }, [locale, cur]);
  const autoName = [institution.trim(), type ? typeNames[type] : ""].filter(Boolean).join(" ");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const problems: Record<string, string> = {};
    if (!type) problems.type = q.errors.type;
    if (normalized === null) problems.amount = q.errors.amount;
    if (last4 && !/^\d{4}$/.test(last4)) problems.last4 = q.errors.last4;
    const limitValue = normalizeAmount(limit);
    if (liability && limitValue === null) problems.limit = q.errors.amount;
    setErrors(problems);
    setFailure("");
    if (Object.keys(problems).length) return;
    const finalName = (name.trim() || autoName || typeNames[type]).slice(0, 60);
    setSaving(true);
    try {
      const typed = institution.trim();
      const label = typed.toLowerCase();
      const matches = classification && typed
        ? INSTITUTIONS.filter((candidate) => institutionDisplayName(candidate, locale).toLowerCase() === label)
        : [];
      const exactGlobal = matches.length === 1 ? matches[0] : undefined;
      const completeHoldings = cryptoHoldings.filter((holding) => holding.cryptoAssetId && holding.quantity.trim());
      const created = await backend.createAccounts([{ name: finalName, type, currency: cur, institution: typed, last4, amount: normalized ?? "", date: normalized ? asOf || today : "",
        creditLimit: liability && limitValue ? limitValue : undefined, include,
        ...(classification ? {
          ...(exactGlobal ? { globalInstitutionId: exactGlobal.id } : typed ? { institutionPick: typed } : {}),
          ...(accountCategoryId ? { accountCategoryId } : {}), ...(newCategoryName.trim() ? { newCategoryName: newCategoryName.trim() } : {}),
          ...(tagIds.length ? { tagIds } : {}), ...(newTagName.trim() ? { newTagName: newTagName.trim() } : {}),
          ...(type === "investment" && cryptoKind ? { cryptoKind } : {}),
          ...(completeHoldings.length ? { cryptoHoldings: completeHoldings } : {}),
        } : {}),
      }], "manual", key.current);
      key.current = newKey();
      setName(""); setInstitution(""); setType(""); setAmount(""); setLast4(""); setLimit(""); setInclude(true); setCur(currency); setAsOf(today);
      setAccountCategoryId(null); setNewCategoryName(""); setTagIds([]); setNewTagName(""); setCryptoKind(""); setCryptoHoldings([]);
      draft?.clear();
      onAdded(created.creditProfileFailed?.length ? `${fill(q.added, { name: finalName })} ${fill(a.creditProfileFailed, { names: created.creditProfileFailed.join(", ") })}` : fill(q.added, { name: finalName }));
    } catch (error) {
      setFailure(error instanceof BackendError && error.kind === "duplicate" ? q.errors.duplicate : error instanceof BackendError && error.kind === "invalid" ? q.errors.failed : a.network);
      if (!(error instanceof BackendError && error.kind === "network")) key.current = newKey();
    } finally { setSaving(false); }
  }

  const shownAmount = normalized ? money.format(Number(normalized)) : null;
  return (
    <section className="qa-card" aria-labelledby="qa-title">
      <button type="button" className="qa-close" aria-label={q.close} title={q.close} onClick={close}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15" /></svg>
      </button>
      <header className="qa-head">
        <h2 id="qa-title">{q.title}</h2>
        <p>{q.subtitle}</p>
      </header>
      {draft?.restored && (
        <p className="qa-draft" role="status">{draft.text.restored}{" "}
          <button type="button" className="bw-link-button" onClick={draft.discard}>{draft.text.discard}</button></p>
      )}
      <div className="qa-body">
        <form className="qa-form" aria-labelledby="qa-title" onSubmit={submit} noValidate>
          <Field label={q.name}>{(id, d) => <TextInput id={id} describedBy={d} value={name} maxLength={60} placeholder={q.namePh} autoComplete="off" onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label={q.institution}>{(id, d) => classification
            ? <InstitutionSelect id={id} describedBy={d} value={institution} names={institutionNames} placeholder={q.institutionPh} onChange={setInstitution} />
            : <TextInput id={id} describedBy={d} value={institution} maxLength={60} placeholder={q.institutionPh} autoComplete="off" onChange={(e) => setInstitution(e.target.value)} />}</Field>
          <Field label={q.type} error={errors.type}>{(id, d) => <TypeSelect id={id} describedBy={d} value={type} onChange={setType} typeNames={typeNames} groups={groups} groupNames={groupNames} placeholder={q.typePh} />}</Field>
          <div className="qa-money" role="group" aria-label={`${liability ? q.owed : q.balance} · ${q.currency}`}>
            <Field label={liability ? q.owed : q.balance} error={errors.amount} className="qa-grow">
              {(id, d) => <TextInput id={id} describedBy={d} value={amount} inputMode="decimal" placeholder={q.balancePh} autoComplete="off" onChange={(e) => setAmount(e.target.value)} />}
            </Field>
            <Field label={q.currency} className="qa-currency-field">
              {(id, d) => <CurrencySelect id={id} describedBy={d} value={cur} onChange={setCur} currencies={currencies} label={q.currency} search={q.currencySearch} noMatch={q.currencyNoMatch} />}
            </Field>
          </div>
          <Field label={q.last4} error={errors.last4}>{(id, d) => <TextInput id={id} describedBy={d} value={last4} inputMode="numeric" maxLength={4} placeholder={q.last4Ph} autoComplete="off" onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} />}</Field>
          {classification && type === "investment" && (
            <Field label={q.cryptoKind}>{(id, d) => (
              <select id={id} className="qa-input qa-select" aria-describedby={d} value={cryptoKind} onChange={(e) => setCryptoKind(e.target.value as typeof cryptoKind)}>
                <option value="">{q.cryptoNotCrypto}</option>
                <option value="exchange">{copy.crypto.exchange}</option>
                <option value="self_custody">{copy.crypto.selfCustody}</option>
                <option value="other">{copy.crypto.other}</option>
              </select>
            )}</Field>
          )}
          {classification && (
            <Field label={q.category} hint={!accountCategoryId && !newCategoryName.trim() ? q.categoryAuto : undefined}>{(id, d) => (
              <AccountCategorySelect id={id} describedBy={d} categories={categories} categoryNames={copy.categoryNames} value={accountCategoryId}
                onChange={setAccountCategoryId} newName={newCategoryName} onNewName={setNewCategoryName} keepAutoLabel={q.categoryKeepAuto} newPlaceholder={q.categoryNewPh} />
            )}</Field>
          )}
          {classification && (
            <Field label={q.tags}>{(id, d) => (
              <AccountTagsInput id={id} describedBy={d} tags={tags} value={tagIds} onChange={setTagIds} newName={newTagName} onNewName={setNewTagName} newPlaceholder={q.tagsNewPh} />
            )}</Field>
          )}
          {classification && type === "investment" && (
            <CryptoHoldings legend={copy.crypto.holdings} holdings={cryptoHoldings} onChange={setCryptoHoldings} quantityLabel={copy.crypto.quantity}
              addLabel={q.addAsset} assetPlaceholder={copy.crypto.assetPh} help={copy.crypto.holdingsHelp} removeLabel={copy.drawer.remove} />
          )}
          <details className="qa-more">
            <summary>{q.more}</summary>
            <div className="qa-more-grid">
              <Field label={q.asOf}>{(id, d) => <TextInput id={id} describedBy={d} type="date" value={asOf} max={today} onChange={(e) => setAsOf(e.target.value)} />}</Field>
              {liability && <Field label={q.creditLimit} error={errors.limit}>{(id, d) => <TextInput id={id} describedBy={d} value={limit} inputMode="decimal" placeholder={q.creditLimitPh} onChange={(e) => setLimit(e.target.value)} />}</Field>}
              <label className="qa-check"><input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} /> {q.include}</label>
            </div>
          </details>
          {failure && <p className="qa-failure" role="alert">{failure}</p>}
          <div className="qa-actions">
            <button type="submit" className="bw-button bw-button-dark qa-save" disabled={saving} aria-busy={saving}>{saving ? <><span className="ba-spinner" aria-hidden="true" />{q.saving}</> : q.save}</button>
          </div>
        </form>
        <aside className="qa-preview" aria-label={q.preview}>
          <span className="qa-preview-label">{q.preview}</span>
          <div className="qa-account-card" aria-live="polite">
            <div className="qa-card-top">
              <InstitutionIcon name={institution} type={type} />
              <div className="qa-card-ids">
                <strong className={institution.trim() ? undefined : "qa-muted"}>{institution.trim() || q.previewInstitution}</strong>
                <span className={type ? undefined : "qa-muted"}>{type ? typeNames[type] : q.previewType}</span>
              </div>
              <span className="qa-card-currency">{cur}</span>
            </div>
            <div className={"qa-card-name" + (name.trim() || autoName ? "" : " qa-muted")}>{name.trim() || autoName || q.previewName}</div>
            <div className="qa-card-bottom">
              <div>
                <span className="qa-card-caption">{liability ? q.owed : q.previewBalance}</span>
                <strong className={"qa-card-balance" + (shownAmount ? "" : " qa-muted")}>{shownAmount ?? <span aria-label={q.unknown}>—</span>}</strong>
              </div>
              <span className={"qa-card-last4" + (last4 ? "" : " qa-muted")}>•••• {last4 || "····"}</span>
            </div>
          </div>
          <p className="qa-privacy"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4.5" y="9" width="11" height="8" rx="2" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" /></svg>{q.privacy}</p>
        </aside>
      </div>
      <footer className="qa-other">
        <span>{q.other}</span>
        <button type="button" className="qa-link" onClick={other.billie}>{q.useBillie}</button>
        <button type="button" className="qa-link" onClick={other.statement}>{a.importStatement}</button>
        {other.screenshot && <button type="button" className="qa-link" onClick={other.screenshot}>{a.uploadScreenshot}</button>}
        <span className="ba-soon" aria-disabled="true"><BankIcon />{a.connectBank}<em>{a.comingSoon}</em></span>
      </footer>
    </section>
  );
}

export function BankIcon() {
  return <svg className="ba-bank-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 8h14L10 3.5 3 8Z" /><path d="M4.5 8v6.5M8 8v6.5M12 8v6.5M15.5 8v6.5M3 16.5h14" /></svg>;
}
