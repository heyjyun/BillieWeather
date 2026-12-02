// Tax Preparation (native): Income & Expenses · Deductions & Credits · Documents · Review, as on the website.
// Transactions needing a tax decision are classified here (the person's choice; only confirmed ones count).
import { useState } from "react";
import { interpolate, useI18n } from "../../i18n";
import { formatDate, formatMoney, StatusBadge, TaxTabs, useTaxMessages } from "../../components/tax/common";
import { TaxLayout } from "../../components/tax/TaxLayout";
import { useTax } from "../../components/tax/useTax";
import { classifyTransactions } from "../../services/tax/api";
import type { ReviewTransaction, TaxSnapshot } from "../../services/tax/snapshot";

const TABS = ["income_expenses", "deductions", "documents", "review"] as const;
type Tab = (typeof TABS)[number];
const PCT_CLASSES = new Set(["business_expense", "mixed_use", "rental_expense"]);

function ReviewRow({ row, snapshot, tax }: { row: ReviewTransaction; snapshot: TaxSnapshot; tax: ReturnType<typeof useTax> }) {
  const { t, locale } = useTaxMessages();
  const [taxClass, setTaxClass] = useState(row.tax_class);
  const [pct, setPct] = useState(row.business_pct === null ? "" : String(row.business_pct));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const value = pct.trim() === "" ? null : Number(pct);
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 100)) return tax.setNotice("invalid");
    setBusy(true);
    await tax.write((token, context, revision) => classifyTransactions(token, context, revision, [row.id], taxClass, PCT_CLASSES.has(taxClass) ? value : null));
    setBusy(false);
  };
  return (
    <tr data-transaction={row.id}>
      <td>{formatDate(locale, row.date)}</td>
      <td>{row.description}{row.category && <small className="bw-caption"> · {row.category}</small>}</td>
      <td className="is-number">{formatMoney(locale, row.amount, row.currency ?? snapshot.currency, row.amount)}</td>
      <td>
        <select aria-label={`${t.preparation.tax_class}: ${row.description}`} value={taxClass} disabled={!tax.online || busy} onChange={(event) => setTaxClass(event.target.value)}>
          {snapshot.tax_classes.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        {row.confidence !== null && row.review_status === "suggested" && <small className="bw-caption"> {interpolate(t.preparation.confidence, { value: Math.round(row.confidence * 100) })}</small>}
      </td>
      <td>{PCT_CLASSES.has(taxClass) ? <input aria-label={`${t.preparation.business_pct}: ${row.description}`} type="number" min={0} max={100} value={pct} disabled={!tax.online || busy} onChange={(event) => setPct(event.target.value)} /> : "—"}</td>
      <td><StatusBadge status={row.review_status} label={row.status_label} /></td>
      <td><button type="button" className="bw-button bw-button-small" disabled={!tax.online || busy} onClick={() => void save()}>{t.app.saveTreatment}</button></td>
    </tr>
  );
}

function IncomeExpensesTab({ snapshot, tax }: { snapshot: TaxSnapshot; tax: ReturnType<typeof useTax> }) {
  const { t } = useTaxMessages();
  const { review } = snapshot;
  return (
    <section className="bw-panel" aria-labelledby="tax-mapping-title" id="tax-review-transactions">
      <h2 id="tax-mapping-title">{interpolate(t.preparation.mapping_title, { year: snapshot.year })}</h2>
      <p className="bw-caption">{t.preparation.mapping_help}</p>
      {review.total === 0 ? <p className="bw-caption">{t.app.reviewNone}</p> : <>
        <p>{interpolate(t.app.reviewCount, { count: review.total })}{review.transactions.length < review.total ? ` ${interpolate(t.app.reviewShown, { shown: review.transactions.length, total: review.total })}` : ""}</p>
        <div className="bw-table-scroll"><table className="bw-table">
          <thead><tr><th scope="col">{t.preparation.date}</th><th scope="col">{t.preparation.description}</th><th scope="col" className="is-number">{t.preparation.amount}</th><th scope="col">{t.preparation.tax_class}</th><th scope="col">{t.preparation.business_pct}</th><th scope="col">{t.preparation.status}</th><th scope="col"><span className="bw-sr-only">{t.app.saveTreatment}</span></th></tr></thead>
          <tbody>{review.transactions.map((row) => <ReviewRow key={`${row.id}-${snapshot.revision}`} row={row} snapshot={snapshot} tax={tax} />)}</tbody>
        </table></div>
      </>}
      {!tax.online && <p className="bw-caption">{t.app.writesOffline}</p>}
      <p className="bw-caption">{snapshot.labels.ledger_note}</p>
    </section>
  );
}

function DeductionsTab({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t, locale } = useTaxMessages();
  const currency = snapshot.ledger.currency ?? snapshot.currency;
  return (
    <section className="bw-panel" aria-labelledby="tax-deductions-title" id="tax-deductions">
      <h2 id="tax-deductions-title">{t.preparation.deductions_title}</h2>
      <p className="bw-caption">{t.preparation.deductions_help}</p>
      {snapshot.ledger.deductions.length > 0 && (
        <div className="bw-table-scroll"><table className="bw-table">
          <thead><tr><th scope="col">{t.preparation.tax_class}</th><th scope="col">{t.preparation.treatment}</th><th scope="col" className="is-number">{t.preparation.confirmed_total}</th><th scope="col">{t.preparation.in_calculation}</th></tr></thead>
          <tbody>{snapshot.ledger.deductions.map((row) => <tr key={row.tax_class}><td>{row.label}</td><td>{row.treatment_label}</td><td className="is-number">{formatMoney(locale, row.total, currency, t.common.unknown)}</td><td>{row.in_calculation ? t.common.yes : t.common.no}</td></tr>)}</tbody>
        </table></div>
      )}
      {snapshot.ledger.standard_deduction && <p className="bw-caption">{interpolate(t.preparation.standard_deduction, { amount: formatMoney(locale, snapshot.ledger.standard_deduction, snapshot.assessment.currency ?? currency, t.common.unknown) })}</p>}
    </section>
  );
}

function DocumentsTab({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t } = useTaxMessages();
  return (
    <section className="bw-panel" aria-labelledby="tax-documents-title" id="tax-documents">
      <h2 id="tax-documents-title">{t.documents.title}</h2>
      <p className="bw-caption">{t.documents.help}</p>
      {snapshot.documents.length === 0 ? <p className="bw-caption">{t.documents.none}</p>
        : <ul className="bw-tax-list">{snapshot.documents.map((doc) => <li key={doc.doc_type}><StatusBadge status={doc.status} label={doc.status_label} /> {doc.label}{doc.form ? ` (${doc.form})` : ""}</li>)}</ul>}
      <p className="bw-caption">{t.app.readOnlyDocuments}</p>
      <p className="bw-caption">{t.documents.privacy}</p>
    </section>
  );
}

function ReviewTab({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t } = useTaxMessages();
  return (
    <section className="bw-panel" aria-labelledby="tax-prep-readiness" id="tax-readiness">
      <h2 id="tax-prep-readiness">{t.readiness.title} <span className="bw-tag">{interpolate(t.readiness.score, { score: snapshot.readiness.score })}</span></h2>
      <ul className="bw-tax-list">{snapshot.readiness.items.map((item) => <li key={item.code}><StatusBadge status={item.status} label={item.status_label} /> {item.label}</li>)}</ul>
      {snapshot.ledger.truncated && <p className="bw-caption bw-tax-review">{snapshot.labels.ledger_note}</p>}
    </section>
  );
}

export function TaxPreparation() {
  const tax = useTax();
  const { t } = useTaxMessages();
  const { m } = useI18n();
  const [tab, setTab] = useState<Tab>("income_expenses");
  return (
    <TaxLayout module="tax_preparation" tax={tax} tabs={<TaxTabs label={m.modules.names.tax_preparation} tabs={TABS} names={t.tabs.tax_preparation} active={tab} onChange={setTab} />}>
      {(snapshot) => tab === "income_expenses" ? <IncomeExpensesTab snapshot={snapshot} tax={tax} /> : tab === "deductions" ? <DeductionsTab snapshot={snapshot} />
        : tab === "documents" ? <DocumentsTab snapshot={snapshot} /> : <ReviewTab snapshot={snapshot} />}
    </TaxLayout>
  );
}
